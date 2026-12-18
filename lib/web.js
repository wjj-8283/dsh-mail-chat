/**
 * 设置页的 Host 侧：注册 /mail-chat/* HTTP 路由，供 Client 设置页读写配置与查看状态。
 *
 * 设计取舍：
 * - 只监听本机回环地址（webServer 本身绑定 127.0.0.1），再加一个自定义头做最低限度的
 *   同源保护，避免其它网页/设备误调用；
 * - 路由显式声明 auth: 'required'，由 DSH 宿主路由准入统一做来源与登录认证；
 * - 写配置走 ctx.configEditor.edit()，写进当前 profile 的 patch 层，和手动改 yml 等价；
 * - 页面读到的密钥字段全部脱敏，绝不回传密码/授权码。
 */
import { readFile } from 'node:fs/promises'
import { expandHome } from './util.js'
import { writeLog } from './log.js'
import { resolveProviderSpec } from './providers.js'

const ROUTE_PREFIX = '/mail-chat'
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1', '::ffff:7f00:1'])

/** 只接受来自本机回环地址、且带自定义头的请求。 */
function admitted(req) {
  const remote = String(req.socket?.remoteAddress ?? '')
  if (!LOOPBACK.has(remote) && !remote.startsWith('127.')) return false
  return String(req.headers['x-dsh-mail-chat'] ?? '') === '1'
}

function sendJson(res, status, value) {
  const body = `${JSON.stringify(value)}\n`
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

async function readJsonBody(req, limit = 256 * 1024) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw new Error('请求体过大')
    chunks.push(chunk)
  }
  if (chunks.length === 0) return {}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

const isPlainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const cleanList = (value, max = 200) => value.map(item => String(item).trim()).filter(Boolean).slice(0, max)
const clampNumber = (value, min, max, fallback) => {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.max(min, Math.min(max, Math.round(number)))
}

/** 只接受已知字段，避免写配置接口被拿来塞任意键。 */
export function sanitizeSettings(body) {
  const next = {}
  if (typeof body.useAllowlist === 'boolean') next.useAllowlist = body.useAllowlist
  if (typeof body.useIdle === 'boolean') next.useIdle = body.useIdle
  if (Array.isArray(body.allowlist)) next.allowlist = cleanList(body.allowlist, 100)
  if (Array.isArray(body.blocklist)) next.blocklist = cleanList(body.blocklist, 100)
  if (Array.isArray(body.subjectPrefixes)) {
    next.subjectPrefixes = cleanList(body.subjectPrefixes, 50).map(item => item.slice(0, 100))
  }
  if (typeof body.mailbox === 'string' && body.mailbox.trim()) next.mailbox = body.mailbox.trim().slice(0, 200)
  if (body.pollSeconds !== undefined) next.pollSeconds = clampNumber(body.pollSeconds, 1, 300, 15)
  if (body.startupBacklog !== undefined) next.startupBacklog = clampNumber(body.startupBacklog, 0, 50, 0)
  if (body.maxBodyChars !== undefined) next.maxBodyChars = clampNumber(body.maxBodyChars, 1000, 500_000, 80_000)
  if (body.maxReplyChars !== undefined) next.maxReplyChars = clampNumber(body.maxReplyChars, 500, 500_000, 80_000)
  if (body.maxAttachmentMB !== undefined) next.maxAttachmentMB = clampNumber(body.maxAttachmentMB, 1, 50, 10)

  if (typeof body.workspaceRoot === 'string' && body.workspaceRoot.trim()) {
    const root = body.workspaceRoot.trim()
    if (!root.startsWith('~') && !root.startsWith('/')) {
      throw new Error('工作区必须是绝对路径（或以 ~ 开头）')
    }
    next.workspaceRoot = root.slice(0, 500)
  }
  if (typeof body.workspaceTitle === 'string' && body.workspaceTitle.trim()) next.workspaceTitle = body.workspaceTitle.trim().slice(0, 120)

  if (isPlainObject(body.mailTools)) {
    const mailTools = {}
    if (typeof body.mailTools.enabled === 'boolean') mailTools.enabled = body.mailTools.enabled
    if (Array.isArray(body.mailTools.allow)) mailTools.allow = cleanList(body.mailTools.allow, 200).map(item => item.slice(0, 100))
    if (Object.keys(mailTools).length > 0) next.mailTools = mailTools
  }
  if (isPlainObject(body.approvalMail)) {
    const approvalMail = {}
    if (typeof body.approvalMail.enabled === 'boolean') approvalMail.enabled = body.approvalMail.enabled
    if (body.approvalMail.timeoutSeconds !== undefined) {
      approvalMail.timeoutSeconds = clampNumber(body.approvalMail.timeoutSeconds, 30, 3600, 300)
    }
    if (Object.keys(approvalMail).length > 0) next.approvalMail = approvalMail
  }
  if (isPlainObject(body.outbound)) {
    const outbound = {}
    if (typeof body.outbound.enabled === 'boolean') outbound.enabled = body.outbound.enabled
    if (body.outbound.maxFiles !== undefined) outbound.maxFiles = clampNumber(body.outbound.maxFiles, 1, 20, 5)
    if (Object.keys(outbound).length > 0) next.outbound = outbound
  }
  if (isPlainObject(body.reply)) {
    const reply = {}
    if (['session', 'custom', 'none'].includes(body.reply.footerMode)) reply.footerMode = body.reply.footerMode
    if (typeof body.reply.footerText === 'string') reply.footerText = body.reply.footerText.slice(0, 2000)
    if (typeof body.reply.quoteOriginal === 'boolean') reply.quoteOriginal = body.reply.quoteOriginal
    if (typeof body.reply.renderMarkdown === 'boolean') reply.renderMarkdown = body.reply.renderMarkdown
    if (typeof body.reply.emptyAnswerText === 'string') reply.emptyAnswerText = body.reply.emptyAnswerText.slice(0, 500)
    if (body.reply.minReplyIntervalSeconds !== undefined) {
      reply.minReplyIntervalSeconds = clampNumber(body.reply.minReplyIntervalSeconds, 0, 600, 10)
    }
    if (Object.keys(reply).length > 0) next.reply = reply
  }
  if (isPlainObject(body.model)) {
    const model = {}
    if (typeof body.model.provider === 'string') model.provider = body.model.provider.trim().slice(0, 120)
    if (typeof body.model.model === 'string') model.model = body.model.model.trim().slice(0, 120)
    if (typeof body.model.reasoningEffort === 'string') model.reasoningEffort = body.model.reasoningEffort.trim().slice(0, 60)
    if (typeof body.model.fallbackToDefault === 'boolean') model.fallbackToDefault = body.model.fallbackToDefault
    if (Object.keys(model).length > 0) next.model = model
  }
  if (isPlainObject(body.agent)) {
    const agent = {}
    if (typeof body.agent.systemPromptExtra === 'string') agent.systemPromptExtra = body.agent.systemPromptExtra.slice(0, 4000)
    if (Object.keys(agent).length > 0) next.agent = agent
  }
  if (isPlainObject(body.errorMail)) {
    const errorMail = {}
    if (typeof body.errorMail.enabled === 'boolean') errorMail.enabled = body.errorMail.enabled
    if (Object.keys(errorMail).length > 0) next.errorMail = errorMail
  }
  if (isPlainObject(body.log)) {
    const log = {}
    if (['debug', 'info', 'warn', 'error'].includes(body.log.level)) log.level = body.log.level
    if (body.log.maxBytes !== undefined) log.maxBytes = clampNumber(body.log.maxBytes, 10_240, 100 * 1024 * 1024, 2 * 1024 * 1024)
    if (Object.keys(log).length > 0) next.log = log
  }
  return next
}

/** 读取 Provider 账号设置（不返回任何密码，只报是否已配置）。 */
export async function readProviderSettings(ctx, config) {
  const spec = resolveProviderSpec(config)
  const credentials = ctx.get('credentials')
  const passwordRef = String(spec.config?.passwordRef ?? 'DSH_MAIL_CHAT_IMAP_PASSWORD')
  let passwordConfigured = false
  try {
    const info = await credentials?.describe?.(passwordRef)
    passwordConfigured = info?.configured === true
  } catch {
    passwordConfigured = false
  }
  const custom = spec.config?.authMode === 'credentials'
  return {
    mode: custom ? 'custom' : 'mailcli',
    providerIds: ['imap-smtp'],
    providerId: spec.id,
    mailcliConfig: String(spec.config?.mailcliConfig ?? config?.mailcliConfig ?? '~/.mailcli.json'),
    passwordRef,
    passwordConfigured,
    user: custom ? String(spec.config?.user ?? '') : '',
    from: custom ? String(spec.config?.from ?? '') : '',
    imap: custom
      ? {
          host: String(spec.config?.imap?.host ?? ''),
          port: Number(spec.config?.imap?.port ?? 993),
          secure: spec.config?.imap?.secure !== false,
          mailbox: String(spec.config?.imap?.mailbox ?? config?.mailbox ?? 'INBOX'),
        }
      : { host: '', port: 993, secure: true, mailbox: String(config?.mailbox ?? 'INBOX') },
    smtp: custom
      ? {
          host: String(spec.config?.smtp?.host ?? ''),
          port: Number(spec.config?.smtp?.port ?? 465),
          secure: spec.config?.smtp?.secure !== false,
        }
      : { host: '', port: 465, secure: true },
    capabilities: { supportsCustomAccount: true },
  }
}

/** 校验 Provider 账号写入；返回 { providerConfig, password }。 */
export function sanitizeProviderSettings(body, { currentMailcliConfig }) {
  const mode = body?.mode === 'custom' ? 'custom' : 'mailcli'
  const mailcliConfig = String(body?.mailcliConfig ?? currentMailcliConfig ?? '~/.mailcli.json')
  const passwordRef = String(body?.passwordRef ?? 'DSH_MAIL_CHAT_IMAP_PASSWORD')
  if (mode === 'mailcli') {
    return { providerConfig: { id: 'imap-smtp', config: { authMode: 'mailcli', mailcliConfig, passwordRef } }, password: undefined }
  }
  const user = String(body?.user ?? '').trim()
  const imapHost = String(body?.imap?.host ?? '').trim()
  const smtpHost = String(body?.smtp?.host ?? '').trim()
  if (!user || !imapHost || !smtpHost) throw new Error('自定义账号需要填写邮箱地址、IMAP 主机和 SMTP 主机')
  const port = (value, fallback) => {
    const number = Number(value)
    return Number.isFinite(number) && number > 0 && number <= 65535 ? Math.round(number) : fallback
  }
  const imapSecure = body?.imap?.secure !== false
  const smtpSecure = body?.smtp?.secure !== false
  const from = String(body?.from ?? '').trim()
  const mailbox = String(body?.imap?.mailbox ?? 'INBOX').trim() || 'INBOX'
  const password = typeof body?.password === 'string' && body.password.length > 0 ? body.password : undefined
  return {
    providerConfig: {
      id: 'imap-smtp',
      config: {
        authMode: 'credentials',
        passwordRef,
        user,
        from: from || user,
        imap: { host: imapHost, port: port(body?.imap?.port, 993), secure: imapSecure, mailbox },
        smtp: { host: smtpHost, port: port(body?.smtp?.port, smtpSecure ? 465 : 587), secure: smtpSecure },
        mailcliConfig,
      },
    },
    password,
  }
}

/** 深度合并一层嵌套对象；标量/数组直接覆盖。 */
function mergeConfig(current, patch) {
  const next = { ...current }
  for (const [key, value] of Object.entries(patch)) {
    if (isPlainObject(value) && isPlainObject(current?.[key])) next[key] = { ...current[key], ...value }
    else next[key] = value
  }
  return next
}

async function readLogTail(file, lines = 60) {
  try {
    const text = await readFile(expandHome(file), 'utf8')
    return text.split('\n').filter(Boolean).slice(-lines).join('\n')
  } catch {
    return ''
  }
}

/**
 * 挂载设置路由。
 * @param {import('@deepseek-ai/cordis').Context} ctx Host 插件 context
 * @param {{config: object, mailClient: object, bridge: object}} deps
 * @returns {() => void} 卸载函数
 */
export function mountSettingsRoutes(ctx, { config, mailClient, bridge }) {
  const webServer = ctx.webServer
  if (!webServer || typeof webServer.register !== 'function') {
    writeLog('warn', '没有 webServer 服务，设置页路由未挂载')
    return () => {}
  }

  const settingsOf = () => ({
    useAllowlist: config?.useAllowlist !== false,
    allowlist: Array.isArray(config?.allowlist) ? config.allowlist : [],
    blocklist: Array.isArray(config?.blocklist) ? config.blocklist : [],
    subjectPrefixes: Array.isArray(config?.subjectPrefixes) ? config.subjectPrefixes : [],
    mailTools: {
      enabled: config?.mailTools?.enabled !== false,
      allow: Array.isArray(config?.mailTools?.allow) ? config.mailTools.allow : null,
    },
    approvalMail: {
      enabled: config?.approvalMail?.enabled !== false,
      timeoutSeconds: Number(config?.approvalMail?.timeoutSeconds ?? 300),
    },
    outbound: {
      enabled: config?.outbound?.enabled !== false,
      maxFiles: Number(config?.outbound?.maxFiles ?? 5),
    },
    pollSeconds: Number(config?.pollSeconds ?? 15),
    startupBacklog: Number(config?.startupBacklog ?? 0),
    useIdle: config?.useIdle !== false,
    mailbox: String(config?.mailbox ?? 'INBOX'),
    maxBodyChars: Number(config?.maxBodyChars ?? 80000),
    maxReplyChars: Number(config?.maxReplyChars ?? 80000),
    maxAttachmentMB: Number(config?.maxAttachmentMB ?? 10),
    reply: {
      footerMode: String(config?.reply?.footerMode ?? 'session'),
      footerText: String(config?.reply?.footerText ?? ''),
      quoteOriginal: config?.reply?.quoteOriginal === true,
      renderMarkdown: config?.reply?.renderMarkdown !== false,
      emptyAnswerText: String(config?.reply?.emptyAnswerText ?? ''),
      minReplyIntervalSeconds: Number(config?.reply?.minReplyIntervalSeconds ?? 10),
    },
    model: {
      provider: config?.model?.provider ?? '',
      model: config?.model?.model ?? '',
      reasoningEffort: config?.model?.reasoningEffort ?? '',
      fallbackToDefault: config?.model?.fallbackToDefault !== false,
    },
    agent: { systemPromptExtra: String(config?.agent?.systemPromptExtra ?? '') },
    errorMail: { enabled: config?.errorMail?.enabled !== false },
    log: {
      level: String(config?.log?.level ?? 'info'),
      maxBytes: Number(config?.log?.maxBytes ?? 2 * 1024 * 1024),
    },
    workspaceRoot: config?.workspaceRoot ?? '~/dsh-mail-workspace',
    workspaceTitle: config?.workspaceTitle ?? '邮件会话',
    mailcliConfig: config?.mailcliConfig ?? '~/.mailcli.json',
    debugLog: config?.debugLog ?? '~/dsh-mail-workspace/_logs/plugin.log',
  })

  const runtimeOf = () => {
    const provider = typeof mailClient?.status === 'function' ? mailClient.status() : {}
    const threads = typeof bridge?.status === 'function' ? bridge.status() : {}
    return {
      ...provider,
      ...threads,
      logPath: config?.debugLog ?? '~/dsh-mail-workspace/_logs/plugin.log',
    }
  }

  const handler = async (req, res) => {
    if (!admitted(req)) {
      sendJson(res, 403, { error: 'forbidden' })
      return
    }
    const url = new URL(req.url ?? '/', 'http://localhost')
    const route = url.pathname.slice(ROUTE_PREFIX.length) || '/'
    try {
      if (req.method === 'GET' && route === '/state') {
        sendJson(res, 200, {
          settings: settingsOf(),
          runtime: runtimeOf(),
          capabilities: {
            configEditor: typeof ctx.get('configEditor') === 'object',
            forceCheck: typeof mailClient?.forceCheck === 'function',
            recent: typeof bridge?.listRecent === 'function',
            threads: typeof bridge?.listThreads === 'function',
          },
        })
        return
      }
      if (req.method === 'GET' && route === '/log') {
        sendJson(res, 200, { tail: await readLogTail(settingsOf().debugLog, 60) })
        return
      }
      if (req.method === 'GET' && route === '/recent') {
        sendJson(res, 200, { recent: typeof bridge?.listRecent === 'function' ? bridge.listRecent() : [] })
        return
      }
      if (req.method === 'GET' && route === '/provider') {
        sendJson(res, 200, await readProviderSettings(ctx, config))
        return
      }
      if (req.method === 'POST' && route === '/provider') {
        const body = await readJsonBody(req)
        let parsed
        try {
          parsed = sanitizeProviderSettings(body, { currentMailcliConfig: config?.mailcliConfig })
        } catch (error) {
          sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) })
          return
        }
        const credentials = ctx.get('credentials')
        if (parsed.password) {
          if (typeof credentials?.set !== 'function') {
            sendJson(res, 501, { error: '当前 profile 没有凭据存储，无法保存授权码' })
            return
          }
          await credentials.set(parsed.providerConfig.config.passwordRef, parsed.password)
          writeLog('info', `已保存邮箱授权码到 DSH 凭据（${parsed.providerConfig.config.passwordRef}）`)
        }
        const editor = ctx.get('configEditor')
        const entry = ctx.fiber?.entry
        if (!editor || typeof editor.edit !== 'function' || !entry) {
          sendJson(res, 501, { error: '当前 profile 不支持通过界面写配置（没有 configEditor）' })
          return
        }
        await editor.edit(entry, current => ({ ...(current ?? {}), provider: parsed.providerConfig }))
        sendJson(res, 200, { ok: true, mode: parsed.providerConfig.config.authMode, passwordSaved: Boolean(parsed.password) })
        return
      }
      if (req.method === 'POST' && route === '/provider/clear-password') {
        const body = await readJsonBody(req)
        const ref = String(body?.passwordRef ?? resolveProviderSpec(config).config?.passwordRef ?? 'DSH_MAIL_CHAT_IMAP_PASSWORD')
        const credentials = ctx.get('credentials')
        if (typeof credentials?.unset !== 'function') {
          sendJson(res, 501, { error: '当前 profile 没有凭据存储' })
          return
        }
        await credentials.unset(ref)
        writeLog('info', `已清除邮箱授权码（${ref}）`)
        sendJson(res, 200, { ok: true })
        return
      }
      if (req.method === 'GET' && route === '/workspaces') {
        const registry = ctx.get('workspaceRegistry')
        let rows = []
        try {
          rows = (typeof registry?.list === 'function' ? registry.list() : []).map(workspace => ({
            id: String(workspace.id ?? ''),
            title: String(workspace.title ?? ''),
            path: String(workspace.path ?? ''),
          }))
        } catch (error) {
          writeLog('warn', `读取工作区列表失败：${error instanceof Error ? error.message : String(error)}`)
        }
        sendJson(res, 200, {
          workspaces: rows,
          current: String(config?.workspaceRoot ?? '~/dsh-mail-workspace'),
        })
        return
      }
      if (req.method === 'GET' && route === '/threads') {
        sendJson(res, 200, { threads: typeof bridge?.listThreads === 'function' ? bridge.listThreads() : [] })
        return
      }
      if (req.method === 'POST' && route === '/config') {
        const body = await readJsonBody(req)
        let patch
        try {
          patch = sanitizeSettings(body ?? {})
        } catch (error) {
          sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) })
          return
        }
        if (Object.keys(patch).length === 0) {
          sendJson(res, 400, { error: '没有可保存的字段' })
          return
        }
        const editor = ctx.get('configEditor')
        const entry = ctx.fiber?.entry
        if (!editor || typeof editor.edit !== 'function' || !entry) {
          sendJson(res, 501, { error: '当前 profile 不支持通过界面写配置（没有 configEditor）' })
          return
        }
        await editor.edit(entry, current => mergeConfig(current ?? {}, patch))
        writeLog('info', `设置页保存配置：${Object.keys(patch).join(', ')}`)
        sendJson(res, 200, { ok: true, saved: Object.keys(patch) })
        return
      }
      if (req.method === 'POST' && route === '/test') {
        if (typeof mailClient?.testConnection !== 'function') {
          sendJson(res, 501, { error: '邮件客户端未就绪' })
          return
        }
        sendJson(res, 200, { ok: true, result: await mailClient.testConnection() })
        return
      }
      if (req.method === 'POST' && route === '/check') {
        if (typeof mailClient?.forceCheck !== 'function') {
          sendJson(res, 501, { error: '当前 Provider 不支持手动检查' })
          return
        }
        sendJson(res, 200, { ok: true, runtime: await mailClient.forceCheck() })
        return
      }
      if (req.method === 'POST' && route === '/reset-cursor') {
        if (typeof mailClient?.resetCursor !== 'function') {
          sendJson(res, 501, { error: '当前 Provider 不支持重置游标' })
          return
        }
        await mailClient.resetCursor()
        sendJson(res, 200, { ok: true })
        return
      }
      if (req.method === 'POST' && route === '/replay') {
        const body = await readJsonBody(req)
        const id = String(body.id ?? '')
        if (!id) {
          sendJson(res, 400, { error: '缺少记录 id' })
          return
        }
        if (typeof bridge?.replayRecent !== 'function') {
          sendJson(res, 501, { error: '当前插件不支持重放' })
          return
        }
        const recent = await bridge.replayRecent(id)
        sendJson(res, 200, { ok: true, recent })
        return
      }
      if (req.method === 'POST' && route === '/threads') {
        const body = await readJsonBody(req)
        const action = String(body.action ?? '')
        const sessionId = String(body.sessionId ?? '')
        if (!sessionId) {
          sendJson(res, 400, { error: '缺少 sessionId' })
          return
        }
        if (action === 'unbind') {
          sendJson(res, 200, { ok: true, threads: bridge.unbindThread(sessionId) })
          return
        }
        if (action === 'archive') {
          sendJson(res, 200, { ok: true, threads: await bridge.archiveThread(sessionId) })
          return
        }
        sendJson(res, 400, { error: `未知操作：${action}` })
        return
      }
      sendJson(res, 404, { error: 'not found' })
    } catch (error) {
      writeLog('warn', `设置页路由失败：${error instanceof Error ? error.message : String(error)}`)
      sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) })
    }
  }

  const dispose = webServer.register({ kind: 'prefix', path: ROUTE_PREFIX, handler, auth: 'required' })
  writeLog('info', `设置页路由已挂载：${ROUTE_PREFIX}/*`)
  return dispose
}
