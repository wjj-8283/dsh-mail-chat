#!/usr/bin/env node
/**
 * 工具可见性回归测试（不连 DSH、不发真实邮件、不需要网络）。
 *
 * 背景：DSH 0.2.3-alpha.2 起 ctx.tools.register(tool, { when }) 的 when 被移除，
 * 邮件工具只能通过 AgentToolRegistry 按 Agent 添加。本测试用 Node 的模块解析钩子
 * 把 '@deepseek-ai/dsh-tools/pipeline' 换成一个语义一致的假 AgentToolRegistry，
 * 再用最小 ctx 跑一遍插件 apply()，验证：
 *   1. 启动时已存在的邮件会话 Agent 能看到 mail_attachment / mail_attach；
 *   2. 非邮件会话 Agent 看不到；
 *   3. 之后经 agent/created 恢复的邮件会话能看到；
 *   4. 之后新建的非邮件会话看不到。
 *
 * 用法：node scripts/tool-visibility-test.mjs
 */
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const STUB_SOURCE = `
globalThis.__dshToolVisibilityRegistries = []
export class AgentToolRegistry {
  constructor() {
    this.tools = new Map()
    this.added = new WeakMap()
    globalThis.__dshToolVisibilityRegistries.push(this)
  }
  register(tool) {
    if (this.tools.has(tool.name)) throw new Error('tool already registered: ' + tool.name)
    this.tools.set(tool.name, tool)
    return () => { this.tools.delete(tool.name) }
  }
  get(name, scope) {
    if (scope !== undefined && this.added.get(scope)?.has(name) !== true) return undefined
    return this.tools.get(name)
  }
  getAll(scope) {
    const all = [...this.tools.values()]
    if (scope === undefined) return all
    const names = this.added.get(scope)
    return names === undefined ? [] : all.filter(tool => names.has(tool.name))
  }
  set(agent, names) {
    const registered = new Set(this.tools.keys())
    for (const name of names) {
      if (!registered.has(name)) throw new Error('cannot add unregistered tool: ' + name)
    }
    this.added.set(agent, new Set(names))
  }
}
`

const STUB_URL = `data:text/javascript,${encodeURIComponent(STUB_SOURCE)}`
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@deepseek-ai/dsh-tools/pipeline') return { url: STUB_URL, shortCircuit: true }
    return nextResolve(specifier, context)
  },
})

const { apply } = await import('../index.js')
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const workspaceRoot = await mkdtemp(join(tmpdir(), 'dsh-mail-tools-test-'))
await mkdir(join(workspaceRoot, '_state'), { recursive: true })
await writeFile(
  join(workspaceRoot, '_state', 'threads.json'),
  JSON.stringify({
    ids: {},
    threads: {
      'session-mail': { tag: 'deadbeef', subject: '启动时已存在的邮件会话', participant: 'user@example.com', createdAt: new Date().toISOString() },
      'session-mail-later': { tag: 'cafebabe', subject: '之后恢复的邮件会话', participant: 'user@example.com', createdAt: new Date().toISOString() },
    },
    pending: {},
    outbox: {},
  }),
)

function makeAgent(sessionId) {
  const guards = []
  const sections = []
  return {
    session: { id: sessionId },
    ctx: {
      systemPrompt: { section: definition => { sections.push(definition); return () => {} } },
      tools: {
        guard: guard => { guards.push(guard); return () => {} },
        register: () => { throw new Error('插件不应再直接调用 agent.ctx.tools.register') },
      },
    },
    guards,
    sections,
  }
}

const liveAgents = new Map()
const agentsService = {
  list: () => [...liveAgents.values()],
  get: id => liveAgents.get(String(id)),
}
const handlers = new Map()
const effects = []
let toolsServiceSeen = null
const loggerLines = []

function fakeEffect(fn) {
  const dispose = fn()
  if (typeof dispose === 'function') effects.push(dispose)
  return dispose
}

const ctx = {
  logger: {
    info: message => loggerLines.push(['info', message]),
    warn: message => loggerLines.push(['warn', message]),
    error: message => loggerLines.push(['error', message]),
  },
  on(event, handler) {
    const list = handlers.get(event) ?? []
    list.push(handler)
    handlers.set(event, list)
    return () => {}
  },
  effect: fakeEffect,
  inject(names, callback) {
    if (!names.includes('tools')) return
    callback({
      effect: fakeEffect,
      tools: {
        include(registry) {
          toolsServiceSeen = registry
          return () => { toolsServiceSeen = null }
        },
        register() {
          throw new Error('插件不应再直接调用 ctx.tools.register(tool, { when })')
        },
      },
    })
  },
  get(name) {
    if (name === 'agents') return agentsService
    return undefined
  },
}

const mailAgent = makeAgent('session-mail')
const plainAgent = makeAgent('session-normal')
liveAgents.set('session-mail', mailAgent)
liveAgents.set('session-normal', plainAgent)

apply(ctx, {
  debugLog: join(workspaceRoot, '_logs', 'plugin.log'),
  stateFile: join(workspaceRoot, '_state', 'mail-state.json'),
  threadStateFile: join(workspaceRoot, '_state', 'threads.json'),
  workspaceRoot: join(workspaceRoot, 'workspace'),
  mailcliConfig: join(workspaceRoot, 'missing-mailcli.json'),
  useAllowlist: false,
  pollSeconds: 3600,
  log: { level: 'error', maxBytes: 1024 * 1024 },
})

const registries = globalThis.__dshToolVisibilityRegistries ?? []
assert.equal(registries.length, 1, '应创建并挂载一个 AgentToolRegistry')
const registry = registries[0]

const namesFor = agent => registry.getAll(agent).map(tool => tool.name)

// 插件随后的异步 bridge.init() 会加载线程映射并重新同步可见性
await sleep(150)
assert.deepEqual(namesFor(mailAgent), ['mail_attachment', 'mail_attach'], '启动时已存在的邮件会话应看到两个邮件工具')
assert.deepEqual(namesFor(plainAgent), [], '非邮件会话不应看到邮件工具')
assert.equal(registry.getAll().map(tool => tool.name).length, 2, '注册表本身应持有两个工具定义')

// 之后恢复的邮件会话：走 agent/created -> prepareAgent -> syncMailTools
const laterMailAgent = makeAgent('session-mail-later')
liveAgents.set('session-mail-later', laterMailAgent)
for (const handler of handlers.get('agent/created') ?? []) handler({ agent: laterMailAgent })
assert.deepEqual(namesFor(laterMailAgent), ['mail_attachment', 'mail_attach'], '之后恢复的邮件会话也应看到两个邮件工具')

// 之后新建的非邮件会话：不应看到邮件工具
const laterPlainAgent = makeAgent('session-new-normal')
liveAgents.set('session-new-normal', laterPlainAgent)
for (const handler of handlers.get('agent/created') ?? []) handler({ agent: laterPlainAgent })
assert.deepEqual(namesFor(laterPlainAgent), [], '之后新建的非邮件会话不应看到邮件工具')

// 模拟插件卸载：cleanup 应释放注册表
for (const dispose of effects) {
  try { dispose() } catch { /* 忽略 */ }
}
assert.equal(toolsServiceSeen, null, '卸载后应移除工具注册表的 include')

console.log('tool visibility mock test OK')
console.log('  启动时邮件会话: mail_attachment, mail_attach')
console.log('  非邮件会话 / 之后新建的非邮件会话: 无邮件工具')
console.log('  之后恢复的邮件会话: mail_attachment, mail_attach')
