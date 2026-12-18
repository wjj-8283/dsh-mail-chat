#!/usr/bin/env node
/**
 * 设置页 Host API 的 mock 测试（不需要启动 DSH / 浏览器）。
 *
 * 覆盖：状态/最近/线程读取、同源头校验、配置保存与字段白名单/夹取、
 *       立即检查、重置游标、连接测试、重放、线程解绑/归档。
 *
 * 用法：node scripts/web-routes-mock-test.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Readable } from 'node:stream'
import { mountSettingsRoutes, sanitizeSettings } from '../lib/web.js'

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
assert.equal(manifest.engines?.dsh, '>=0.3.0-rc.3')

const config = {
  useAllowlist: true,
  allowlist: ['owner@example.com'],
  blocklist: ['spam@example.com'],
  subjectPrefixes: ['[DSH]'],
  mailTools: { enabled: true, allow: ['bash', 'read'] },
  approvalMail: { enabled: true, timeoutSeconds: 300 },
  outbound: { enabled: true, maxFiles: 5 },
  pollSeconds: 15,
  startupBacklog: 0,
  useIdle: true,
  mailbox: 'INBOX',
  maxBodyChars: 80000,
  maxReplyChars: 80000,
  maxAttachmentMB: 10,
  reply: { footerMode: 'session', footerText: '', quoteOriginal: false, minReplyIntervalSeconds: 10 },
  model: { provider: 'opencode-go', model: 'deepseek-v4.1-flash', reasoningEffort: '', fallbackToDefault: true },
  agent: { systemPromptExtra: '' },
  errorMail: { enabled: true },
  log: { level: 'info', maxBytes: 2 * 1024 * 1024 },
  workspaceRoot: '~/dsh-mail-workspace',
  workspaceTitle: '邮件会话',
  mailcliConfig: '~/.mailcli.json',
  debugLog: '~/dsh-mail-workspace/_logs/plugin.log',
}

let registered
const saved = []
const calls = []
const credCalls = []
let storedSecret = undefined
const ctx = {
  webServer: {
    register(route) {
      registered = route
      return () => {}
    },
  },
  get(name) {
    if (name === 'credentials') {
      return {
        describe: async ref => ({ configured: Boolean(storedSecret) || ref === 'DSH_MAIL_CHAT_IMAP_PASSWORD', writable: true }),
        set: async (ref, value) => {
          credCalls.push(`set:${ref}`)
          storedSecret = value
        },
        unset: async ref => {
          credCalls.push(`unset:${ref}`)
          storedSecret = undefined
        },
      }
    }
    if (name === 'workspaceRegistry') {
      return { list: () => [{ id: 'ws-1', title: '项目一', path: '/tmp/project-1' }] }
    }
    if (name === 'configEditor') {
      return {
        async edit(entry, change) {
          saved.push(change(structuredClone(config), {}))
        },
      }
    }
    return undefined
  },
  fiber: { entry: {} },
  logger: {},
}

const recent = [{ id: 'm1', uid: 1, from: 'owner@example.com', subject: '最近一封', outcome: 'created' }]
const threads = [{ sessionId: 'session-1', tag: 'abcd1234', subject: '线程一', participant: 'owner@example.com' }]

const connector = {
  status: () => ({ user: 'owner@example.com', imapHost: 'imap.qq.com', imapConnected: true, lastUid: 42, mailbox: 'INBOX' }),
  testConnection: async () => ({ messages: 3, maxUid: 44 }),
  forceCheck: async () => {
    calls.push('forceCheck')
    return { lastUid: 45 }
  },
  resetCursor: async () => {
    calls.push('resetCursor')
  },
}

const bridge = {
  status: () => ({ threads: 2, pending: 1, workspaceRoot: '~/dsh-mail-workspace', stats: { mails: 3, replies: 2 } }),
  listRecent: () => recent,
  listThreads: () => threads,
  replayRecent: async id => {
    calls.push(`replay:${id}`)
    return recent
  },
  unbindThread: id => {
    calls.push(`unbind:${id}`)
    return []
  },
  archiveThread: async id => {
    calls.push(`archive:${id}`)
    return []
  },
}

const dispose = mountSettingsRoutes(ctx, { config, mailClient: connector, bridge })
assert.equal(typeof dispose, 'function')
assert.equal(registered.kind, 'prefix')
assert.equal(registered.path, '/mail-chat')
assert.equal(registered.auth, 'required')

function makeReq(method, url, body, headers = {}) {
  const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))]
  return Object.assign(Readable.from(chunks), {
    method,
    url,
    headers: { 'x-dsh-mail-chat': '1', ...headers },
    socket: { remoteAddress: '127.0.0.1' },
  })
}

function makeRes() {
  const res = { status: 0, body: '' }
  res.writeHead = status => {
    res.status = status
  }
  res.end = body => {
    res.body = String(body ?? '')
  }
  return res
}

async function call(method, url, body, headers) {
  const res = makeRes()
  await registered.handler(makeReq(method, url, body, headers), res)
  return { status: res.status, json: res.body ? JSON.parse(res.body) : {} }
}

// 1. 状态
const state = await call('GET', '/mail-chat/state')
assert.equal(state.status, 200)
assert.deepEqual(state.json.settings.allowlist, ['owner@example.com'])
assert.deepEqual(state.json.settings.blocklist, ['spam@example.com'])
assert.equal(state.json.settings.useIdle, true)
assert.equal(state.json.settings.reply.footerMode, 'session')
assert.equal(state.json.settings.reply.renderMarkdown, true, 'Markdown 渲染默认开启')
assert.equal(state.json.settings.model.fallbackToDefault, true)
assert.equal(state.json.settings.errorMail.enabled, true)
assert.equal(state.json.runtime.threads, 2)
assert.equal(state.json.runtime.lastUid, 42)
assert.equal(state.json.runtime.stats.mails, 3)
assert.equal(state.json.capabilities.forceCheck, true)
assert.ok(!JSON.stringify(state.json).includes('password'))

// 2. 越权
assert.equal((await call('GET', '/mail-chat/state', undefined, { 'x-dsh-mail-chat': '0' })).status, 403)

// 2.9 Provider 账号设置
const provider = await call('GET', '/mail-chat/provider')
assert.equal(provider.status, 200)
assert.equal(provider.json.mode, 'mailcli')
assert.deepEqual(provider.json.providerIds, ['imap-smtp'])
assert.equal(provider.json.passwordConfigured, true)

const customSave = await call('POST', '/mail-chat/provider', {
  mode: 'custom',
  user: 'me@example.com',
  from: 'me@example.com',
  imap: { host: 'imap.example.com', port: 993, secure: true, mailbox: 'INBOX/DSH' },
  smtp: { host: 'smtp.example.com', port: 465, secure: true },
  password: 'app-password-123',
})
assert.equal(customSave.status, 200)
assert.equal(customSave.json.passwordSaved, true)
const providerConfig = saved.at(-1).provider
assert.equal(providerConfig.config.authMode, 'credentials')
assert.equal(providerConfig.config.user, 'me@example.com')
assert.deepEqual(providerConfig.config.imap, { host: 'imap.example.com', port: 993, secure: true, mailbox: 'INBOX/DSH' })
assert.equal(storedSecret, 'app-password-123', '授权码应写入 credentials')
assert.ok(credCalls.includes('set:DSH_MAIL_CHAT_IMAP_PASSWORD'))

const missingHost = await call('POST', '/mail-chat/provider', { mode: 'custom', user: 'me@example.com' })
assert.equal(missingHost.status, 400, '缺主机应 400')

const backToMailcli = await call('POST', '/mail-chat/provider', { mode: 'mailcli' })
assert.equal(backToMailcli.status, 200)
assert.equal(saved.at(-1).provider.config.authMode, 'mailcli')

assert.equal((await call('POST', '/mail-chat/provider/clear-password', {})).status, 200)
assert.ok(credCalls.includes('unset:DSH_MAIL_CHAT_IMAP_PASSWORD'))

// 3. 工作区列表
const workspaceState = await call('GET', '/mail-chat/workspaces')
assert.equal(workspaceState.status, 200)
assert.equal(workspaceState.json.workspaces[0].path, '/tmp/project-1')
assert.equal(workspaceState.json.current, '~/dsh-mail-workspace')

// 3.1 工作区保存与非法路径校验
assert.equal((await call('POST', '/mail-chat/config', { workspaceRoot: '/tmp/new-root', workspaceTitle: '新项目' })).status, 200)
assert.equal(saved.at(-1).workspaceRoot, '/tmp/new-root')
assert.equal(saved.at(-1).workspaceTitle, '新项目')
const badWorkspace = await call('POST', '/mail-chat/config', { workspaceRoot: 'relative/path' })
assert.equal(badWorkspace.status, 400, '相对路径应被拒绝')
assert.ok(String(badWorkspace.json.error).includes('绝对路径'))

// 4. 最近邮件 / 线程
assert.equal((await call('GET', '/mail-chat/recent')).json.recent[0].id, 'm1')
assert.equal((await call('GET', '/mail-chat/threads')).json.threads[0].sessionId, 'session-1')

// 5. 保存配置：嵌套字段合并 + 未知字段丢弃 + 越界夹取
const save = await call('POST', '/mail-chat/config', {
  useAllowlist: false,
  blocklist: [' a@b.com ', ''],
  subjectPrefixes: ['[DSH]', '[MAIL]'],
  mailbox: 'INBOX/DSH',
  pollSeconds: 9,
  maxBodyChars: 999999,
  reply: { footerMode: 'custom', footerText: '— dsh', quoteOriginal: true, renderMarkdown: false, minReplyIntervalSeconds: 0 },
  model: { reasoningEffort: 'high', fallbackToDefault: false },
  agent: { systemPromptExtra: '回答尽量简洁' },
  errorMail: { enabled: false },
  log: { level: 'debug', maxBytes: 4096 },
  approvalMail: { timeoutSeconds: 9999 },
  outbound: { maxFiles: 99 },
  evil: 'ignored',
})
assert.equal(save.status, 200)
assert.ok(!save.json.saved.includes('evil'))
const next = saved.at(-1)
assert.equal(next.useAllowlist, false)
assert.deepEqual(next.blocklist, ['a@b.com'])
assert.deepEqual(next.subjectPrefixes, ['[DSH]', '[MAIL]'])
assert.equal(next.mailbox, 'INBOX/DSH')
assert.equal(next.pollSeconds, 9)
assert.equal(next.maxBodyChars, 500_000, 'maxBodyChars 应被夹到上限')
assert.equal(next.reply.footerMode, 'custom')
assert.equal(next.reply.quoteOriginal, true)
assert.equal(next.reply.renderMarkdown, false, '应能关闭 Markdown 渲染')
assert.equal(next.reply.minReplyIntervalSeconds, 0)
assert.equal(next.model.reasoningEffort, 'high')
assert.equal(next.model.fallbackToDefault, false)
assert.equal(next.model.provider, 'opencode-go', '未提交的 model 字段应保留')
assert.equal(next.agent.systemPromptExtra, '回答尽量简洁')
assert.equal(next.errorMail.enabled, false)
assert.equal(next.log.level, 'debug')
assert.equal(next.log.maxBytes, 10_240, 'log.maxBytes 应被夹到下限')
assert.equal(next.approvalMail.timeoutSeconds, 3600, '审批超时应被夹到上限')
assert.equal(next.outbound.maxFiles, 20, '附件数应被夹到上限')

// 6. sanitizeSettings 单独校验
assert.deepEqual(sanitizeSettings({ random: 1 }), {})
assert.equal(sanitizeSettings({ reply: { footerMode: 'nope' } }).reply, undefined)
assert.deepEqual(sanitizeSettings({ reply: { renderMarkdown: 'yes' } }), {}, 'renderMarkdown 只接受布尔值')
assert.equal(sanitizeSettings({ reply: { renderMarkdown: false } }).reply.renderMarkdown, false)

// 7. 操作类路由
assert.equal((await call('POST', '/mail-chat/check', {})).status, 200)
assert.equal((await call('POST', '/mail-chat/reset-cursor', {})).status, 200)
assert.equal((await call('POST', '/mail-chat/test', {})).json.result.maxUid, 44)
assert.equal((await call('POST', '/mail-chat/replay', { id: 'm1' })).status, 200)
assert.equal((await call('POST', '/mail-chat/threads', { action: 'unbind', sessionId: 'session-1' })).status, 200)
assert.equal((await call('POST', '/mail-chat/threads', { action: 'archive', sessionId: 'session-1' })).status, 200)
assert.equal((await call('POST', '/mail-chat/threads', { action: 'nope', sessionId: 'x' })).status, 400)
assert.deepEqual(calls, ['forceCheck', 'resetCursor', 'replay:m1', 'unbind:session-1', 'archive:session-1'])

// 8. 未知路由
assert.equal((await call('GET', '/mail-chat/nope')).status, 404)

console.log('web routes mock test OK')
console.log('  state / save / clamp / recent / threads / actions / 403 / 404 全部通过')
