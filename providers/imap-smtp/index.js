/**
 * Provider: imap-smtp（QQ / 163 / 任意标准 IMAP+SMTP 邮箱，授权码登录）。
 *
 * 契约见 PROVIDER_GUIDE.md：
 *   init / poll(cursor) / fetchContent(envelope) / fetchAttachment(envelope,id) /
 *   send(outbound) / watch(onNewMail) / status / testConnection / dispose
 *
 * 游标是 Provider 自己的不透明 JSON：{ uidValidity, lastUid }。
 * 收发之外的事情（去重持久化、路由、会话）都在 connector / bridge，不在这里。
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { ImapFlow } from 'imapflow'
import { simpleParser } from 'mailparser'
import nodemailer from 'nodemailer'
import { cleanBody, expandHome, normalizeReferences } from '../../lib/util.js'

const HEADER_FIELDS = '(BODY.PEEK[HEADER.FIELDS (FROM SUBJECT MESSAGE-ID IN-REPLY-TO REFERENCES DATE AUTO-SUBMITTED PRECEDENCE RETURN-PATH)])'

/** 读取 mailcli 兼容配置（~/.mailcli.json，0600）。 */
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
    imap: { host: config.imap_host, port: Number(config.imap_port ?? 993), secure, mailbox: 'INBOX' },
    smtp: {
      host: config.smtp_host,
      port: Number(config.smtp_port ?? (secure ? 465 : 587)),
      secure,
      auth: { user: config.user, pass: config.password },
    },
  }
}

function attachmentSummary(attachments) {
  return (attachments ?? []).map(item => ({
    name: item.filename ?? '未命名附件',
    contentType: item.contentType ?? 'application/octet-stream',
    size: Number(item.size ?? 0),
  }))
}

export default class ImapSmtpProvider {
  static capabilities = { idle: true, nativeReply: false, attachments: true, outboundAttachments: true }

  constructor() {
    this.mail = undefined
    this.imap = undefined
    this.smtp = undefined
    this.polling = false
    this.stopped = false
    /** @type {Map<string, {text: string, html?: string, attachments: object[]}>} poll 时缓存解析结果，避免二次拉取 */
    this.contentCache = new Map()
    this.logger = undefined
  }

  log(level, message) {
    const text = `dsh-mail-chat[imap-smtp]: ${message}`
    const logger = this.logger
    if (logger && typeof logger[level] === 'function') logger[level](text)
    else if (level === 'error') console.error(text)
  }

  /** @param {{config: object, logger?: object}} ctx */
  async init(ctx) {
    this.logger = ctx.logger
    const config = ctx.config ?? {}
    this.options = {
      mailcliConfig: config.mailcliConfig ?? '~/.mailcli.json',
      startupBacklog: Math.max(0, Number(config.startupBacklog ?? 0)),
      useIdle: config.useIdle !== false,
      mailbox: typeof config.mailbox === 'string' && config.mailbox ? config.mailbox : 'INBOX',
    }
    this.mail = this.resolveMailConfig(config) ?? (await loadMailcliConfig(this.options.mailcliConfig))
    this.mailbox = this.mail.imap.mailbox
    await this.ensureImap()
    this.log('info', `Provider 初始化：${this.mail.user} @ ${this.mail.imap.host}（IDLE=${this.options.useIdle ? 'on' : 'off'}）`)
  }

  /**
   * 自定义账号优先：设置了 user + imap/smtp host 且 Host 传入了解析后的 password 时，
   * 直接用内存里的凭据；否则回落到 mailcli 配置文件。
   */
  resolveMailConfig(config) {
    const imapHost = config?.imap?.host
    const smtpHost = config?.smtp?.host
    const user = config?.user
    if (config?.password && user && imapHost && smtpHost) {
      const imapSecure = config.imap.secure !== false
      const smtpSecure = config.smtp.secure !== false
      const from = config.from && String(config.from).trim() ? String(config.from).trim() : user
      return {
        file: '(provider:credentials)',
        user,
        from,
        imap: {
          host: imapHost,
          port: Number(config.imap.port ?? 993),
          secure: imapSecure,
          mailbox: config.imap.mailbox || config.mailbox || 'INBOX',
        },
        smtp: {
          host: smtpHost,
          port: Number(config.smtp.port ?? (smtpSecure ? 465 : 587)),
          secure: smtpSecure,
          auth: { user, pass: config.password },
        },
      }
    }
    return undefined
  }

  async ensureImap() {
    if (this.imap?.usable) return this.imap
    const client = new ImapFlow({
      host: this.mail.imap.host,
      port: this.mail.imap.port,
      secure: this.mail.imap.secure,
      auth: { user: this.mail.user, pass: this.mail.smtp.auth.pass },
      logger: false,
    })
    client.on('error', error => {
      this.log('warn', `IMAP 连接错误：${error instanceof Error ? error.message : String(error)}`)
    })
    await client.connect()
    this.imap = client
    this.log('info', `IMAP 已连接（${this.mail.imap.host}）`)
    return client
  }

  /** 订阅服务器推送（IDLE 的 EXISTS 事件）。返回取消函数。 */
  watch(onNewMail) {
    if (!this.options.useIdle) return () => {}
    const client = this.imap
    if (!client) return () => {}
    const listener = data => {
      if (this.stopped) return
      this.log('info', `IMAP IDLE 提示新邮件（count=${data?.count ?? '?'}）`)
      void onNewMail()
    }
    client.on('exists', listener)
    return () => {
      try {
        client.removeListener('exists', listener)
      } catch {
        /* 忽略 */
      }
    }
  }

  /**
   * 拉一批新邮件。
   * @param {{uidValidity?: number, lastUid?: number} | null} cursor
   * @returns {Promise<{envelopes: object[], cursor: object}>}
   */
  async poll(cursor) {
    if (this.polling || this.stopped) return { envelopes: [], cursor: cursor ?? { uidValidity: 0, lastUid: 0 } }
    this.polling = true
    try {
      const client = await this.ensureImap()
      const lock = await client.getMailboxLock(this.mailbox)
      try {
        const uidValidity = Number(client.mailbox?.uidValidity ?? 0)
        const raw = await client.search({ all: true }, { uid: true })
        const uids = (Array.isArray(raw) ? raw : []).map(Number).filter(Number.isFinite).sort((a, b) => a - b)
        const maxUid = uids.length ? uids[uids.length - 1] : 0

        let next = cursor && Number(cursor.uidValidity) === uidValidity && Number.isFinite(Number(cursor.lastUid))
          ? { uidValidity, lastUid: Number(cursor.lastUid) }
          : null
        if (!next) {
          const backlog = this.options.startupBacklog
          next = { uidValidity, lastUid: backlog > 0 ? Math.max(0, maxUid - backlog) : maxUid }
          this.log('info', `游标初始化：uidValidity=${uidValidity} 最大 uid=${maxUid} → 从 ${next.lastUid + 1} 开始（backlog=${backlog}）`)
        }

        const fresh = uids.filter(uid => uid > next.lastUid)
        if (fresh.length === 0) return { envelopes: [], cursor: next }
        this.log('info', `发现 ${fresh.length} 封新邮件：uid ${fresh.join(',')}`)

        const envelopes = []
        for (const uid of fresh) {
          const envelope = await this.readEnvelope(client, uid)
          if (envelope) envelopes.push(envelope)
          next.lastUid = Math.max(next.lastUid, uid)
        }
        return { envelopes, cursor: next }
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
      throw error
    } finally {
      this.polling = false
    }
  }

  async readEnvelope(client, uid) {
    const fetch = await client.fetchOne(String(uid), { source: true }, { uid: true })
    if (!fetch?.source) return undefined
    const parsed = await simpleParser(fetch.source)
    const ref = String(uid)
    const content = {
      text: cleanBody(parsed.text ?? ''),
      html: parsed.html || '',
      attachments: attachmentSummary(parsed.attachments),
    }
    this.contentCache.set(ref, content)
    const from = parsed.from?.value?.[0]?.address?.toLowerCase()
    const autoSubmitted = String(parsed.headers?.get?.('auto-submitted') ?? '').toLowerCase()
    const precedence = String(parsed.headers?.get?.('precedence') ?? '').toLowerCase()
    return {
      ref,
      dedupeKey: String(parsed.messageId ?? ref).trim().toLowerCase(),
      from,
      subject: parsed.subject ?? '(无主题)',
      date: parsed.date instanceof Date ? parsed.date.toISOString() : String(parsed.date ?? ''),
      messageId: parsed.messageId,
      inReplyTo: parsed.inReplyTo,
      references: normalizeReferences(parsed.references),
      autoSubmitted: autoSubmitted.includes('auto'),
      bulk: precedence === 'bulk' || precedence === 'auto_reply',
    }
  }

  /** 只取正文与附件元数据；poll 已缓存时直接返回。 */
  async fetchContent(envelope) {
    const cached = this.contentCache.get(String(envelope.ref))
    if (cached) return cached
    const client = await this.ensureImap()
    const lock = await client.getMailboxLock(this.mailbox)
    try {
      const fetch = await client.fetchOne(String(envelope.ref), { source: true }, { uid: true })
      if (!fetch?.source) throw new Error(`邮件 uid=${envelope.ref} 已不在邮箱里`)
      const parsed = await simpleParser(fetch.source)
      const content = {
        text: cleanBody(parsed.text ?? ''),
        html: parsed.html || '',
        attachments: attachmentSummary(parsed.attachments),
      }
      this.contentCache.set(String(envelope.ref), content)
      return content
    } finally {
      lock.release()
    }
  }

  /** 按需取附件字节。 */
  async fetchAttachment(envelope, attachmentId) {
    const client = await this.ensureImap()
    const lock = await client.getMailboxLock(this.mailbox)
    try {
      const fetch = await client.fetchOne(String(envelope.ref), { source: true }, { uid: true })
      if (!fetch?.source) throw new Error(`邮件 uid=${envelope.ref} 已不在邮箱里，无法取附件`)
      const parsed = await simpleParser(fetch.source)
      const items = parsed.attachments ?? []
      const item = items.find(entry => entry.filename === attachmentId) ?? (items.length === 1 ? items[0] : undefined)
      if (!item) throw new Error(`这封邮件里找不到附件：${attachmentId}`)
      return {
        name: item.filename ?? attachmentId,
        contentType: item.contentType ?? 'application/octet-stream',
        size: Number(item.size ?? item.content?.length ?? 0),
        bytes: item.content,
      }
    } finally {
      lock.release()
    }
  }

  /** 发信：回信头由 Provider 自己维护（In-Reply-To / References / Auto-Submitted）。 */
  async send(outbound) {
    const attachments = (outbound.attachments ?? []).map(item => ({
      filename: item.filename,
      content: item.content,
      contentType: item.contentType ?? 'application/octet-stream',
    }))
    const html = typeof outbound.html === 'string' && outbound.html.trim() ? outbound.html : undefined
    this.log('info', `发送回信给 ${outbound.to}（subject="${outbound.subject}"，${html ? 'text+html' : 'text'}${attachments.length ? `，附件=${attachments.map(item => item.filename).join(',')}` : ''}）`)
    if (!this.smtp) this.smtp = nodemailer.createTransport(this.mail.smtp)
    const message = {
      from: this.mail.from,
      to: outbound.to,
      subject: outbound.subject,
      text: outbound.text,
      messageId: outbound.messageId,
      inReplyTo: outbound.inReplyTo,
      references: outbound.references,
      headers: { 'Auto-Submitted': 'auto-replied' },
      attachments,
    }
    if (html) message.html = html
    const result = await this.smtp.sendMail(message)
    this.log('info', `回信已发送（messageId=${outbound.messageId ?? '自动'}）`)
    return { ref: result?.messageId }
  }

  status() {
    return {
      providerId: 'imap-smtp',
      user: this.mail?.user,
      imapHost: this.mail?.imap?.host,
      smtpHost: this.mail?.smtp?.host,
      imapConnected: Boolean(this.imap?.usable),
      useIdle: this.options?.useIdle,
      mailbox: this.mailbox,
    }
  }

  async testConnection() {
    const client = await this.ensureImap()
    const lock = await client.getMailboxLock(this.mailbox)
    try {
      const uids = ((await client.search({ all: true }, { uid: true })) ?? []).map(Number).sort((a, b) => a - b)
      return { messages: uids.length, maxUid: uids.length ? uids[uids.length - 1] : 0, imapHost: this.mail.imap.host }
    } finally {
      lock.release()
    }
  }

  async dispose() {
    this.stopped = true
    this.contentCache.clear()
    try {
      await this.imap?.logout()
    } catch {
      /* 忽略 */
    }
    this.imap = undefined
    this.smtp = undefined
  }
}
