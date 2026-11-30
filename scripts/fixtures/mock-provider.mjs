/**
 * 测试用 Provider：不连任何邮箱，消息由 config.messages 提供。
 * 用来验证 MailConnector 的轮询/去重/游标持久化/转发逻辑。
 */
export default class MockProvider {
  static capabilities = { idle: false, nativeReply: false, attachments: true, outboundAttachments: true }

  constructor() {
    this.messages = []
    this.sent = []
    this.disposed = false
  }

  async init(ctx) {
    this.config = ctx.config ?? {}
    this.logger = ctx.logger
    this.messages = Array.isArray(this.config.messages) ? this.config.messages : []
  }

  watch() {
    return () => {}
  }

  async poll(cursor) {
    const lastUid = Number(cursor?.lastUid ?? 0)
    const fresh = this.messages.filter(message => Number(message.uid) > lastUid)
    const maxUid = this.messages.reduce((max, message) => Math.max(max, Number(message.uid) || 0), lastUid)
    return {
      envelopes: fresh.map(message => ({
        ref: String(message.uid),
        dedupeKey: message.messageId,
        from: message.from,
        subject: message.subject,
        date: '2026-11-30T00:00:00Z',
        messageId: message.messageId,
        inReplyTo: message.inReplyTo ?? null,
        references: message.references ?? [],
        autoSubmitted: Boolean(message.autoSubmitted),
        bulk: Boolean(message.bulk),
      })),
      cursor: { uidValidity: 1, lastUid: maxUid },
    }
  }

  async fetchContent(envelope) {
    const message = this.messages.find(item => String(item.uid) === envelope.ref)
    return { text: message?.text ?? '', html: '', attachments: message?.attachments ?? [] }
  }

  async fetchAttachment(_envelope, attachmentId) {
    return { name: attachmentId, contentType: 'text/plain', size: 3, bytes: Buffer.from('abc') }
  }

  async send(outbound) {
    this.sent.push(outbound)
    return { ref: `sent-${this.sent.length}` }
  }

  status() {
    return { providerId: 'mock', user: 'mock@example.com', imapHost: 'mock', imapConnected: true }
  }

  async testConnection() {
    return { messages: this.messages.length, maxUid: 42 }
  }

  async dispose() {
    this.disposed = true
  }
}
