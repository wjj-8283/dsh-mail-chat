#!/usr/bin/env node
/**
 * 真机联调脚本：对运行中的 mailtest profile（默认 127.0.0.1:18765）+ GreenMail 发真实邮件，
 * 验证 DSH host 内的会话、模型、附件、指令、审批与设置 API。
 *
 * 用法：node scripts/live-profile-test.mjs
 * 可用环境变量覆盖：MAIL_WEB_URL（可带 ?token=）/ MAIL_WEB_TOKEN / MAIL_SMTP_HOST / MAIL_SMTP_PORT /
 *                    MAIL_IMAP_HOST / MAIL_IMAP_PORT / MAIL_BRIDGE_ADDR / MAIL_USER_ADDR / MAIL_USER_PASS /
 *                    MAIL_SWITCH_MODEL
 */
import nodemailer from 'nodemailer'
import { ImapFlow } from 'imapflow'
import { simpleParser } from 'mailparser'

const SMTP_HOST = process.env.MAIL_SMTP_HOST ?? '127.0.0.1'
const SMTP_PORT = Number(process.env.MAIL_SMTP_PORT ?? 3025)
const IMAP_HOST = process.env.MAIL_IMAP_HOST ?? '127.0.0.1'
const IMAP_PORT = Number(process.env.MAIL_IMAP_PORT ?? 3143)
const SMTP = { host: SMTP_HOST, port: SMTP_PORT, secure: false, ignoreTLS: true }
const IMAP = { host: IMAP_HOST, port: IMAP_PORT, secure: false }
const BRIDGE = process.env.MAIL_BRIDGE_ADDR ?? 'bridge@example.com'
const USER = process.env.MAIL_USER_ADDR ?? 'user@example.com'
const PASS = process.env.MAIL_USER_PASS ?? 'pass'
const WEB_INPUT = new URL(process.env.MAIL_WEB_URL ?? 'http://127.0.0.1:18765')
const WEB_TOKEN = process.env.MAIL_WEB_TOKEN ?? WEB_INPUT.searchParams.get('token') ?? ''
WEB_INPUT.search = ''
WEB_INPUT.hash = ''
const WEB = WEB_INPUT.toString().replace(/\/$/, '')
const SWITCH_MODEL = process.env.MAIL_SWITCH_MODEL ?? 'opencode-go/deepseek-v4-pro'
const smtp = nodemailer.createTransport(SMTP)

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

let sessionCookie = ''
async function ensureAuth() {
  if (!WEB_TOKEN || sessionCookie) return
  const res = await fetch(`${WEB}/?token=${encodeURIComponent(WEB_TOKEN)}`, { redirect: 'manual' })
  const setCookie = res.headers.get('set-cookie')
  if (!setCookie) throw new Error(`DSH Web 鉴权失败：HTTP ${res.status}`)
  sessionCookie = setCookie.split(';')[0]
}

async function api(path, options = {}) {
  await ensureAuth()
  const headers = { 'x-dsh-mail-chat': '1', ...(options.headers ?? {}) }
  if (sessionCookie) headers.cookie = sessionCookie
  const res = await fetch(`${WEB}/mail-chat${path}`, { ...options, headers })
  const text = await res.text()
  let body
  try {
    body = text ? JSON.parse(text) : {}
  } catch {
    body = { error: text }
  }
  if (!res.ok) throw new Error(`${path} → HTTP ${res.status}: ${body.error ?? text}`)
  return body
}

async function send({ subject, text, attachments, inReplyTo, references }) {
  return smtp.sendMail({ from: USER, to: BRIDGE, subject, text, attachments, inReplyTo, references })
}

async function readInbox() {
  const client = new ImapFlow({ ...IMAP, auth: { user: USER, pass: PASS }, logger: false })
  await client.connect()
  try {
    const lock = await client.getMailboxLock('INBOX')
    try {
      const uids = (await client.search({ all: true }, { uid: true })) ?? []
      const rows = []
      for (const uid of uids.slice(-20)) {
        const message = await client.fetchOne(String(uid), { source: true }, { uid: true })
        if (!message?.source) continue
        const parsed = await simpleParser(message.source)
        rows.push({
          uid,
          subject: parsed.subject ?? '',
          text: parsed.text ?? '',
          messageId: parsed.messageId,
          inReplyTo: parsed.inReplyTo,
          attachments: (parsed.attachments ?? []).map(item => ({ name: item.filename, size: Number(item.size ?? 0) })),
        })
      }
      return rows
    } finally {
      lock.release()
    }
  } finally {
    await client.logout()
  }
}

async function waitReply(predicate, label, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const rows = await readInbox()
    const hit = rows.reverse().find(predicate)
    if (hit) {
      console.log(`  ✓ ${label}`)
      return hit
    }
    await sleep(3000)
  }
  throw new Error(`${label} 超时未收到回信`)
}

const results = []
async function step(name, fn) {
  process.stdout.write(`\n[${name}]\n`)
  try {
    await fn()
    results.push([name, '✅'])
  } catch (error) {
    results.push([name, `❌ ${error instanceof Error ? error.message : String(error)}`])
    console.log(`  ✗ ${error instanceof Error ? error.message : String(error)}`)
  }
}

// 1. 回复上一封回信：应追加到同一会话（首次运行时先发一封作为线程锚点）
await step('回复续聊（同一会话）', async () => {
  const rows = await readInbox()
  let last = rows.find(row => row.subject.includes('[dsh-') && row.subject.includes('DSH 真机联调'))
  if (!last) {
    const seed = await send({ subject: 'DSH 真机联调', text: '请只回复：联调开始。' })
    last = await waitReply(
      row => String(row.inReplyTo ?? '') === String(seed.messageId),
      '收到首封联调回信',
      180_000,
    )
  }
  const beforeThreads = (await api('/state')).runtime.threads
  const sent = await send({
    subject: last.subject,
    text: '继续：请只回一句「续聊成功」。',
    inReplyTo: last.messageId,
    references: last.messageId,
  })
  const reply = await waitReply(row => String(row.inReplyTo ?? '') === String(sent.messageId), '收到续聊回信')
  const after = await api('/state')
  if (after.runtime.threads !== beforeThreads) throw new Error(`线程数不应变化：${beforeThreads} → ${after.runtime.threads}`)
  if (!reply.text.includes('续聊成功')) throw new Error(`回信内容异常：${reply.text.slice(0, 120)}`)
})

// 2. /status 指令
await step('邮件指令 /status', async () => {
  const sent = await send({ subject: '真机指令 status', text: '/status' })
  const reply = await waitReply(row => String(row.inReplyTo ?? '') === String(sent.messageId), '收到 /status 回信')
  if (!reply.text.includes('今日：')) throw new Error('回信缺少统计')
  if (!reply.text.includes('Provider：')) throw new Error('回信缺少 Provider')
})

// 3. /model 切换 + 新模型回答
await step('邮件指令 /model 切换模型', async () => {
  const rows = await readInbox()
  const threadReply = rows.find(row => row.subject.includes('[dsh-') && row.text.includes('续聊成功'))
  if (!threadReply) throw new Error('找不到续聊回信作为线程锚点')
  const cmd = await send({
    subject: threadReply.subject,
    text: `/model ${SWITCH_MODEL}`,
    inReplyTo: threadReply.messageId,
    references: threadReply.messageId,
  })
  const confirm = await waitReply(row => String(row.inReplyTo ?? '') === String(cmd.messageId), '收到 /model 确认')
  if (!confirm.text.includes(SWITCH_MODEL.split('/').pop())) throw new Error('确认里没有新模型名')
  const probe = await send({
    subject: threadReply.subject,
    text: '一句话说明你现在运行在哪个模型上。',
    inReplyTo: confirm.messageId,
    references: confirm.messageId,
  })
  const answer = await waitReply(row => String(row.inReplyTo ?? '') === String(probe.messageId), '收到切换模型后的回答')
  if (!answer.text.includes(`模型 ${SWITCH_MODEL}`)) throw new Error(`回答页脚未体现新模型：${answer.text.slice(-200)}`)
})

// 4. 入站附件：agent 用 mail_attachment 读取
await step('入站附件（mail_attachment 工具）', async () => {
  const sent = await send({
    subject: '真机附件测试',
    text: '请用 mail_attachment 工具下载附件，然后原样告诉我附件里的文字内容。',
    attachments: [{ filename: 'secret.txt', content: Buffer.from('E2E-SECRET-9527', 'utf8') }],
  })
  const reply = await waitReply(row => String(row.inReplyTo ?? '') === String(sent.messageId), '收到附件处理回信')
  if (!reply.text.includes('E2E-SECRET-9527')) throw new Error(`回信里没有附件内容：${reply.text.slice(0, 200)}`)
})

// 5. 出站附件：agent 建文件后用 mail_attach 回信
await step('出站附件（mail_attach 工具）', async () => {
  const sent = await send({
    subject: '真机出站附件测试',
    text: '请在工作区创建 report.txt，内容写 hello-mail-attach，然后用 mail_attach 工具把 report.txt 附在回信里发给我。',
  })
  const reply = await waitReply(
    row => String(row.inReplyTo ?? '') === String(sent.messageId) && (row.attachments ?? []).length > 0,
    '收到带附件的回信',
    180_000,
  )
  const file = reply.attachments.find(item => item.name === 'report.txt')
  if (!file) throw new Error(`附件列表异常：${JSON.stringify(reply.attachments)}`)
})

// 6. 设置 API：改一个字段并确认持久化
await step('设置 API（读写）', async () => {
  const before = await api('/state')
  const current = before.settings.reply.minReplyIntervalSeconds
  const target = current === 0 ? 1 : 0
  await api('/config', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ reply: { minReplyIntervalSeconds: target } }),
  })
  await sleep(2500)
  const after = await api('/state')
  if (after.settings.reply.minReplyIntervalSeconds !== target) throw new Error('设置未持久化')
  await api('/config', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ reply: { minReplyIntervalSeconds: current } }),
  })
})

// 7. 审批：请求写工作区外的文件，看是否触发审批邮件
await step('邮件审批（真实 host）', async () => {
  const sent = await send({
    subject: '真机审批测试',
    text: '请用 bash 在 /tmp 下创建一个文件 /tmp/dsh-mail-approval-test.txt，内容写 approved。如果系统要求审批，请停下来等待，不要在邮件里自行批准。',
  })
  const deadline = Date.now() + 90_000
  let approvalMail
  while (Date.now() < deadline) {
    const rows = await readInbox()
    approvalMail = rows.reverse().find(row => row.subject.includes('需要批准') && !row.text.includes('批准测试已'))
    if (approvalMail) break
    await sleep(3000)
  }
  if (!approvalMail) {
    console.log('  （未触发审批：当前 profile 可能不需要审批，跳过）')
    return
  }
  const token = /YES ([0-9a-f]{8})/.exec(approvalMail.text)?.[1]
  if (!token) throw new Error('审批邮件里没有 token')
  const decided = await send({
    subject: approvalMail.subject,
    text: `YES ${token}`,
    inReplyTo: approvalMail.messageId,
    references: approvalMail.messageId,
  })
  const notice = await waitReply(row => String(row.inReplyTo ?? '') === String(decided.messageId), '收到审批结果回信', 60_000)
  if (!notice.text.includes('已批准')) throw new Error('审批结果不是已批准')
  const finalReply = await waitReply(row => String(row.inReplyTo ?? '') === String(sent.messageId), '收到审批后的最终回信', 120_000)
  if (!finalReply.text) throw new Error('审批后没有最终回信')
})

console.log('\n=== 结果汇总 ===')
for (const [name, status] of results) console.log(`${status}  ${name}`)
const failed = results.filter(([, status]) => status.startsWith('❌'))
process.exit(failed.length === 0 ? 0 : 1)
