#!/usr/bin/env node
/**
 * 真机内容级校验：不只确认"收到回信"，而是逐项检查回信正文、线程头、页脚、
 * 引用、附件字节与长回答截断等实际内容。
 *
 * 前置：独立 mailtest profile 已在跑（默认 http://127.0.0.1:18765），GreenMail 已启动。
 * 用法：node scripts/live-content-check.mjs
 *       MAIL_DUMP=1 node scripts/live-content-check.mjs   # 同时打印每封回信正文
 *
 * 环境变量与 live-profile-test.mjs 相同（MAIL_WEB_URL 可带 ?token= / MAIL_WEB_TOKEN / MAIL_SMTP_* /
 * MAIL_IMAP_* / MAIL_*_ADDR / MAIL_USER_PASS / MAIL_SWITCH_MODEL）。
 */
import nodemailer from 'nodemailer'
import { ImapFlow } from 'imapflow'
import { simpleParser } from 'mailparser'

const SMTP = { host: process.env.MAIL_SMTP_HOST ?? '127.0.0.1', port: Number(process.env.MAIL_SMTP_PORT ?? 3025), secure: false, ignoreTLS: true }
const IMAP = { host: process.env.MAIL_IMAP_HOST ?? '127.0.0.1', port: Number(process.env.MAIL_IMAP_PORT ?? 3143), secure: false }
const BRIDGE = process.env.MAIL_BRIDGE_ADDR ?? 'bridge@example.com'
const USER = process.env.MAIL_USER_ADDR ?? 'user@example.com'
const PASS = process.env.MAIL_USER_PASS ?? 'pass'
const WEB_INPUT = new URL(process.env.MAIL_WEB_URL ?? 'http://127.0.0.1:18765')
const WEB_TOKEN = process.env.MAIL_WEB_TOKEN ?? WEB_INPUT.searchParams.get('token') ?? ''
WEB_INPUT.search = ''
WEB_INPUT.hash = ''
const WEB = WEB_INPUT.toString().replace(/\/$/, '')
const SWITCH_MODEL = process.env.MAIL_SWITCH_MODEL ?? 'opencode-go/deepseek-v4-pro'
const DUMP = process.env.MAIL_DUMP === '1'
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
  const response = await fetch(`${WEB}/mail-chat${path}`, { ...options, headers })
  const text = await response.text()
  let body
  try {
    body = text ? JSON.parse(text) : {}
  } catch {
    body = { error: text }
  }
  if (!response.ok) throw new Error(`${path} → HTTP ${response.status}: ${body.error ?? text}`)
  return body
}

async function waitSettled() {
  for (let i = 0; i < 40; i += 1) {
    const state = await api('/state').catch(() => undefined)
    if (state?.runtime?.stats) return state
    await sleep(1000)
  }
  throw new Error('插件配置重载后状态未就绪')
}

function getPath(object, path) {
  return path.split('.').reduce((value, key) => (value == null ? undefined : value[key]), object)
}

/** 写配置并等待 /state 反映预期值（避免重载竞态）。 */
async function setConfig(patch, expect = {}) {
  await api('/config', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  })
  const deadline = Date.now() + 40_000
  while (Date.now() < deadline) {
    const state = await api('/state').catch(() => undefined)
    if (state?.settings) {
      const ok = Object.entries(expect).every(([path, value]) => JSON.stringify(getPath(state.settings, path)) === JSON.stringify(value))
      if (ok) {
        await sleep(1500)
        return state
      }
    }
    await sleep(700)
  }
  throw new Error(`配置重载后未达到预期：${JSON.stringify(expect)}`)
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
      for (const uid of uids.slice(-25)) {
        const message = await client.fetchOne(String(uid), { source: true }, { uid: true })
        if (!message?.source) continue
        const parsed = await simpleParser(message.source)
        rows.push({
          uid,
          subject: parsed.subject ?? '',
          text: parsed.text ?? '',
          html: parsed.html ?? '',
          messageId: parsed.messageId,
          inReplyTo: parsed.inReplyTo,
          autoSubmitted: String(parsed.headers.get('auto-submitted') ?? ''),
          attachments: (parsed.attachments ?? []).map(item => ({
            name: item.filename,
            size: Number(item.size ?? 0),
            content: item.content,
          })),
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

async function waitReply(predicate, label, timeoutMs = 360_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const rows = (await readInbox()).reverse()
    const hit = rows.find(predicate)
    if (hit) {
      console.log(`  ✓ ${label}`)
      if (DUMP) {
        console.log('  ── 回信正文 ──')
        console.log(
          hit.text
            .split('\n')
            .map(line => `  │ ${line}`)
            .join('\n')
            .slice(0, 3000),
        )
        if (hit.attachments.length) console.log('  ── 附件 ──', hit.attachments.map(item => `${item.name}(${item.size}B)`).join(', '))
        console.log('  ────────────')
      }
      return hit
    }
    await sleep(3000)
  }
  throw new Error(`${label} 超时`)
}

const bodyBeforeFooter = text => String(text ?? '').split('\n——\n')[0].trim()

const results = []
const SKIP = (process.env.MAIL_SKIP ?? '').split(',').map(item => item.trim()).filter(Boolean)
async function step(name, fn) {
  if (SKIP.some(token => name.includes(token))) {
    results.push([name, '⏭ skipped'])
    return
  }
  process.stdout.write(`\n[${name}]\n`)
  try {
    await fn()
    results.push([name, '✅'])
  } catch (error) {
    results.push([name, `❌ ${error instanceof Error ? error.message : String(error)}`])
    console.log(`  ✗ ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** 发一封新主题邮件并等待回信，返回回信对象。 */
async function ask(subject, text) {
  const sent = await send({ subject, text })
  return waitReply(row => String(row.inReplyTo ?? '') === String(sent.messageId), `收到回信：${subject}`)
}

// 基线：归一化可能被上次运行/中断留下的配置
await setConfig(
  {
    useAllowlist: false,
    maxReplyChars: 2000,
    reply: { footerMode: 'session', quoteOriginal: false, minReplyIntervalSeconds: 0 },
  },
  { 'reply.footerMode': 'session', 'reply.quoteOriginal': false, maxReplyChars: 2000, useAllowlist: false },
)

await step('内容：回信确实回答了问题', async () => {
  const reply = await ask('内容校验-精确回答', '请只回复数字 42，除此之外不要输出任何内容。')
  const body = bodyBeforeFooter(reply.text)
  if (!/^42\b/.test(body)) throw new Error(`正文不是 42：${JSON.stringify(body.slice(0, 120))}`)
  if (body.length > 80) throw new Error(`正文过长（${body.length} 字符），可能没有遵守指令`)
})

await step('内容：线程头与主题标记', async () => {
  const rows = (await readInbox()).reverse()
  const last = rows.find(row => row.subject.includes('[dsh-'))
  if (!last) throw new Error('找不到回信')
  const tags = last.subject.match(/\[dsh-[0-9a-f]{6,12}\]/g) ?? []
  if (tags.length !== 1) throw new Error(`主题标记应恰好 1 个，实际 ${tags.length}：${last.subject}`)
  if (!last.subject.startsWith('Re: ')) throw new Error(`主题缺少 Re:：${last.subject}`)
  if (!last.inReplyTo) throw new Error('回信缺少 In-Reply-To')
  if (!/auto-replied/i.test(last.autoSubmitted)) throw new Error(`Auto-Submitted 头异常：${last.autoSubmitted}`)
})

let modelThread
await step('内容：/model 后页脚显示真实模型', async () => {
  const rows = (await readInbox()).reverse()
  modelThread = rows.find(row => row.subject.includes('[dsh-') && row.subject.includes('精确回答'))
  if (!modelThread) throw new Error('找不到线程锚点')
  const cmd = await send({
    subject: modelThread.subject,
    text: `/model ${SWITCH_MODEL}`,
    inReplyTo: modelThread.messageId,
    references: modelThread.messageId,
  })
  await waitReply(row => String(row.inReplyTo ?? '') === String(cmd.messageId), '收到 /model 确认')
  const probe = await send({
    subject: modelThread.subject,
    text: '请只回复 OK 两个字母。',
    inReplyTo: cmd.messageId,
    references: [modelThread.messageId, cmd.messageId],
  })
  const reply = await waitReply(row => String(row.inReplyTo ?? '') === String(probe.messageId), '收到新模型回答')
  if (!bodyBeforeFooter(reply.text).includes('OK')) throw new Error('正文没有 OK')
  if (!reply.text.includes(`模型 ${SWITCH_MODEL}`)) {
    throw new Error(`页脚模型不对：${reply.text.split('\n').slice(-4).join(' | ')}`)
  }
})

await step('内容：Markdown 渲染为 HTML 回信', async () => {
  const reply = await ask(
    '内容校验-Markdown渲染',
    '请严格用 Markdown 回复，包含：一个一级标题「渲染验证」，一段带 **加粗文字** 和 `行内代码` 的文字，一个两项的无序列表，以及一个用三个反引号包裹的代码块。不要输出 HTML。',
  )
  if (!reply.html) throw new Error('回信缺少 HTML 备选部分（只收到纯文本）')
  if (!/^<!doctype html>/i.test(reply.html)) throw new Error('HTML 不是完整文档')
  if (!reply.text.includes('**') && !reply.text.includes('#')) {
    throw new Error(`纯文本部分未保留 Markdown：${JSON.stringify(reply.text.slice(0, 120))}`)
  }
  const checks = [
    ['标题', /<h[1-6][\s>]/.test(reply.html)],
    ['加粗', /<strong[\s>]/.test(reply.html)],
    ['行内代码', /<code[\s>]/.test(reply.html)],
    ['代码块', /<pre[\s>]/.test(reply.html)],
    ['列表', /<(ul|ol)[\s>]/.test(reply.html)],
  ]
  for (const [label, ok] of checks) {
    if (!ok) throw new Error(`HTML 渲染缺少${label}：${reply.html.slice(0, 500)}`)
  }
})

await step('内容：Markdown 渲染开关（关闭后只发纯文本）', async () => {
  await setConfig({ reply: { renderMarkdown: false } }, { 'reply.renderMarkdown': false })
  let reply
  try {
    const sent = await send({ subject: '内容校验-HTML关闭', text: '/help' })
    reply = await waitReply(row => String(row.inReplyTo ?? '') === String(sent.messageId), '收到关闭渲染后的 /help 回信')
  } finally {
    await setConfig({ reply: { renderMarkdown: true } }, { 'reply.renderMarkdown': true })
  }
  if (reply.html) throw new Error('关闭 Markdown 渲染后仍收到 HTML 部分')
  if (!reply.text.includes('/status')) throw new Error('/help 纯文本缺少 /status')
})

await step('内容：出站附件字节正确', async () => {
  const reply = await ask(
    '内容校验-出站附件',
    '请在工作区创建 outbound-check.txt，内容严格为 hello-mail-attach，然后用 mail_attach 把它附在回信里。',
  )
  const file = reply.attachments.find(item => item.name === 'outbound-check.txt')
  if (!file) throw new Error(`回信没有该附件：${JSON.stringify(reply.attachments.map(a => a.name))}`)
  const bytes = Buffer.isBuffer(file.content) ? file.content : Buffer.from(String(file.content ?? ''))
  if (bytes.toString('utf8') !== 'hello-mail-attach') {
    throw new Error(`附件字节不符：${JSON.stringify(bytes.toString('utf8').slice(0, 80))}`)
  }
})

await step('内容：引用原文开关生效', async () => {
  await setConfig({ reply: { quoteOriginal: true } }, { 'reply.quoteOriginal': true })
  const marker = 'QUOTED-ORIGINAL-LINE-7788'
  const sent = await send({ subject: '内容校验-引用原文', text: `${marker}\n请只回复 QUOTED-OK。` })
  try {
    const reply = await waitReply(row => String(row.inReplyTo ?? '') === String(sent.messageId), '收到引用回信')
    if (!reply.text.includes(`> ${marker}`)) throw new Error('回信里没有引用原文行')
    if (!bodyBeforeFooter(reply.text).includes('QUOTED-OK')) throw new Error('正文没有 QUOTED-OK')
  } finally {
    await setConfig({ reply: { quoteOriginal: false } }, { 'reply.quoteOriginal': false })
  }
})

await step('内容：自定义页脚模板生效', async () => {
  await setConfig(
    { reply: { footerMode: 'custom', footerText: '— custom-footer · {session} · {turn}' } },
    { 'reply.footerMode': 'custom' },
  )
  let reply
  try {
    reply = await ask('内容校验-自定义页脚', '请只回复 FOOTER-OK。')
  } finally {
    await setConfig({ reply: { footerMode: 'session' } }, { 'reply.footerMode': 'session' })
  }
  if (!reply.text.includes('— custom-footer · ')) throw new Error('自定义页脚缺失')
  if (!/— custom-footer · [0-9a-f]{8} · \d+/.test(reply.text)) throw new Error(`页脚占位符未被替换：${reply.text.split('\n').slice(-3).join(' | ')}`)
  if (!bodyBeforeFooter(reply.text).includes('FOOTER-OK')) throw new Error('正文没有 FOOTER-OK')
})

await step('内容：长回答截断 + 全文 .md 附件', async () => {
  await setConfig({ maxReplyChars: 600 }, { maxReplyChars: 600 })
  let reply
  try {
    reply = await ask('内容校验-长回答', '请把数字 1 到 300 每个数字单独一行列出来，不要遗漏。')
  } finally {
    await setConfig({ maxReplyChars: 2000 }, { maxReplyChars: 2000 })
  }
  if (!reply.text.includes('完整内容见附件')) throw new Error('正文没有截断提示')
  const md = reply.attachments.find(item => /^answer-.*\.md$/.test(item.name ?? ''))
  if (!md) throw new Error(`没有 answer-*.md 附件：${JSON.stringify(reply.attachments.map(a => a.name))}`)
  const content = Buffer.isBuffer(md.content) ? md.content.toString('utf8') : String(md.content ?? '')
  if (!content.includes('300')) throw new Error('全文附件里没有到 300')
  if (content.length <= 600) throw new Error(`全文附件过短：${content.length}`)
})

await step('内容：/status 数值与实际状态一致', async () => {
  const state = await api('/state')
  const sent = await send({ subject: '内容校验-status', text: '/status' })
  const reply = await waitReply(row => String(row.inReplyTo ?? '') === String(sent.messageId), '收到 /status 回信')
  const checks = [
    ['Provider：imap-smtp', reply.text.includes('Provider：imap-smtp')],
    ['邮箱地址', reply.text.includes(state.runtime.user ?? 'bridge@example.com')],
    ['工作区', reply.text.includes(state.runtime.workspaceRoot ?? '')],
    ['线程数', reply.text.includes(`线程：${state.runtime.threads} 个`)],
    ['今日统计', /今日：来信 \d+ · 回信 \d+ · 失败 \d+/.test(reply.text)],
  ]
  for (const [label, ok] of checks) if (!ok) throw new Error(`/status 缺少数值：${label}`)
})

console.log('\n=== 内容校验汇总 ===')
for (const [name, status] of results) console.log(`${status}  ${name}`)
const failed = results.filter(([, status]) => status.startsWith('❌'))
process.exit(failed.length === 0 ? 0 : 1)
