/**
 * MailConnector：Provider 的驱动层。
 *
 * 负责：加载 Provider、轮询调度（含 IDLE 推送）、游标/去重持久化、
 * 把 Provider 的归一化消息交给会话桥、把发送/附件下载转发给 Provider。
 * 协议细节全部在 Provider 里，这一层不 import 任何邮箱库。
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { expandHome } from './util.js'
import { loadProvider, resolveProviderSpec } from './providers.js'
import { writeLog } from './log.js'

export class MailConnector {
  /**
   * @param {object} options
   * @param {object} options.config 插件配置
   * @param {import('@deepseek-ai/cordis').Context} options.ctx
   * @param {(mail: object) => Promise<void>} options.onMail
   */
  constructor({ config, ctx, onMail }) {
    this.config = config
    this.ctx = ctx
    this.onMail = onMail
    this.stateFile = config.stateFile ? expandHome(config.stateFile) : undefined
    this.pollSeconds = Math.max(1, Number(config.pollSeconds ?? 15))
    this.maxAttachmentBytes = Math.max(1, Number(config.maxAttachmentMB ?? 10)) * 1024 * 1024
    /** @type {{uidValidity?: number, lastUid?: number} | null} */
    this.cursor = null
    /** @type {Set<string>} 已处理邮件 dedupeKey */
    this.processed = new Set()
    this.provider = undefined
    this.providerId = undefined
    this.capabilities = {}
    this.timer = undefined
    this.watchDispose = undefined
    this.polling = false
    this.stopped = false
  }

  log(level, message) {
    const text = `dsh-mail-chat: ${message}`
    const logger = this.ctx?.logger
    if (logger && typeof logger[level] === 'function') logger[level](text)
    else if (level === 'error') console.error(text)
    writeLog(level, message)
  }

  async start() {
    await this.loadState()
    const loaded = await loadProvider({ config: this.config, logger: { info: m => this.log('info', m), warn: m => this.log('warn', m), error: m => this.log('error', m) } })
    this.provider = loaded.provider
    this.providerId = loaded.id
    this.capabilities = loaded.capabilities
    this.log('info', `Provider 已加载：${this.providerId}（能力：${Object.entries(this.capabilities).filter(([, on]) => on).map(([name]) => name).join(', ') || '无'}）`)

    if (typeof this.provider.watch === 'function') {
      const dispose = this.provider.watch(() => {
        void this.poll()
      })
      if (typeof dispose === 'function') this.watchDispose = dispose
    }
    this.timer = setInterval(() => {
      void this.poll()
    }, this.pollSeconds * 1000)
    void this.poll()
  }

  async stop() {
    this.stopped = true
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
    try {
      this.watchDispose?.()
    } catch {
      /* 忽略 */
    }
    this.watchDispose = undefined
    try {
      await this.provider?.dispose?.()
    } catch {
      /* 忽略 */
    }
    this.provider = undefined
  }

  async loadState() {
    if (!this.stateFile) return
    try {
      const state = JSON.parse(await readFile(this.stateFile, 'utf8'))
      if (state.cursor && typeof state.cursor === 'object') this.cursor = state.cursor
      for (const key of state.processed ?? []) this.processed.add(String(key))
      this.log('info', `已加载状态：cursor=${JSON.stringify(this.cursor)}，已处理 ${this.processed.size} 封（${this.stateFile}）`)
    } catch {
      this.log('info', '没有历史状态，首次启动')
    }
  }

  async saveState() {
    if (!this.stateFile) return
    try {
      await mkdir(dirname(this.stateFile), { recursive: true })
      const state = {
        cursor: this.cursor,
        processed: [...this.processed].slice(-300),
        updatedAt: new Date().toISOString(),
      }
      await writeFile(this.stateFile, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
    } catch (error) {
      this.log('warn', `保存收信状态失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  async poll() {
    if (this.polling || this.stopped || !this.provider) return
    this.polling = true
    try {
      const result = await this.provider.poll(this.cursor)
      if (!result) return
      const { envelopes, cursor } = result
      for (const envelope of envelopes ?? []) {
        if (this.stopped) break
        const key = String(envelope?.dedupeKey ?? '').trim().toLowerCase()
        if (!key) continue
        if (this.processed.has(key)) {
          this.log('info', `跳过已处理过的邮件：${key}`)
          continue
        }
        try {
          const content = await this.provider.fetchContent(envelope)
          if (envelope.autoSubmitted || envelope.bulk) {
            this.log('info', `忽略自动回复/群发邮件：${key}`)
            this.processed.add(key)
            await this.saveState()
            continue
          }
          if (envelope.from && envelope.from === String(this.provider.status?.().user ?? '').toLowerCase()) {
            this.log('info', `忽略自己发出的邮件：${key}`)
            this.processed.add(key)
            await this.saveState()
            continue
          }
          const mail = {
            uid: Number(envelope.ref),
            ref: envelope.ref,
            from: envelope.from,
            subject: envelope.subject,
            date: envelope.date,
            messageId: envelope.messageId,
            inReplyTo: envelope.inReplyTo,
            references: envelope.references ?? [],
            text: content.text ?? '',
            html: content.html ?? '',
            attachments: content.attachments ?? [],
          }
          await this.onMail(mail)
          this.processed.add(key)
          await this.saveState()
        } catch (error) {
          this.log('error', `处理邮件失败（${key}）：${error instanceof Error ? error.message : String(error)}`)
        }
      }
      if (cursor) this.cursor = cursor
      await this.saveState()
    } catch (error) {
      this.log('warn', `轮询失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      this.polling = false
    }
  }

  /** 设置页「立即检查」：马上拉一轮，不等定时器。 */
  async forceCheck() {
    await this.poll()
    return this.status()
  }

  /** 重置游标与去重表（排障用，会重新按 startupBacklog 初始化）。 */
  async resetCursor() {
    this.cursor = null
    this.processed.clear()
    await this.saveState()
    this.log('info', '收信游标与去重表已重置')
  }

  /** 发信（桥的 mail 适配器会调用）。 */
  async send(options) {
    if (!this.provider) throw new Error('邮 Provider 尚未就绪')
    return this.provider.send(options)
  }

  /** 按需下载附件到工作区（桥的 mail_attachment 工具会调用）。 */
  async downloadAttachment({ uid, name, destDir, maxBytes = this.maxAttachmentBytes }) {
    if (!this.provider) throw new Error('邮件 Provider 尚未就绪')
    if (typeof this.provider.fetchAttachment !== 'function') throw new Error('当前邮件 Provider 不支持下载附件')
    const fetched = await this.provider.fetchAttachment({ ref: String(uid) }, name)
    if (Number(fetched.size) > maxBytes) throw new Error(`附件太大（${fetched.size} 字节 > ${maxBytes}）`)
    const safeName = String(fetched.name || name || 'attachment').replace(/[\\/:*?"<>|]/g, '_')
    const ext = safeName.toLowerCase().split('.').pop()
    if (['exe', 'sh', 'bat', 'cmd', 'js', 'vbs', 'scr', 'ps1', 'app', 'dmg', 'pkg', 'jar'].includes(ext)) {
      throw new Error('出于安全考虑，拒绝下载可执行/脚本类附件')
    }
    await mkdir(destDir, { recursive: true })
    const target = join(destDir, safeName)
    await writeFile(target, fetched.bytes)
    this.log('info', `已下载附件 ${safeName}（${fetched.size} 字节）→ ${target}`)
    return { path: target, name: safeName, size: Number(fetched.size ?? fetched.bytes?.length ?? 0), contentType: fetched.contentType }
  }

  status() {
    const provider = typeof this.provider?.status === 'function' ? this.provider.status() : {}
    return {
      ...provider,
      providerId: this.providerId,
      lastUid: Number(this.cursor?.lastUid ?? 0),
      pollSeconds: this.pollSeconds,
      processed: this.processed.size,
      capabilities: this.capabilities,
    }
  }

  async testConnection() {
    if (typeof this.provider?.testConnection !== 'function') throw new Error('当前邮件 Provider 不支持连接测试')
    return this.provider.testConnection()
  }
}
