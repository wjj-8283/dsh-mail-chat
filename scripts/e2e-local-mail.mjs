#!/usr/bin/env node
/**
 * 本地端到端测试：真实 IMAP/SMTP 协议（GreenMail 内存服务器）。
 *
 * 覆盖：
 *  1) Provider + Connector：收信、游标、附件元数据与按需下载、发信；
 *  2) 会话桥：邮件 → 建会话 → 注入 → 回合结束 → 真实 SMTP 回信；
 *  3) 回复回信 → 追加到同一会话（不再新建）；
 *  4) 邮件指令：/help 不建会话、直接回帮助。
 *
 * 用法：
 *   node scripts/e2e-local-mail.mjs
 *   node scripts/e2e-local-mail.mjs --keep-server   # 跑完不关 GreenMail
 *
 * 依赖：Java（运行 GreenMail）；首次运行需要 .cache/greenmail-standalone-2.1.0.jar。
 * 端口：SMTP 3025 / IMAP 3143（GreenMail test setup 默认端口）。
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import nodemailer from 'nodemailer'
import { ImapFlow } from 'imapflow'
import { simpleParser } from 'mailparser'
import { MailConnector } from '../lib/connector.js'
import { SessionBridge } from '../lib/bridge.js'
import { setLogFile, configureLog } from '../lib/log.js'

const HERE = fileURLToPath(new URL('.', import.meta.url))
const ROOT = resolve(HERE, '..')
const JAR = join(ROOT, '.cache', 'greenmail-standalone-2.1.0.jar')
const SMTP_PORT = 3025
const IMAP_PORT = 3143
const USERS = 'bridge:pass@example.com,user:pass@example.com'
const BRIDGE_USER = 'bridge@example.com'
const BRIDGE_PASS = 'pass'
const USER_ADDR = 'user@example.com'
const USER_PASS = 'pass'

const workspace = await mkdtemp(join(tmpdir(), 'dsh-mail-e2e-'))
setLogFile(join(workspace, 'plugin.log'))
configureLog({ level: 'info' })

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function portOpen(port) {
  return new Promise(resolve => {
    const socket = createConnection({ host: '127.0.0.1', port }, () => {
      socket.destroy()
      resolve(true)
    })
    socket.on('error', () => resolve(false))
    socket.setTimeout(1000, () => {
      socket.destroy()
      resolve(false)
    })
  })
}

let startedServer = false
let serverPid
async function ensureGreenMail() {
  if (await portOpen(SMTP_PORT)) return
  try {
    await stat(JAR)
  } catch {
    throw new Error(
      `找不到 ${JAR}。请先下载：\n` +
        '  mkdir -p .cache && curl -L -o .cache/greenmail-standalone-2.1.0.jar \\\n' +
        '  https://repo1.maven.org/maven2/com/icegreen/greenmail-standalone/2.1.0/greenmail-standalone-2.1.0.jar',
    )
  }
  const child = spawn('java', [
    '-Dgreenmail.setup.test.smtp',
    '-Dgreenmail.setup.test.imap',
    `-Dgreenmail.users=${USERS}`,
    '-Dgreenmail.users.login=email',
    '-Dgreenmail.hostname=127.0.0.1',
    '-jar',
    JAR,
  ], {
    cwd: ROOT,
    stdio: 'ignore',
    detached: true,
  })
  child.unref()
  startedServer = true
  serverPid = child.pid
  for (let i = 0; i < 40; i += 1) {
    await sleep(500)
    if (await portOpen(SMTP_PORT)) return
  }
  throw new Error('GreenMail 启动超时')
}

const smtpTransport = nodemailer.createTransport({
  host: '127.0.0.1',
  port: SMTP_PORT,
  secure: false,
  ignoreTLS: true,
  tls: { rejectUnauthorized: false },
})

async function sendMail({ from, to, subject, text, attachments, inReplyTo, references, messageId }) {
  return smtpTransport.sendMail({
    from,
    to,
    subject,
    text,
    attachments,
    inReplyTo,
    references,
    messageId,
  })
}

/** 读某个邮箱的 INBOX（按主题/Message-ID 过滤），带超时重试。 */
async function waitForMail(user, pass, predicate, { timeoutMs = 12_000, intervalMs = 500 } = {}) {
  const deadline = Date.now() + timeoutMs
  let lastError
  while (Date.now() < deadline) {
    const client = new ImapFlow({
      host: '127.0.0.1',
      port: IMAP_PORT,
      secure: false,
      auth: { user, pass },
      logger: false,
    })
    try {
      await client.connect()
      const lock = await client.getMailboxLock('INBOX')
      try {
        const uids = (await client.search({ all: true }, { uid: true })) ?? []
        for (const uid of uids.slice(-10).reverse()) {
          const message = await client.fetchOne(String(uid), { source: true }, { uid: true })
          if (!message?.source) continue
          const parsed = await simpleParser(message.source)
          const candidate = {
            uid,
            subject: parsed.subject ?? '',
            text: parsed.text ?? '',
            html: parsed.html ?? '',
            messageId: parsed.messageId,
            inReplyTo: parsed.inReplyTo,
            references: parsed.references,
            attachments: (parsed.attachments ?? []).map(item => ({ name: item.filename, size: Number(item.size ?? 0) })),
          }
          if (predicate(candidate)) return candidate
        }
      } finally {
        lock.release()
      }
    } catch (error) {
      lastError = error
    } finally {
      try {
        await client.logout()
      } catch {
        /* 忽略 */
      }
    }
    await sleep(intervalMs)
  }
  throw new Error(`等待邮件超时${lastError ? `：${lastError.message}` : ''}`)
}

/** 清空一个邮箱（避免上一次运行的邮件干扰断言）。 */
async function purgeMailbox(user, pass) {
  const client = new ImapFlow({
    host: '127.0.0.1',
    port: IMAP_PORT,
    secure: false,
    auth: { user, pass },
    logger: false,
  })
  await client.connect()
  try {
    const lock = await client.getMailboxLock('INBOX')
    try {
      const uids = (await client.search({ all: true }, { uid: true })) ?? []
      if (uids.length) await client.messageDelete(uids, { uid: true })
    } finally {
      lock.release()
    }
  } finally {
    await client.logout()
  }
}

function providerConfig() {
  return {
    provider: {
      id: 'imap-smtp',
      config: {
        authMode: 'credentials',
        user: BRIDGE_USER,
        password: BRIDGE_PASS,
        from: BRIDGE_USER,
        imap: { host: '127.0.0.1', port: IMAP_PORT, secure: false, mailbox: 'INBOX' },
        smtp: { host: '127.0.0.1', port: SMTP_PORT, secure: false },
      },
    },
    stateFile: join(workspace, '_state', 'mail-state.json'),
    threadStateFile: join(workspace, '_state', 'threads.json'),
    pollSeconds: 1,
    maxAttachmentMB: 10,
    reply: { minReplyIntervalSeconds: 0 },
  }
}

// ---------------------------------------------------------------- 准备
await ensureGreenMail()
await purgeMailbox(BRIDGE_USER, BRIDGE_PASS)
await purgeMailbox(USER_ADDR, USER_PASS)
console.log(`GreenMail 就绪（SMTP :3025 / IMAP :3143），工作目录: ${workspace}`)

// ---------------------------------------------------------------- 1) Provider + Connector
{
  const delivered = []
  const connector = new MailConnector({
    config: { ...providerConfig(), provider: { ...providerConfig().provider, config: { ...providerConfig().provider.config, startupBacklog: 0 } } },
    ctx: { logger: {} },
    onMail: async mail => delivered.push(mail),
  })
  await connector.start()
  await sleep(300)

  // 无附件来信
  const first = await sendMail({ from: USER_ADDR, to: BRIDGE_USER, subject: 'E2E 收信一', text: '这是第一封测试邮件' })
  const deadline = Date.now() + 10_000
  while (delivered.length < 1 && Date.now() < deadline) await sleep(300)
  assert.ok(delivered.length >= 1, `Connector 应收到第一封邮件（已投递: ${JSON.stringify(delivered.map(m => m.subject))}）`)
  const mail1 = delivered.find(item => item.subject === 'E2E 收信一')
  assert.ok(mail1, '应找到第一封邮件')
  assert.equal(mail1.from, USER_ADDR)
  assert.ok(mail1.text.includes('这是第一封测试邮件'))
  assert.equal(mail1.messageId, first.messageId ?? mail1.messageId)
  console.log('  ✓ 收信 / 游标 / 字段')

  // 附件来信
  await sendMail({
    from: USER_ADDR,
    to: BRIDGE_USER,
    subject: 'E2E 收信二（附件）',
    text: '带附件的邮件',
    attachments: [{ filename: 'note.txt', content: Buffer.from('attachment-bytes-e2e', 'utf8') }],
  })
  const deadline2 = Date.now() + 10_000
  while (!delivered.some(item => item.subject === 'E2E 收信二（附件）') && Date.now() < deadline2) await sleep(300)
  const mail2 = delivered.find(item => item.subject === 'E2E 收信二（附件）')
  assert.ok(mail2, 'Connector 应收到附件邮件')
  assert.equal(mail2.attachments[0]?.name, 'note.txt')
  const downloaded = await connector.downloadAttachment({
    uid: mail2.uid,
    name: 'note.txt',
    destDir: join(workspace, '_attachments'),
  })
  assert.equal(await readFile(downloaded.path, 'utf8'), 'attachment-bytes-e2e')
  console.log('  ✓ 附件元数据 / 按需下载')

  // 发信
  await connector.send({
    to: USER_ADDR,
    subject: 'Re: E2E 收信一 [dsh-test01]',
    text: 'provider 回信测试',
    html: '<!doctype html><html><body><h1>provider html 测试</h1></body></html>',
    inReplyTo: mail1.messageId,
    references: mail1.messageId,
    messageId: '<dsh.e2e.provider.1@local>',
  })
  const reply = await waitForMail(USER_ADDR, USER_PASS, item => item.subject.includes('provider 回信测试') || item.subject.includes('E2E 收信一'))
  assert.ok(reply.text.includes('provider 回信测试'))
  assert.ok(reply.html.includes('<h1>provider html 测试</h1>'), '发送时应带 html 备选部分')
  assert.ok(reply.inReplyTo, '回信应带 In-Reply-To')
  console.log('  ✓ SMTP 发信 / text+html / 线程头')
  await connector.stop()
}

// ---------------------------------------------------------------- Bridge mock DSH 服务
function createBridge({ connector, workspaceRoot }) {
  const created = []
  const followups = []
  const selections = []
  const cancelled = []
  const session = { id: 'session-test', get seq() { return 0 } }
  const emitTurn = (text, reason = { kind: 'completed' }) => {
    bridge.onSessionEvent({ id: session.id }, {
      type: 'assistant/message',
      data: { turn: 1, message: { content: [{ type: 'text', text }] } },
    })
    bridge.onSessionEvent({ id: session.id }, { type: 'turn/end', data: { turn: 1, reason } })
  }
  const agent = {
    session,
    followup: message => {
      followups.push(message)
      const prompt = String(message.content?.[0]?.text ?? '')
      setTimeout(() => {
        void (async () => {
          try {
            if (prompt.includes('跑错')) {
              emitTurn('', { kind: 'error', error: { code: 'E2E_FAIL', message: 'synthetic failure', stack: 'Error: synthetic failure\n  at e2e' } })
              return
            }
            if (prompt.includes('长回答')) {
              emitTurn('长回答内容。'.repeat(80))
              return
            }
            if (prompt.includes('发附件')) {
              await bridge.queueAttachment(session.id, 'report.txt')
              emitTurn('已把报告作为附件发给你。')
              return
            }
            emitTurn('自动回复：收到你的邮件')
          } catch (error) {
            emitTurn('', { kind: 'error', error: { code: 'E2E_HARNESS', message: String(error) } })
          }
        })()
      }, 60)
    },
    model: { select: selection => selections.push(selection) },
    cancel: cause => cancelled.push(cause),
  }
  const ctx = {
    logger: {},
    sessions: { flush: async () => true },
    get(name) {
      if (name === 'sessionController') {
        return {
          create: async request => {
            created.push(request)
            session.id = request.sessionId
          },
          resolveAgent: async sessionId => {
            session.id = sessionId
            return { agent }
          },
        }
      }
      if (name === 'workspaceRegistry') {
        return { resolveByPath: async () => ({ attachSession: async id => created.push({ attached: id }) }) }
      }
      if (name === 'sessionTitle') return { get: () => undefined, rename: () => {} }
      return undefined
    },
  }
  const bridge = new SessionBridge({
    ctx,
    config: { ...providerConfig(), workspaceRoot, replyTagPrefix: 'dsh', maxReplyChars: 200 },
    mail: {
      send: options => connector.send(options),
      downloadAttachment: options => connector.downloadAttachment(options),
    },
    runtimeStatus: () => connector.status(),
  })
  return { bridge, created, followups, selections, cancelled }
}

// ---------------------------------------------------------------- 2) 会话桥：建会话 + 回信
{
  const connectorHolder = {}
  const bridgeState = { created: [], followups: [], selections: [], cancelled: [] }
  const mailboxDeliveries = []
  const connector = new MailConnector({
    config: providerConfig(),
    ctx: { logger: {} },
    onMail: async mail => {
      mailboxDeliveries.push(mail)
      await connectorHolder.bridge?.onMail(mail)
    },
  })
  const harness = createBridge({ connector, workspaceRoot: join(workspace, 'bridge-workspace') })
  connectorHolder.bridge = harness.bridge
  Object.assign(bridgeState, harness)
  await harness.bridge.init()
  await connector.start()
  await sleep(300)

  const inbound = await sendMail({ from: USER_ADDR, to: BRIDGE_USER, subject: 'E2E 桥接首次', text: '请帮我处理这件事' })
  const replyOne = await waitForMail(USER_ADDR, USER_PASS, item => item.subject.includes('E2E 桥接首次') && item.subject.includes('[dsh-'))
  assert.ok(replyOne.text.includes('自动回复：'), '回信应包含 agent 输出')
  assert.ok(replyOne.html.startsWith('<!doctype html>'), '回信应带完整 HTML 文档')
  assert.ok(replyOne.html.includes('自动回复：'), 'HTML 备选部分应包含回答内容')
  assert.equal(harness.created.filter(item => item.sessionId).length, 1, '应创建一个会话')
  assert.equal(harness.followups.length, 1, '应注入一条用户消息')
  assert.equal(replyOne.inReplyTo, inbound.messageId, '回信 In-Reply-To 应指向来信')
  console.log('  ✓ 邮件 → 建会话 → 注入 → 回合回信')

  // 3) 回复回信 → 追加同一会话
  await sendMail({
    from: USER_ADDR,
    to: BRIDGE_USER,
    subject: replyOne.subject,
    text: '继续追问一句',
    inReplyTo: replyOne.messageId,
    references: replyOne.messageId,
  })
  const replyTwo = await waitForMail(USER_ADDR, USER_PASS, item => item.subject.includes('E2E 桥接首次') && item.subject.includes('[dsh-') && item.messageId !== replyOne.messageId)
  assert.ok(replyTwo.text.includes('自动回复：'), '第二封也应收到回信')
  assert.equal(harness.created.filter(item => item.sessionId).length, 1, '回复不应新建会话')
  assert.equal(harness.followups.length, 2, '应追加一条用户消息')
  console.log('  ✓ 回复邮件 → 追加同一会话')

  // 4) 邮件指令：/help 不建会话、不注入
  const createdBefore = harness.created.filter(item => item.sessionId).length
  const followupsBefore = harness.followups.length
  await sendMail({ from: USER_ADDR, to: BRIDGE_USER, subject: 'E2E 指令 help', text: '/help' })
  const helpReply = await waitForMail(USER_ADDR, USER_PASS, item => item.subject.includes('指令帮助'))
  assert.ok(helpReply.text.includes('/status'), '帮助回信应列出指令')
  assert.equal(harness.created.filter(item => item.sessionId).length, createdBefore, '/help 不应建会话')
  assert.equal(harness.followups.length, followupsBefore, '/help 不应注入会话')
  console.log('  ✓ 邮件指令 /help（不建会话、不进模型）')

  const sessionId = harness.created.find(item => item.sessionId).sessionId

  // 5) /status 与 /model 指令
  await sendMail({ from: USER_ADDR, to: BRIDGE_USER, subject: 'E2E 指令 status', text: '/status' })
  const statusReply = await waitForMail(USER_ADDR, USER_PASS, item => item.subject.includes('状态'))
  assert.ok(statusReply.text.includes('今日：'), '/status 应返回统计')
  assert.ok(statusReply.text.includes('Provider：'), '/status 应返回 Provider')

  await sendMail({
    from: USER_ADDR,
    to: BRIDGE_USER,
    subject: replyOne.subject,
    text: '/model opencode-go/e2e-model',
    inReplyTo: replyOne.messageId,
    references: replyOne.messageId,
  })
  const modelReply = await waitForMail(USER_ADDR, USER_PASS, item => item.subject.includes('模型') && item.messageId !== statusReply.messageId)
  assert.ok(modelReply.text.includes('e2e-model'), '/model 应回切换确认')
  assert.equal(harness.bridge.threads.get(sessionId)?.model?.model, 'e2e-model', '线程模型应更新')
  console.log('  ✓ 邮件指令 /status /model')

  // 6) 出站附件：agent 用 mail_attach 排队 → 回信带附件
  await writeFile(join(harness.bridge.workspaceRoot, 'report.txt'), 'outbound-attachment-e2e', 'utf8')
  await sendMail({ from: USER_ADDR, to: BRIDGE_USER, subject: 'E2E 发附件', text: '请把报告发附件给我' })
  const attachReply = await waitForMail(USER_ADDR, USER_PASS, item => item.subject.includes('E2E 发附件') && item.subject.includes('[dsh-'))
  assert.ok(attachReply.attachments.some(item => item.name === 'report.txt'), '回信应带 report.txt 附件')
  console.log('  ✓ 出站附件（mail_attach → 回信带附件）')

  // 7) 长回答：截断 + 全文 .md 附件
  await sendMail({ from: USER_ADDR, to: BRIDGE_USER, subject: 'E2E 长回答', text: '请给我一个长回答' })
  const longReply = await waitForMail(USER_ADDR, USER_PASS, item => item.subject.includes('E2E 长回答') && item.subject.includes('[dsh-'))
  assert.ok(longReply.text.includes('完整内容见附件'), '长回答应截断并提示附件')
  assert.ok(longReply.attachments.some(item => /^answer-.*\.md$/.test(item.name)), '长回答应带 .md 附件')
  console.log('  ✓ 长回答截断 + .md 附件')

  // 8) 错误邮件：摘要正文 + 日志附件
  await sendMail({ from: USER_ADDR, to: BRIDGE_USER, subject: 'E2E 跑错', text: '请跑错一次' })
  const errorReply = await waitForMail(USER_ADDR, USER_PASS, item => item.subject.includes('执行失败'))
  assert.ok(errorReply.text.includes('执行失败'), '错误回信应说明失败')
  assert.ok(errorReply.attachments.some(item => /^error-.*\.log$/.test(item.name)), '错误回信应带日志附件')
  console.log('  ✓ 错误邮件（摘要 + 日志附件）')

  // 9) 邮件审批：触发审批 → 邮件回 YES token → allowed-once + 确认邮件
  const nextFn = async () => 'unavailable'
  const approvalPromise = harness.bridge.handleApprovalRequest(
    { agent: { session: { id: sessionId } }, toolName: 'bash', reason: 'E2E 审批测试' },
    nextFn,
  )
  const approvalMail = await waitForMail(USER_ADDR, USER_PASS, item => item.subject.includes('需要批准'))
  assert.ok(approvalMail.text.includes('YES '), '审批邮件应包含 YES <token>')
  const token = /YES ([0-9a-f]{8})/.exec(approvalMail.text)?.[1]
  assert.ok(token)
  await sendMail({
    from: USER_ADDR,
    to: BRIDGE_USER,
    subject: approvalMail.subject,
    text: `YES ${token}`,
    inReplyTo: approvalMail.messageId,
    references: approvalMail.messageId,
  })
  assert.equal(await approvalPromise, 'allowed-once', 'YES 应解析为 allowed-once')
  const approvedNotice = await waitForMail(USER_ADDR, USER_PASS, item => item.subject.includes('审批结果'))
  assert.ok(approvedNotice.text.includes('已批准'), '应回信确认批准')
  console.log('  ✓ 邮件审批（YES token → allowed-once）')

  // 10) /new 与 /stop 指令
  const createdBeforeNew = harness.created.filter(item => item.sessionId).length
  await sendMail({ from: USER_ADDR, to: BRIDGE_USER, subject: 'E2E 指令 new', text: '/new 新会话第一句' })
  const newReply = await waitForMail(USER_ADDR, USER_PASS, item => item.subject.includes('新会话'))
  assert.ok(newReply.text.includes('已开启新会话'), '/new 应回确认')
  assert.equal(harness.created.filter(item => item.sessionId).length, createdBeforeNew + 1, '/new 应新建会话')

  await sendMail({
    from: USER_ADDR,
    to: BRIDGE_USER,
    subject: replyOne.subject,
    text: '/stop',
    inReplyTo: replyOne.messageId,
    references: replyOne.messageId,
  })
  const stopReply = await waitForMail(USER_ADDR, USER_PASS, item => item.subject.includes('停止'))
  assert.ok(stopReply.text.includes('已请求停止'), '/stop 应回确认')
  assert.equal(harness.cancelled.length, 1, '/stop 应触发一次 cancel')
  console.log('  ✓ 邮件指令 /new /stop')

  await connector.stop()

  // 11) 线程持久化：新实例加载同一状态，回复仍追加到原会话
  {
    const workspaces = harness.bridge.workspaceRoot
    const connector2 = new MailConnector({ config: providerConfig(), ctx: { logger: {} }, onMail: async mail => connector2Bridge.bridge.onMail(mail) })
    const connector2Bridge = createBridge({ connector: connector2, workspaceRoot: workspaces })
    await connector2Bridge.bridge.init()
    await connector2.start()
    await sleep(300)
    const beforeCreated = connector2Bridge.created.filter(item => item.sessionId).length
    const beforeFollowups = connector2Bridge.followups.length
    const probe = await sendMail({
      from: USER_ADDR,
      to: BRIDGE_USER,
      subject: replyOne.subject,
      text: '重启后的追问',
      inReplyTo: replyOne.messageId,
      references: replyOne.messageId,
    })
    // 用新来信的 Message-ID 定位这次的新回信（避免匹配到历史邮件）
    await waitForMail(
      USER_ADDR,
      USER_PASS,
      item => String(item.inReplyTo ?? '').toLowerCase() === String(probe.messageId ?? '').toLowerCase(),
    )
    assert.equal(connector2Bridge.created.filter(item => item.sessionId).length, beforeCreated, '持久化后回复不应新建会话')
    assert.equal(connector2Bridge.followups.length, beforeFollowups + 1, '持久化后回复应追加消息')
    console.log('  ✓ 线程持久化（新实例继续同一会话）')
    await connector2.stop()
  }
}

// ---------------------------------------------------------------- 收尾
if (startedServer && !process.argv.includes('--keep-server') && serverPid) {
  try {
    process.kill(serverPid, 'SIGTERM')
  } catch {
    /* 已退出 */
  }
  for (let i = 0; i < 20; i += 1) {
    await sleep(250)
    if (!(await portOpen(SMTP_PORT))) break
  }
  if (await portOpen(SMTP_PORT)) {
    try {
      process.kill(serverPid, 'SIGKILL')
    } catch {
      /* 忽略 */
    }
    await sleep(500)
  }
  if (await portOpen(SMTP_PORT)) console.warn('警告：GreenMail 仍在运行，请手动结束该 Java 进程')
  else console.log('已停止 GreenMail')
}

console.log('\nE2E 全部通过 ✅')
console.log(`  工作目录: ${workspace}`)
await writeFile(join(workspace, 'README.txt'), 'e2e artifacts: plugin.log / _state / _attachments\n', 'utf8')
process.exit(0)
