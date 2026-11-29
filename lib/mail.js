/**
 * 邮件 I/O：读 mailcli 兼容配置、IMAP 轮询收信、SMTP 回信。
 *
 * 这一层只关心“怎么收发”，不关心会话；会话逻辑在 bridge.js。
 * 将来要加别的邮箱，把这个类换成一个实现相同方法集的 Provider 即可（见 PROVIDER_GUIDE.md）。
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { ImapFlow } from 'imapflow'
import { simpleParser } from 'mailparser'
import nodemailer from 'nodemailer'
import { writeLog } from './log.js'

/** 展开 ~ 路径。 */
export function expandHome(path) {
  if (typeof path !== 'string' || path.length === 0) return path
  if (path === '~') return homedir()
  if (path.startsWith('~/')) return resolve(homedir(), path.slice(2))
  return path
}

/**
 * 读取 mailcli 兼容的邮箱配置（~/.mailcli.json）。
 * 该文件权限 0600，包含 host/port/user/授权码；插件只读、不复制、不落日志。
 */
export async function loadMailcliConfig(path) {
  const file = expandHome(path ?? '~/.mailcli.json')
  let raw
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    throw new Error(`读取邮箱配置失败（${file}）：${error instanceof Error ? error.message : String(error)}`)
  }
  const config = JSON.parse(raw)
  const secure = config.ssl === undefined ? true : config.ssl === true || config.ssl === 'true'
  if (!config.imap_host || !config.smtp_host || !config.user || !config.password) {
    throw new Error(`邮箱配置不完整（${file}）：需要 imap_host / smtp_host / user / password`)
  }
  const from = config.from_addr || config.user
  return {
    file,
    user: config.user,
    from,
    imap: {
      host: config.imap_host,
      port: Number(config.imap_port ?? 993),
      secure,
      mailbox: 'INBOX',
    },
    smtp: {
      host: config.smtp_host,
      port: Number(config.smtp_port ?? (secure ? 465 : 587)),
      secure,
      auth: { user: config.user, pass: config.password },
    },
  }
}

/** 去掉引用历史与签名，避免把整条邮件链重复灌进模型上下文。 */
export function cleanBody(text) {
  if (!text) return ''
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const cutPatterns = [
    /^On .+ wrote:$/i,
    /^在.+写道[:：]\s*$/,
    /^-{2,}\s*Original Message\s*-{2,}$/i,
    /^-{2,}\s*原始邮件\s*-{2,}$/i,
    /^From:\s.+$/i,
    /^发件人[:：]\s*.+$/,
  ]
  const kept = []
  for (const line of lines) {
    if (cutPatterns.some(pattern => pattern.test(line.trim()))) break
    if (line.trim() === '--') break // 签名分隔
    if (/^>/.test(line)) continue // 引用块
    kept.push(line)
  }
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

/** 把 mailparser 的 references（string | string[]）归一化成数组。 */
function normalizeReferences(value) {
  if (!value) return []
  if (Array.isArray(value)) return value.filter(Boolean).map(String)
  return String(value)
    .split(/\s+/)
    .map(part => part.trim())
    .filter(Boolean)
}

/** 把附件元数据整理成可读清单（只元数据，不含字节）。 */
function attachmentSummary(attachments) {
  return (attachments ?? []).map(item => ({
    name: item.filename ?? '未命名附件',
    contentType: item.contentType ?? 'application/octet-stream',
    size: Number(item.size ?? 0),
  }))
}

/**
 * IMAP 轮询 + SMTP 发信。
 * 只处理启动之后到达的新邮件（启动时把游标推到 uidNext-1，避免重放历史）。
 */
export class MailClient {
  /**
   * @param {object} options
   * @param {Awaited<ReturnType<typeof loadMailcliConfig>>} options.config 邮箱配置
   * @param {import('@deepseek-ai/cordis').Context} options.ctx 插件 context（用 logger）
   * @param {number} options.pollSeconds 轮询间隔
   * @param {(mail: object) => Promise<void>} options.onMail 收到新邮件的回调
   */
  constructor({ config, ctx, pollSeconds = 25, onMail, startupBacklog = 0, stateFile, useIdle = true }) {
    this.config = config
    this.ctx = ctx
    this.pollSeconds = pollSeconds
    this.onMail = onMail
    this.startupBacklog = Number(startupBacklog) || 0
    this.stateFile = stateFile ? expandHome(stateFile) : undefined
    this.useIdle = useIdle !== false
    /** @type {Set<string>} 已处理邮件 Message-ID，跨重启去重 */
    this.processedIds = new Set()
    this.imap = undefined
    this.smtp = undefined
    this.lastUid = 0
    this.timer = undefined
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
    this.log('info', `启动：IMAP ${this.config.imap.host}:${this.config.imap.port} / SMTP ${this.config.smtp.host}:${this.config.smtp.port} / 账号 ${this.config.user}`)
    await this.ensureImap()
    this.timer = setInterval(() => {
      void this.poll()
    }, this.pollSeconds * 1000)
    // 启动后立刻跑一次，别干等一个周期
    void this.poll()
  }

  async stop() {
    this.stopped = true
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
    try {
      await this.imap?.logout()
    } catch {
      /* 忽略关闭失败 */
    }
    this.imap = undefined
  }

  async ensureImap() {
    if (this.imap?.usable) return this.imap
    const client = new ImapFlow({
      host: this.config.imap.host,
      port: this.config.imap.port,
      secure: this.config.imap.secure,
      auth: { user: this.config.user, pass: this.config.smtp.auth.pass },
      logger: false,
    })
    client.on('error', error => {
      this.log('warn', `IMAP 连接错误：${error instanceof Error ? error.message : String(error)}`)
    })
    await client.connect()
    // imapflow 在连接空闲时自动进入 IDLE；有新邮件时发 'exists'，用它做秒级触发，轮询只当兜底
    if (this.useIdle) {
      client.on('exists', data => {
        if (this.stopped) return
        this.log('info', `IMAP IDLE 提示新邮件（count=${data?.count ?? '?'}）`)
        void this.poll()
      })
    }
    this.log('info', `IMAP 已连接（${this.config.imap.host}，IDLE=${this.useIdle ? 'on' : 'off'}）`)
    this.imap = client
    this.lastUid = 0 // 重连后重新对齐游标
    return client
  }

  async ensureSmtp() {
    if (this.smtp) return this.smtp
    this.smtp = nodemailer.createTransport(this.config.smtp)
    return this.smtp
  }

  /** 读取持久化状态（游标 + 已处理 Message-ID），避免重启后重复处理/重复回信。 */
  async loadState() {
    if (!this.stateFile) return
    try {
      const state = JSON.parse(await readFile(this.stateFile, 'utf8'))
      if (Number.isFinite(Number(state.lastUid))) this.lastUid = Number(state.lastUid)
      for (const id of state.processed ?? []) this.processedIds.add(String(id))
      this.log('info', `已加载状态：lastUid=${this.lastUid}，已处理 ${this.processedIds.size} 封（${this.stateFile}）`)
    } catch {
      this.log('info', `没有历史状态，首次启动（startupBacklog=${this.startupBacklog}）`)
    }
  }

  /** 保存游标与已处理 Message-ID；写失败不影响主流程。 */
  async saveState() {
    if (!this.stateFile) return
    try {
      await mkdir(dirname(this.stateFile), { recursive: true })
      const state = {
        lastUid: this.lastUid,
        processed: [...this.processedIds].slice(-300),
        updatedAt: new Date().toISOString(),
      }
      await writeFile(this.stateFile, JSON.stringify(state, null, 2) + '\n', 'utf8')
    } catch (error) {
      this.log('warn', `保存状态失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /**
   * 拉一轮新邮件。用 UID SEARCH 向服务器要真实 UID 列表，而不是读缓存的 mailbox.uidNext
   * （没有 IDLE 时本地 uidNext 不会更新，会漏掉新邮件）。
   */
  async poll() {
    if (this.polling || this.stopped) return
    this.polling = true
    try {
      const client = await this.ensureImap()
      const lock = await client.getMailboxLock(this.config.imap.mailbox)
      try {
        const raw = await client.search({ all: true }, { uid: true })
        const uids = (Array.isArray(raw) ? raw : []).map(Number).filter(Number.isFinite).sort((a, b) => a - b)
        const maxUid = uids.length ? uids[uids.length - 1] : 0

        if (this.lastUid === 0) {
          // 启动时决定要不要补历史：0 = 跳过，N = 补最近 N 封
          this.lastUid = this.startupBacklog > 0 ? Math.max(0, maxUid - this.startupBacklog) : maxUid
          this.log('info', `游标初始化：服务器最大 uid=${maxUid}，从 uid ${this.lastUid + 1} 开始（startupBacklog=${this.startupBacklog}）`)
          await this.saveState()
          if (this.lastUid >= maxUid) return
        }

        const fresh = uids.filter(uid => uid > this.lastUid)
        if (fresh.length === 0) return
        this.log('info', `发现 ${fresh.length} 封新邮件：uid ${fresh.join(',')}`)

        for await (const message of client.fetch(fresh.join(','), { uid: true, source: true }, { uid: true })) {
          try {
            await this.handleRaw(message)
          } catch (error) {
            this.log('error', `处理 uid=${message.uid} 失败：${error instanceof Error ? error.message : String(error)}`)
          } finally {
            this.lastUid = Math.max(this.lastUid, Number(message.uid))
            await this.saveState()
          }
        }
      } finally {
        lock.release()
      }
    } catch (error) {
      this.log('warn', `拉取邮件失败：${error instanceof Error ? error.message : String(error)}`)
      try {
        await this.imap?.logout()
      } catch {
        /* 忽略 */
      }
      this.imap = undefined
    } finally {
      this.polling = false
    }
  }

  async handleRaw(message) {
    this.log('info', `收到邮件 uid=${message.uid}，开始解析`)
    const parsed = await simpleParser(message.source)
    const dedupeKey = String(parsed.messageId ?? '').trim().toLowerCase()
    if (dedupeKey && this.processedIds.has(dedupeKey)) {
      this.log('info', `跳过已处理过的邮件：uid=${message.uid} messageId=${dedupeKey}`)
      return
    }
    const from = parsed.from?.value?.[0]?.address?.toLowerCase()
    const autoSubmitted = String(parsed.headers?.get?.('auto-submitted') ?? '').toLowerCase()
    const precedence = String(parsed.headers?.get?.('precedence') ?? '').toLowerCase()
    const mail = {
      uid: Number(message.uid),
      from,
      to: parsed.to?.value?.[0]?.address?.toLowerCase(),
      subject: parsed.subject ?? '(无主题)',
      date: parsed.date instanceof Date ? parsed.date.toISOString() : String(parsed.date ?? ''),
      messageId: parsed.messageId,
      inReplyTo: parsed.inReplyTo,
      references: normalizeReferences(parsed.references),
      text: cleanBody(parsed.text ?? ''),
      html: parsed.html || '',
      attachments: attachmentSummary(parsed.attachments),
      autoSubmitted: autoSubmitted.includes('auto'),
      bulk: precedence === 'bulk' || precedence === 'auto_reply',
    }
    if (mail.autoSubmitted || mail.bulk) {
      this.log('info', `忽略自动回复/群发邮件：uid=${mail.uid}`)
      return
    }
    if (mail.from && mail.from === this.config.user.toLowerCase()) {
      this.log('info', `忽略自己发出的邮件：uid=${mail.uid}`)
      return
    }
    if (dedupeKey) this.processedIds.add(dedupeKey)
    await this.onMail(mail)
    await this.saveState()
  }

  /**
   * 回一封信。
   * @param {object} options
   * @param {string} options.to 收件人
   * @param {string} options.subject 主题
   * @param {string} options.text 正文
   * @param {string} [options.inReplyTo] 原邮件 Message-ID
   * @param {string} [options.references] 引用链
   * @param {string} [options.messageId] 我们自己生成的 Message-ID
   */
  async send({ to, subject, text, inReplyTo, references, messageId, attachments }) {
    const names = (attachments ?? []).map(item => item.filename).join(', ')
    this.log('info', `发送回信给 ${to}（subject="${subject}"${names ? `，附件=${names}` : ''}）`)
    const transport = await this.ensureSmtp()
    const result = await transport.sendMail({
      from: this.config.from,
      to,
      subject,
      text,
      messageId,
      inReplyTo,
      references,
      headers: { 'Auto-Submitted': 'auto-replied' },
      attachments: (attachments ?? []).map(item => ({
        filename: item.filename,
        content: item.content,
        contentType: item.contentType ?? 'text/plain',
      })),
    })
    this.log('info', `回信已发送（messageId=${messageId ?? '自动'}）`)
    return result
  }

  /** 运行状态摘要（设置页展示用，不含任何凭据）。 */
  status() {
    return {
      user: this.config.user,
      imapHost: this.config.imap.host,
      smtpHost: this.config.smtp.host,
      imapConnected: Boolean(this.imap?.usable),
      lastUid: this.lastUid,
      pollSeconds: this.pollSeconds,
      useIdle: this.useIdle,
    }
  }

  /** 设置页的「测试邮箱连接」：真的连一次 IMAP 并数一下收件箱。 */
  async testConnection() {
    const client = await this.ensureImap()
    const lock = await client.getMailboxLock(this.config.imap.mailbox)
    try {
      const uids = ((await client.search({ all: true }, { uid: true })) ?? []).map(Number).sort((a, b) => a - b)
      return { messages: uids.length, maxUid: uids.length ? uids[uids.length - 1] : 0, imapHost: this.config.imap.host }
    } finally {
      lock.release()
    }
  }

  /**
   * 按 UID 从邮箱重新拉取整封邮件，解出指定附件并保存到工作区。
   * @param {object} options
   * @param {number} options.uid 来信 UID
   * @param {string} options.name 附件文件名
   * @param {string} options.destDir 目标目录
   * @param {number} [options.maxBytes] 单文件上限
   */
  async downloadAttachment({ uid, name, destDir, maxBytes = 10 * 1024 * 1024 }) {
    const client = await this.ensureImap()
    const lock = await client.getMailboxLock(this.config.imap.mailbox)
    try {
      const message = await client.fetchOne(String(uid), { source: true }, { uid: true })
      if (!message?.source) throw new Error(`邮件 uid=${uid} 已不在邮箱里，无法取附件`)
      const parsed = await simpleParser(message.source)
      const items = parsed.attachments ?? []
      const item = items.find(entry => entry.filename === name) ?? (items.length === 1 ? items[0] : undefined)
      if (!item) throw new Error(`这封邮件里找不到附件：${name}`)
      const size = Number(item.size ?? item.content?.length ?? 0)
      if (size > maxBytes) throw new Error(`附件太大（${size} 字节 > ${maxBytes}）`)
      const safeName = String(name || item.filename || 'attachment').replace(/[\\/:*?"<>|]/g, '_')
      const ext = safeName.toLowerCase().split('.').pop()
      if (['exe', 'sh', 'bat', 'cmd', 'js', 'vbs', 'scr', 'ps1', 'app', 'dmg', 'pkg', 'jar'].includes(ext)) {
        throw new Error('出于安全考虑，拒绝下载可执行/脚本类附件')
      }
      await mkdir(destDir, { recursive: true })
      const target = join(destDir, safeName)
      await writeFile(target, item.content)
      this.log('info', `已下载附件 ${safeName}（${size} 字节）→ ${target}`)
      return { path: target, name: safeName, size, contentType: item.contentType ?? 'application/octet-stream' }
    } finally {
      lock.release()
    }
  }
}
