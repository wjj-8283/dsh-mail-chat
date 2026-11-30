#!/usr/bin/env node
/**
 * 设置页 Host API 的 mock 测试（不需要启动 DSH / 浏览器）。
 *
 * 覆盖：状态读取、同源头校验、配置保存与字段白名单、连接测试路由。
 * 用法：node scripts/web-routes-mock-test.mjs
 */
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { mountSettingsRoutes } from '../lib/web.js'

const config = {
  useAllowlist: true,
  allowlist: ['owner@example.com'],
  mailTools: { enabled: true, allow: ['bash', 'read'] },
  pollSeconds: 15,
  startupBacklog: 0,
  model: { provider: 'opencode-go', model: 'deepseek-v4.1-flash' },
  mailcliConfig: '~/.mailcli.json',
  workspaceRoot: '~/dsh-mail-workspace',
  debugLog: '~/dsh-mail-workspace/_logs/plugin.log',
}

let registered
const saved = []
const ctx = {
  webServer: {
    register(route) {
      registered = route
      return () => {}
    },
  },
  get(name) {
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

const dispose = mountSettingsRoutes(ctx, {
  config,
  mailClient: {
    status: () => ({ user: 'owner@example.com', imapHost: 'imap.qq.com', imapConnected: true, lastUid: 42 }),
    testConnection: async () => ({ messages: 3, maxUid: 44 }),
  },
  bridge: { status: () => ({ threads: 2, pending: 1, workspaceRoot: '~/dsh-mail-workspace' }) },
})
assert.equal(typeof dispose, 'function', '挂载应返回卸载函数')
assert.ok(registered, '应注册 /mail-chat 前缀路由')
assert.equal(registered.kind, 'prefix')
assert.equal(registered.path, '/mail-chat')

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
  const res = { status: 0, headers: undefined, body: '' }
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

// 1. 读取状态
const state = await call('GET', '/mail-chat/state')
assert.equal(state.status, 200)
assert.deepEqual(state.json.settings.allowlist, ['owner@example.com'])
assert.equal(state.json.settings.mailTools.enabled, true)
assert.equal(state.json.runtime.threads, 2)
assert.equal(state.json.runtime.pending, 1)
assert.equal(state.json.runtime.imapConnected, true)
assert.equal(state.json.runtime.lastUid, 42)
assert.equal(state.json.capabilities.configEditor, true)
assert.ok(!JSON.stringify(state.json).includes('password'), '状态里不应出现密码字段')

// 2. 缺少自定义头 → 403
const forbidden = await call('GET', '/mail-chat/state', undefined, { 'x-dsh-mail-chat': '0' })
assert.equal(forbidden.status, 403)

// 3. 保存配置：字段白名单 + 数组合并
const save = await call('POST', '/mail-chat/config', {
  useAllowlist: false,
  allowlist: [' x@y.com ', '', 'z@w.com'],
  mailTools: { enabled: false, allow: ['bash', 'read_image'] },
  pollSeconds: 9,
  startupBacklog: 2,
  model: { provider: 'p', model: 'm' },
  approvalMail: { enabled: true, timeoutSeconds: 120 },
  evil: 'ignored',
})
assert.equal(save.status, 200)
assert.deepEqual(save.json.saved.sort(), ['allowlist', 'approvalMail', 'mailTools', 'model', 'pollSeconds', 'startupBacklog', 'useAllowlist'].sort())
assert.equal(saved.at(-1).approvalMail.timeoutSeconds, 120)
const next = saved.at(-1)
assert.equal(next.useAllowlist, false)
assert.deepEqual(next.allowlist, ['x@y.com', 'z@w.com'], '数组应去空白并丢弃空行')
assert.equal(next.mailTools.enabled, false)
assert.deepEqual(next.mailTools.allow, ['bash', 'read_image'])
assert.equal(next.pollSeconds, 9)
assert.equal(next.startupBacklog, 2)
assert.equal(next.model.provider, 'p')
assert.equal(next.approvalMail.enabled, true)
assert.equal(next.evil, undefined, '未知字段应被忽略')

// 4. 没有任何可识别字段 → 400
const empty = await call('POST', '/mail-chat/config', { random: 1 })
assert.equal(empty.status, 400)

// 5. 越界 pollSeconds 被夹到合法范围
const clamp = await call('POST', '/mail-chat/config', { pollSeconds: 9999 })
assert.equal(clamp.status, 200)
assert.equal(saved.at(-1).pollSeconds, 300)

// 6. 连接测试
const test = await call('POST', '/mail-chat/test', {})
assert.equal(test.status, 200)
assert.equal(test.json.result.messages, 3)
assert.equal(test.json.result.maxUid, 44)

// 7. 未知路由 → 404
const missing = await call('GET', '/mail-chat/nope')
assert.equal(missing.status, 404)

console.log('web routes mock test OK')
console.log('  state / save / clamp / test / 404 / 403 全部通过')
