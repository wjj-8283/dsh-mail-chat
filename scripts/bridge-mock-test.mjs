#!/usr/bin/env node
/**
 * 会话桥的本地 mock 测试（不连 DSH、不发真实邮件、不需要网络）。
 *
 * 覆盖：白名单过滤 → 新建会话 → 注入消息 → 回合正常结束回信 →
 *       回复回信追加到同一会话 → 错误回合发「摘要 + 日志附件」 →
 *       mail_attachment 工具（list/download）→ 线程映射跨实例持久化。
 *
 * 用法：node scripts/bridge-mock-test.mjs
 */
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SessionBridge } from '../lib/bridge.js'
import { createMailAdapter, DEFAULT_MAIL_TOOLS, shouldGuardMailTools } from '../lib/helpers.js'
import { setLogFile } from '../lib/log.js'

const sleepMs = ms => new Promise(resolve => setTimeout(resolve, ms))

const workspaceRoot = await mkdtemp(join(tmpdir(), 'dsh-mail-chat-test-'))
const threadStateFile = join(workspaceRoot, '_state', 'threads.json')
setLogFile(join(workspaceRoot, '_logs', 'plugin.log'))

function createHarness(stateFile, options = {}) {
  const created = []
  const ready = []
  const sessionEvents = options.sessionEvents ?? []
  const sessionState = { events: sessionEvents, status: options.sessionStatus ?? 'idle', seq: options.sessionSeq ?? 0 }
  const followups = []
  const selections = []
  const sent = []
  const session = {
    id: 'session-test',
    get seq() { return sessionState.seq },
    get status() { return sessionState.status },
    snapshotEvents(from = 0) { return sessionState.events.slice(from) },
  }
  const cancelled = []
  const agent = {
    session,
    followup: message => followups.push(message),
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
            // 保持同一个 session 对象（含 snapshotEvents/seq/status），只更新 id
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
  const mail = {
    send: async options => {
      if (options.__failTimes && options.__failTimes > 0) {
        options.__failTimes -= 1
        throw new Error('smtp down')
      }
      sent.push(options)
    },
    downloadAttachment: async ({ uid, name, destDir }) => ({ path: join(destDir, name), name, size: 10, contentType: 'text/plain', uid }),
  }
  const bridge = new SessionBridge({
    ctx,
    config: {
      workspaceRoot,
      workspaceTitle: '邮件会话',
      allowlist: ['owner@example.com'],
      model: { provider: 'opencode-go', model: 'deepseek-v4.1-flash' },
      replyTagPrefix: 'dsh',
      reply: { minReplyIntervalSeconds: 0 },
      threadStateFile: stateFile,
      maxAttachmentMB: 10,
      ...(options.config ?? {}),
    },
    mail,
    onAgentReady: agentInstance => ready.push(String(agentInstance.session.id)),
  })
  return { created, followups, selections, sent, session, agent, bridge, mail, ready, sessionState, cancelled }
}

const harness = createHarness(threadStateFile)
const { created, followups, sent, bridge } = harness
await bridge.init()

// 1. 非白名单邮件：忽略
await bridge.onMail({ uid: 1, from: 'stranger@example.com', subject: 'spam', text: 'x', messageId: '<s1@x>' })
assert.equal(created.length, 0, '非白名单不应建会话')

// 1.5 白名单开关关闭时：非白名单发件人也应被接受
{
  const openState = join(workspaceRoot, '_state', 'open-allowlist.json')
  const open = createHarness(openState, { config: { useAllowlist: false } })
  await open.bridge.init()
  assert.equal(open.bridge.isAllowed('stranger@example.com'), true, '开关关闭应接受任意发件人')
  await open.bridge.onMail({ uid: 99, from: 'stranger@example.com', subject: '外部测试', text: 'hello', messageId: '<o1@x>' })
  assert.equal(open.created.filter(item => item.sessionId).length, 1, '开关关闭时应为陌生发件人建会话')
}
assert.equal(harness.bridge.isAllowed('stranger@example.com'), false, '默认开启白名单时应拒绝陌生发件人')

// 2. 白名单新邮件：建会话 + 注入（附件只给清单）
await bridge.onMail({
  uid: 2,
  from: 'owner@example.com',
  subject: '[DSH] 帮我看下报错',
  date: '2026-11-30T00:00:00Z',
  text: '程序报错了',
  messageId: '<m1@example.com>',
  references: [],
  attachments: [{ name: 'log.txt', contentType: 'text/plain', size: 1024 }],
})
const sessionId = created[0].sessionId
assert.ok(sessionId.startsWith('session-'), '会话 id 形如 session-<uuid>')
assert.ok(followups[0].content[0].text.includes('程序报错了'), '邮件正文应进入模型输入')
assert.ok(followups[0].content[0].text.includes('log.txt'), '附件清单应进入模型输入')
assert.ok(followups[0].content[0].text.includes('mail_attachment'), '应提示可用 mail_attachment 工具')
assert.equal(followups[0].source.kind, 'mail')
assert.equal(harness.selections.length, 1, '应固定一次模型')

// 3. 正常回合：回一封信（无附件）
bridge.onSessionEvent(
  { id: sessionId },
  { type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text: '报错原因是 A，改法如下……' }] } } },
)
bridge.onSessionEvent({ id: sessionId }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
await new Promise(resolve => setTimeout(resolve, 30))
assert.equal(sent.length, 1, '回合结束应回一封信')
assert.ok(sent[0].subject.startsWith('Re: [DSH] 帮我看下报错'), '主题保留原标题')
assert.ok(sent[0].subject.includes('[dsh-'))
assert.ok(sent[0].text.includes('报错原因是 A'))
assert.equal(sent[0].inReplyTo, '<m1@example.com>')
assert.ok(sent[0].messageId, '应生成我们自己的 Message-ID')
assert.equal((sent[0].attachments ?? []).length, 0, '正常回信不带附件')

// 5. mail_attachment 工具：list 与 download
const tool = bridge.toolDefinition()
assert.equal(tool.name, 'mail_attachment')
const listResult = await tool.execute({ action: 'list' }, { agent: { session: { id: sessionId } } })
assert.equal(listResult.attachments[0].name, 'log.txt', '工具应列出附件')
const downloadResult = await tool.execute({ action: 'download', name: 'log.txt' }, { agent: { session: { id: sessionId } } })
assert.ok(downloadResult.path.endsWith('log.txt'), '工具应返回下载路径')
assert.equal(bridge.isMailSession(sessionId), true)
assert.equal(bridge.isMailSession('session-other'), false, '非邮件会话不暴露工具')

// 4. 回复我们的回信：追加到同一会话
await bridge.onMail({
  uid: 3,
  from: 'owner@example.com',
  subject: 'Re: [DSH] 帮我看下报错 [dsh-x]',
  text: '那 B 呢？',
  messageId: '<m2@example.com>',
  inReplyTo: sent[0].messageId,
  references: ['<m1@example.com>', sent[0].messageId],
})
assert.equal(created.filter(item => item.sessionId).length, 1, '回复不应新建会话')
assert.ok(followups[1].content[0].text.includes('那 B 呢？'), '回复正文应追加进会话')

// 6. 错误回合：正文摘要 + 日志附件
bridge.onSessionEvent({ id: sessionId }, { type: 'tool/call', data: { turn: 2, step: 1, callId: 'c1', name: 'bash', arguments: '{"command":"ls"}' } })
bridge.onSessionEvent(
  { id: sessionId },
  { type: 'tool/result', data: { turn: 2, step: 1, message: { isError: true, content: [{ type: 'text', text: 'command failed' }] }, error: { code: 'E_BASH', reason: 'boom' } } },
)
bridge.onSessionEvent(
  { id: sessionId },
  { type: 'turn/end', data: { turn: 2, reason: { kind: 'error', error: { code: 'LLM_UNKNOWN', message: 'boom', stack: 'Error: boom\n  at x' } } } },
)
await new Promise(resolve => setTimeout(resolve, 100))
assert.equal(sent.length, 2, '错误回合也要回信')
assert.ok(sent[1].text.includes('执行失败'), '错误回信应说明失败')
assert.equal(sent[1].attachments?.length, 1, '错误回信应带日志附件')
const logContent = await readFile(join(workspaceRoot, '_logs', sent[1].attachments[0].filename), 'utf8')
assert.ok(logContent.includes('LLM_UNKNOWN'), '日志里应有错误码')
assert.ok(logContent.includes('bash'), '日志里应有最近工具调用')

// 7. 持久化：换一个新实例加载同一 state 文件，回复仍能路由回原会话
await bridge.saveNow()
const second = createHarness(threadStateFile)
await second.bridge.init()
assert.equal(second.bridge.findThreadSession({ inReplyTo: sent[0].messageId }), sessionId, '重启后线程映射应保留')
await second.bridge.onMail({
  uid: 9,
  from: 'owner@example.com',
  subject: 'Re: [DSH] 帮我看下报错 [dsh-x]',
  text: '重启之后还能继续吗',
  messageId: '<m3@example.com>',
  inReplyTo: sent[0].messageId,
  references: [sent[0].messageId],
})
assert.equal(second.created.filter(item => item.sessionId).length, 0, '持久化后回复不应新建会话')
assert.ok(second.followups[0].content[0].text.includes('重启之后还能继续吗'))

// 8. onAgentReady 回调（工具白名单挂载点）应被触发
assert.ok(harness.ready.length >= 1, '新建/续聊会话应触发 onAgentReady')

// 9. 发送失败会退避重试，成功后只发一封
{
  const retryHarness = createHarness(join(workspaceRoot, '_state', 'retry.json'), { config: { sendRetryDelaysMs: [5, 5] } })
  await retryHarness.bridge.init()
  const originalSend = retryHarness.mail.send
  let failures = 2
  retryHarness.mail.send = async options => {
    if (failures-- > 0) throw new Error('smtp down')
    return originalSend(options)
  }
  await retryHarness.bridge.onMail({ uid: 1, from: 'owner@example.com', subject: 'retry', text: 'x', messageId: '<r1@x>' })
  const sessionId = retryHarness.created[0].sessionId
  retryHarness.bridge.onSessionEvent({ id: sessionId }, { type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text: 'retry ok' }] } } })
  retryHarness.bridge.onSessionEvent({ id: sessionId }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  await new Promise(resolve => setTimeout(resolve, 300))
  assert.equal(retryHarness.sent.length, 1, '两次失败后应重试成功且只发一封')
  assert.equal(retryHarness.sent[0].text.includes('retry ok'), true)
}

// 10. 崩溃恢复：持久化的 pending 在新实例加载后补发回信
{
  const crashState = join(workspaceRoot, '_state', 'crash.json')
  const before = createHarness(crashState)
  await before.bridge.init()
  await before.bridge.onMail({ uid: 5, from: 'owner@example.com', subject: 'crash', text: '崩溃测试', messageId: '<c1@x>' })
  await before.bridge.saveNow()
  const crashSessionId = before.created[0].sessionId

  const after = createHarness(crashState, {
    sessionEvents: [
      { type: 'turn/start', data: { turn: 1 } },
      { type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text: '恢复后的回答' }] } } },
      { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
    ],
    sessionSeq: 10,
  })
  await after.bridge.init()
  assert.equal(after.bridge.pending.size, 1, '新实例应加载到待回信记录')
  await after.bridge.recoverPending()
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(after.sent.length, 1, '崩溃恢复应补发一封回信')
  assert.ok(after.sent[0].text.includes('恢复后的回答'), '补发内容应来自会话日志')
  assert.equal(after.bridge.pending.size, 0, '补发后应清理 pending')
  assert.ok(crashSessionId)
}

// 11. 应用退出（turn/end aborted/disposed）：保留 pending 并在下次启动补发
{
  const state = join(workspaceRoot, '_state', 'quit.json')
  const before = createHarness(state)
  await before.bridge.init()
  await before.bridge.onMail({ uid: 7, from: 'owner@example.com', subject: '退出测试', text: '退出时还在跑', messageId: '<q1@x>' })
  const sid = before.created[0].sessionId
  before.bridge.onSessionEvent({ id: sid }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'disposed' } } } })
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(before.sent.length, 0, '退出中止时不应该尝试发信')
  assert.equal(before.bridge.pending.size, 1, '退出中止时应保留待回信记录')

  const after = createHarness(state, {
    sessionEvents: [
      { type: 'turn/start', data: { turn: 1 } },
      { type: 'turn/end', data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'disposed' } } } },
    ],
    sessionSeq: 5,
  })
  await after.bridge.init()
  assert.equal(after.bridge.pending.size, 1, '重启后应加载到退出时的待回信记录')
  await after.bridge.recoverPending()
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(after.sent.length, 1, '重启后应补发一封说明')
  assert.ok(after.sent[0].text.includes('DSH 关闭被中断'), '应说明是关闭导致的中断')
  assert.equal(after.bridge.pending.size, 0, '补发后应清理 pending')
}

// 10.4 我们自己注册的两个邮件工具必须在默认白名单里（漏一个 guard 就会拦掉）
assert.ok(DEFAULT_MAIL_TOOLS.includes('mail_attachment'), '默认白名单应包含 mail_attachment')
assert.ok(DEFAULT_MAIL_TOOLS.includes('mail_attach'), '默认白名单应包含 mail_attach')

// 10.5 工具白名单开关
assert.equal(shouldGuardMailTools({}), true, '默认应开启工具白名单')
assert.equal(shouldGuardMailTools({ mailTools: { allow: ['bash'] } }), true, '只配 allow 时仍默认开启')
assert.equal(shouldGuardMailTools({ mailTools: { enabled: false } }), false, 'enabled=false 应关闭白名单')
assert.equal(shouldGuardMailTools({ mailTools: { enabled: true } }), true)

// 11. 适配器必须同时转发 send 与 downloadAttachment（M1 工具依赖后者）
const calls = []
const adapter = createMailAdapter(() => ({
  send: options => { calls.push(['send', options]); return Promise.resolve('sent') },
  downloadAttachment: options => { calls.push(['downloadAttachment', options]); return Promise.resolve('downloaded') },
}))
await adapter.send({ to: 'x' })
await adapter.downloadAttachment({ uid: 1 })
assert.deepEqual(calls.map(item => item[0]), ['send', 'downloadAttachment'], '适配器应转发两个方法')
let missing
try {
  createMailAdapter(() => undefined).send({})
} catch (error) {
  missing = error
}
assert.ok(missing instanceof Error, '客户端未就绪时应抛错')

// 12. 来回通信时主题里的 [dsh-xxxx] 标记不应累加
{
  const tagHarness = createHarness(join(workspaceRoot, '_state', 'tags.json'))
  await tagHarness.bridge.init()
  await tagHarness.bridge.onMail({ uid: 1, from: 'owner@example.com', subject: '主题测试', text: '第一封', messageId: '<t1@x>' })
  const sid = tagHarness.created[0].sessionId
  tagHarness.bridge.onSessionEvent({ id: sid }, { type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text: '回答一' }] } } })
  tagHarness.bridge.onSessionEvent({ id: sid }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  await new Promise(resolve => setTimeout(resolve, 30))
  const first = tagHarness.sent[0]
  assert.equal((first.subject.match(/\[dsh-/g) ?? []).length, 1, '第一封回信应只有一个标记')

  await tagHarness.bridge.onMail({
    uid: 2,
    from: 'owner@example.com',
    subject: first.subject,
    text: '继续问',
    messageId: '<t2@x>',
    inReplyTo: first.messageId,
    references: [first.messageId],
  })
  tagHarness.bridge.onSessionEvent({ id: sid }, { type: 'assistant/message', data: { turn: 2, message: { content: [{ type: 'text', text: '回答二' }] } } })
  tagHarness.bridge.onSessionEvent({ id: sid }, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })
  await new Promise(resolve => setTimeout(resolve, 30))
  const second = tagHarness.sent[1]
  assert.equal((second.subject.match(/\[dsh-/g) ?? []).length, 1, '第二封回信不应累加标记')
  assert.ok(second.subject.startsWith('Re: 主题测试'), '主题正文应保留')
}

// 13. 出站附件：排队 → 回信带附件 → 清空；越界/可执行文件被拒
{
  const { writeFile: writeFixture } = await import('node:fs/promises')
  const outHarness = createHarness(join(workspaceRoot, '_state', 'outbound.json'), {
    config: { outbound: { enabled: true, maxFiles: 3 }, maxReplyChars: 20 },
  })
  await outHarness.bridge.init()
  await writeFixture(join(workspaceRoot, 'report.txt'), 'hello attachment', 'utf8')
  await writeFixture(join(workspaceRoot, 'evil.sh'), 'rm -rf /', 'utf8')
  await outHarness.bridge.onMail({ uid: 11, from: 'owner@example.com', subject: '出站附件测试', text: '把报告发我', messageId: '<a1@x>' })
  const sid = outHarness.created[0].sessionId
  const attachTool = outHarness.bridge.attachToolDefinition()
  assert.equal(attachTool.name, 'mail_attach')

  const queued = await attachTool.execute({ action: 'add', path: 'report.txt' }, { agent: { session: { id: sid } } })
  assert.equal(queued.attached.length, 1)
  assert.equal(queued.attached[0].name, 'report.txt')

  const outside = await attachTool.execute({ action: 'add', path: '/etc/hosts' }, { agent: { session: { id: sid } } })
  assert.ok(outside.error, '工作区外文件应被拒绝')
  const executable = await attachTool.execute({ action: 'add', path: 'evil.sh' }, { agent: { session: { id: sid } } })
  assert.ok(executable.error, '可执行文件应被拒绝')
  const badSession = await attachTool.execute({ action: 'list' }, { agent: { session: { id: 'session-other' } } })
  assert.ok(badSession.error, '非邮件会话不可用')

  // 长回答：截断正文 + 全量 .md 附件
  const longAnswer = '这是一段很长的回答。'.repeat(10)
  outHarness.bridge.onSessionEvent({ id: sid }, { type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text: longAnswer }] } } })
  outHarness.bridge.onSessionEvent({ id: sid }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  await new Promise(resolve => setTimeout(resolve, 50))

  const reply = outHarness.sent.at(-1)
  const files = (reply.attachments ?? []).map(item => item.filename)
  assert.ok(files.includes('report.txt'), '回信应带排队的报告文件')
  assert.ok(files.some(name => /^answer-.*\.md$/.test(name)), '长回答应转成 .md 附件')
  assert.ok(reply.text.includes('完整内容见附件'), '截断正文里应指向附件')
  assert.equal(outHarness.bridge.listOutbox(sid).length, 0, '发送成功后队列应清空')
}

// 14. 邮件审批：YES/NO、token 校验、超时、非邮件会话委托
{
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
  const approvalHarness = createHarness(join(workspaceRoot, '_state', 'approval.json'), {
    config: { approvalMail: { enabled: true, timeoutMs: 400 } },
  })
  await approvalHarness.bridge.init()
  await approvalHarness.bridge.onMail({ uid: 21, from: 'owner@example.com', subject: '审批测试', text: '触发', messageId: '<ap0@x>' })
  const sid = approvalHarness.created[0].sessionId

  // 非邮件会话 → 交还 next()
  let delegated = false
  const delegatedResult = await approvalHarness.bridge.handleApprovalRequest(
    { agent: { session: { id: 'session-other' } }, toolName: 'bash' },
    async () => {
      delegated = true
      return 'unavailable'
    },
  )
  assert.equal(delegatedResult, 'unavailable')
  assert.equal(delegated, true, '非邮件会话应委托给下一个应答者')

  // YES：批准
  const pendingYes = approvalHarness.bridge.handleApprovalRequest(
    { agent: { session: { id: sid } }, toolName: 'bash', reason: 'rm -rf /tmp/x', signal: new AbortController().signal },
    async () => 'unavailable',
  )
  await sleep(50)
  const notice = approvalHarness.sent.at(-1)
  assert.ok(notice.subject.includes('需要批准：bash'), '应发出审批请求邮件')
  assert.ok(notice.text.includes('YES '), '邮件里应包含 YES <token> 指令')
  const tokenYes = /YES ([0-9a-f]{8})/.exec(notice.text)?.[1]
  assert.ok(tokenYes, '能从邮件里解析出 token')
  await approvalHarness.bridge.onMail({
    uid: 22,
    from: 'owner@example.com',
    subject: notice.subject,
    text: `YES ${tokenYes}`,
    messageId: '<ap1@x>',
    inReplyTo: notice.messageId,
    references: [notice.messageId],
  })
  assert.equal(await pendingYes, 'allowed-once', 'YES 应解析为 allowed-once')
  assert.ok(approvalHarness.sent.at(-1).text.includes('已批准'), '应回信确认批准')

  // NO：拒绝
  const pendingNo = approvalHarness.bridge.handleApprovalRequest(
    { agent: { session: { id: sid } }, toolName: 'write', reason: 'overwrite file' },
    async () => 'unavailable',
  )
  await sleep(50)
  const noticeNo = approvalHarness.sent.at(-1)
  const tokenNo = /NO\s+([0-9a-f]{8})/.exec(noticeNo.text)?.[1]
  await approvalHarness.bridge.onMail({
    uid: 23,
    from: 'owner@example.com',
    subject: noticeNo.subject,
    text: `NO ${tokenNo}`,
    messageId: '<ap2@x>',
    inReplyTo: noticeNo.messageId,
    references: [noticeNo.messageId],
  })
  assert.equal(await pendingNo, 'rejected', 'NO 应解析为 rejected')

  // 无效 token：消费邮件但不注入会话
  const beforeCreated = approvalHarness.created.filter(item => item.sessionId).length
  await approvalHarness.bridge.onMail({
    uid: 24,
    from: 'owner@example.com',
    subject: '随便',
    text: 'YES deadbeef',
    messageId: '<ap3@x>',
  })
  assert.equal(approvalHarness.created.filter(item => item.sessionId).length, beforeCreated, '无效 token 不应新建会话')
  assert.ok(approvalHarness.sent.at(-1).text.includes('不存在或已过期'))

  // 超时：按拒绝处理
  const pendingTimeout = approvalHarness.bridge.handleApprovalRequest(
    { agent: { session: { id: sid } }, toolName: 'read_image', reason: 'slow' },
    async () => 'unavailable',
  )
  const timeoutOutcome = await pendingTimeout
  assert.equal(timeoutOutcome, 'rejected', '超时应按拒绝处理')
  assert.ok(approvalHarness.sent.at(-1).text.includes('超时'), '应回信说明超时')

  // 开关关闭 → 直接委托
  const disabledHarness = createHarness(join(workspaceRoot, '_state', 'approval-off.json'), {
    config: { approvalMail: { enabled: false } },
  })
  await disabledHarness.bridge.init()
  let delegatedOff = false
  const off = await disabledHarness.bridge.handleApprovalRequest(
    { agent: { session: { id: 'session-x' } } },
    async () => {
      delegatedOff = true
      return 'unavailable'
    },
  )
  assert.equal(off, 'unavailable')
  assert.equal(delegatedOff, true, '开关关闭时应委托给 GUI 应答者')
}

// 15. 新设置项：黑名单 / 主题前缀 / 引用原文 / footer 关闭 / 错误邮件开关 / 最近记录 / 线程管理 / 统计
{
  const settingsHarness = createHarness(join(workspaceRoot, '_state', 'settings.json'), {
    config: {
      allowlist: ['*'],
      blocklist: ['blocked@example.com'],
      subjectPrefixes: ['[DSH]'],
      reply: { minReplyIntervalSeconds: 0, footerMode: 'none', quoteOriginal: true, emptyAnswerText: '（空回答）' },
      errorMail: { enabled: false },
    },
  })
  await settingsHarness.bridge.init()

  // 黑名单
  await settingsHarness.bridge.onMail({ uid: 31, from: 'blocked@example.com', subject: '[DSH] 黑名单', text: 'x', messageId: '<s1@x>' })
  assert.equal(settingsHarness.created.filter(item => item.sessionId).length, 0, '黑名单不应建会话')
  assert.equal(settingsHarness.bridge.listRecent()[0].outcome, 'blocklisted')

  // 主题前缀不匹配
  await settingsHarness.bridge.onMail({ uid: 32, from: 'owner@example.com', subject: '普通主题', text: 'x', messageId: '<s2@x>' })
  assert.equal(settingsHarness.created.filter(item => item.sessionId).length, 0, '前缀不匹配不应建会话')
  assert.equal(settingsHarness.bridge.listRecent()[0].outcome, 'prefix-skipped')

  // 前缀匹配 → 建会话；引用原文 + footer 关闭
  await settingsHarness.bridge.onMail({ uid: 33, from: 'owner@example.com', subject: '[DSH] 正式问题', text: '原始问题内容', messageId: '<s3@x>' })
  const sid = settingsHarness.created[0].sessionId
  settingsHarness.bridge.onSessionEvent({ id: sid }, { type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text: '回答内容' }] } } })
  settingsHarness.bridge.onSessionEvent({ id: sid }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  await sleepMs(50)
  const reply = settingsHarness.sent.at(-1)
  assert.ok(reply.text.includes('回答内容'))
  assert.ok(reply.text.includes('> 原始问题内容'), '应引用原邮件')
  assert.ok(!reply.text.includes('——\n会话'), 'footerMode=none 时不应有会话页脚')

  // 错误邮件关闭：失败只记统计，不发信（先有一封来信，才有 pending 可结束）
  await settingsHarness.bridge.onMail({ uid: 34, from: 'owner@example.com', subject: '[DSH] 第二问', text: '第二问', messageId: '<s4@x>', inReplyTo: reply.messageId, references: [reply.messageId] })
  const sentBefore = settingsHarness.sent.length
  settingsHarness.bridge.onSessionEvent({ id: sid }, { type: 'turn/end', data: { turn: 2, reason: { kind: 'error', error: { code: 'X', message: 'boom' } } } })
  await sleepMs(30)
  assert.equal(settingsHarness.sent.length, sentBefore, 'errorMail 关闭时不应发送错误邮件')
  assert.ok(settingsHarness.bridge.status().stats.failures >= 1, '应记录失败统计')

  // 最近记录 / 重放
  const recent = settingsHarness.bridge.listRecent()
  assert.ok(recent.length >= 3)
  const createdEntry = recent.find(item => item.outcome === 'created')
  const replayed = await settingsHarness.bridge.replayRecent(createdEntry.id)
  assert.equal(replayed.some(item => item.outcome === 'replayed'), true, '重放应产生 replayed 记录')

  // 出站附件队列持久化：新实例加载后仍在队列里
  await settingsHarness.bridge.queueAttachment(sid, 'report.txt')
  await settingsHarness.bridge.saveNow()
  {
    const reloaded = createHarness(join(workspaceRoot, '_state', 'settings.json'))
    await reloaded.bridge.init()
    assert.ok(reloaded.bridge.listOutbox(sid).some(item => item.name === 'report.txt'), '出站附件队列应跨实例持久化')
  }

  // 线程管理：列表 / 解绑
  const threads = settingsHarness.bridge.listThreads()
  assert.equal(threads.length, 1)
  assert.equal(threads[0].sessionId, sid)
  const afterUnbind = settingsHarness.bridge.unbindThread(sid)
  assert.equal(afterUnbind.length, 0, '解绑后线程列表应为空')
  assert.equal(settingsHarness.bridge.isMailSession(sid), false)

  // 统计
  const stats = settingsHarness.bridge.status().stats
  assert.ok(stats.mails >= 1 && stats.replies >= 1, '应记录来信与回信统计')
}

// 16. 邮件指令：/help /status /new /model /stop
{
  const cmds = createHarness(join(workspaceRoot, '_state', 'commands.json'), {
    config: { allowlist: ['*'], reply: { minReplyIntervalSeconds: 0 } },
  })
  await cmds.bridge.init()
  const before = cmds.created.filter(item => item.sessionId).length

  // /help：不建会话，直接回帮助
  await cmds.bridge.onMail({ uid: 41, from: 'owner@example.com', subject: 'help', text: '/help', messageId: '<c1@x>' })
  assert.equal(cmds.created.filter(item => item.sessionId).length, before, '/help 不应建会话')
  assert.ok(cmds.sent.at(-1).text.includes('/status'), '帮助里应列出 /status')

  // /status：包含今日统计
  await cmds.bridge.onMail({ uid: 42, from: 'owner@example.com', subject: 'status', text: '/status', messageId: '<c2@x>' })
  assert.ok(cmds.sent.at(-1).text.includes('今日：'), '/status 应返回统计')

  // /new：强制开新会话并回 tag
  await cmds.bridge.onMail({ uid: 43, from: 'owner@example.com', subject: 'new', text: '/new 新会话第一句', messageId: '<c3@x>' })
  const created = cmds.created.filter(item => item.sessionId)
  assert.equal(created.length, 1, '/new 应创建会话')
  const sid = created[0].sessionId
  const confirm = cmds.sent.at(-1)
  assert.ok(confirm.text.includes('已开启新会话'), '/new 应回确认')

  // /model：在线程内切换模型，后续投递使用新模型
  await cmds.bridge.onMail({
    uid: 44,
    from: 'owner@example.com',
    subject: confirm.subject,
    text: '/model opencode-go/custom-model',
    messageId: '<c4@x>',
    inReplyTo: confirm.messageId,
    references: [confirm.messageId],
  })
  assert.ok(cmds.sent.at(-1).text.includes('custom-model'), '/model 应回切换确认')
  assert.equal(cmds.bridge.threads.get(sid)?.model?.model, 'custom-model')
  const confirmModel = cmds.sent.at(-1)
  await cmds.bridge.onMail({
    uid: 45,
    from: 'owner@example.com',
    subject: confirmModel.subject,
    text: '用新模型回答一下',
    messageId: '<c5@x>',
    inReplyTo: confirmModel.messageId,
    references: [confirmModel.messageId],
  })
  assert.ok(cmds.selections.some(item => item?.model === 'custom-model' && item?.provider === 'opencode-go'), '后续投递应使用线程模型')
  // 线程级模型也应体现在回信页脚（回归：/model 后页脚曾显示全局默认模型）
  cmds.bridge.onSessionEvent({ id: sid }, {
    type: 'assistant/message',
    data: { turn: 1, message: { content: [{ type: 'text', text: '用新模型的回答' }] } },
  })
  cmds.bridge.onSessionEvent({ id: sid }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  await sleepMs(50)
  assert.ok(
    [...cmds.sent].some(item => String(item.text ?? '').includes('模型 opencode-go/custom-model')),
    '回信页脚应显示线程级模型',
  )

  // /stop：取消当前回合
  await cmds.bridge.onMail({
    uid: 46,
    from: 'owner@example.com',
    subject: confirm.subject,
    text: '/stop',
    messageId: '<c6@x>',
    inReplyTo: confirm.messageId,
    references: [confirm.messageId],
  })
  assert.equal(cmds.cancelled.length, 1, '/stop 应取消一次')
  assert.equal(cmds.cancelled[0].kind, 'user')

  // 未知指令 → 帮助
  await cmds.bridge.onMail({ uid: 47, from: 'owner@example.com', subject: 'x', text: '/whatever', messageId: '<c7@x>' })
  assert.ok(cmds.sent.at(-1).text.includes('未知指令'), '未知指令应回帮助')
}

// 16. Markdown → HTML 回信：默认渲染、可关闭；指令回信同样渲染
{
  const mdHarness = createHarness(join(workspaceRoot, '_state', 'markdown.json'))
  await mdHarness.bridge.init()
  await mdHarness.bridge.onMail({ uid: 51, from: 'owner@example.com', subject: '渲染测试', text: '给我一段 Markdown', messageId: '<md1@x>' })
  const sid = mdHarness.created[0].sessionId
  const mdAnswer = ['## 结论', '', '- **要点一**', '- 要点二', '', '```js', 'const x = 1', '```'].join('\n')
  mdHarness.bridge.onSessionEvent({ id: sid }, { type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text: mdAnswer }] } } })
  mdHarness.bridge.onSessionEvent({ id: sid }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  await new Promise(resolve => setTimeout(resolve, 30))
  const reply = mdHarness.sent.at(-1)
  assert.ok(reply.text.includes('## 结论'), '纯文本部分应保留原始 Markdown')
  assert.ok(typeof reply.html === 'string' && reply.html.startsWith('<!doctype html>'), '回信应带 HTML 备选部分')
  assert.ok(reply.html.includes('<h2'), 'HTML 应渲染标题')
  assert.ok(reply.html.includes('<strong'), 'HTML 应渲染加粗')
  assert.ok(reply.html.includes('<pre'), 'HTML 应渲染代码块')
  assert.ok(reply.html.includes('直接回复本邮件'), 'HTML 应包含页脚')

  // 指令回信也带 HTML
  await mdHarness.bridge.onMail({ uid: 52, from: 'owner@example.com', subject: 'help', text: '/help', messageId: '<md2@x>' })
  const help = mdHarness.sent.at(-1)
  assert.ok(typeof help.html === 'string' && help.html.includes('/status'), '指令回信应带 HTML')

  // 开关关闭：只发纯文本
  const plainHarness = createHarness(join(workspaceRoot, '_state', 'markdown-off.json'), {
    config: { reply: { minReplyIntervalSeconds: 0, renderMarkdown: false } },
  })
  await plainHarness.bridge.init()
  await plainHarness.bridge.onMail({ uid: 53, from: 'owner@example.com', subject: '关闭渲染', text: 'x', messageId: '<md3@x>' })
  const sid2 = plainHarness.created[0].sessionId
  plainHarness.bridge.onSessionEvent({ id: sid2 }, { type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text: '## 标题' }] } } })
  plainHarness.bridge.onSessionEvent({ id: sid2 }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(plainHarness.sent.at(-1).html, undefined, '关闭 Markdown 渲染时不应带 HTML')
  assert.ok(plainHarness.sent.at(-1).text.includes('## 标题'), '关闭后仍应发送纯文本')
}

console.log('bridge mock test OK')
console.log('  会话:', sessionId)
console.log('  注入消息:', followups.length)
console.log('  回信:', sent.length, '（其中错误信带附件）')
console.log('  线程映射持久化: OK')
