/**
 * 设置页的 Host 侧：注册 /mail-chat/* HTTP 路由，供 Client 设置页读写配置与查看状态。
 *
 * 设计取舍：
 * - 只监听本机回环地址（webServer 本身绑定 127.0.0.1），再加一个自定义头做最低限度的
 *   同源保护，避免其它网页/设备误调用；
 * - 写配置走 ctx.configEditor.edit()，写进当前 profile 的 patch 层，和手动改 yml 等价；
 * - 页面读到的密钥字段全部脱敏，绝不回传密码/授权码。
 */
import { readFile } from 'node:fs/promises'
import { expandHome } from './util.js'
import { writeLog } from './log.js'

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

async function readJsonBody(req, limit = 64 * 1024) {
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

/** 只接受已知字段，避免写配置接口被拿来塞任意键。 */
function sanitizeSettings(body) {
  const next = {}
  if (typeof body.useAllowlist === 'boolean') next.useAllowlist = body.useAllowlist
  if (Array.isArray(body.allowlist)) {
    next.allowlist = body.allowlist.map(item => String(item).trim()).filter(Boolean).slice(0, 100)
  }
  if (body.mailTools && typeof body.mailTools === 'object') {
    const mailTools = {}
    if (typeof body.mailTools.enabled === 'boolean') mailTools.enabled = body.mailTools.enabled
    if (Array.isArray(body.mailTools.allow)) {
      mailTools.allow = body.mailTools.allow.map(item => String(item).trim()).filter(Boolean).slice(0, 200)
    }
    if (Object.keys(mailTools).length > 0) next.mailTools = mailTools
  }
  if (Number.isFinite(Number(body.pollSeconds))) {
    next.pollSeconds = Math.max(1, Math.min(300, Math.round(Number(body.pollSeconds))))
  }
  if (body.model && typeof body.model === 'object') {
    const model = {}
    if (typeof body.model.provider === 'string' && body.model.provider.trim()) model.provider = body.model.provider.trim()
    if (typeof body.model.model === 'string' && body.model.model.trim()) model.model = body.model.model.trim()
    if (Object.keys(model).length > 0) next.model = { ...model }
  }
  if (Number.isFinite(Number(body.startupBacklog))) {
    next.startupBacklog = Math.max(0, Math.min(50, Math.round(Number(body.startupBacklog))))
  }
  if (body.approvalMail && typeof body.approvalMail === 'object') {
    const approvalMail = {}
    if (typeof body.approvalMail.enabled === 'boolean') approvalMail.enabled = body.approvalMail.enabled
    if (Number.isFinite(Number(body.approvalMail.timeoutSeconds))) {
      approvalMail.timeoutSeconds = Math.max(30, Math.min(3600, Math.round(Number(body.approvalMail.timeoutSeconds))))
    }
    if (Object.keys(approvalMail).length > 0) next.approvalMail = approvalMail
  }
  return next
}

async function readLogTail(file, lines = 40) {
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
 * @param {object} deps
 * @param {object} deps.config 插件当前配置
 * @param {{ status: Function, testConnection: Function }} deps.mailClient
 * @param {{ status: Function }} deps.bridge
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
    mailTools: {
      enabled: config?.mailTools?.enabled !== false,
      allow: Array.isArray(config?.mailTools?.allow) ? config.mailTools.allow : null,
    },
    pollSeconds: Number(config?.pollSeconds ?? 15),
    approvalMail: {
      enabled: config?.approvalMail?.enabled !== false,
      timeoutSeconds: Number(config?.approvalMail?.timeoutSeconds ?? 300),
    },
    startupBacklog: Number(config?.startupBacklog ?? 0),
    model: { provider: config?.model?.provider ?? '', model: config?.model?.model ?? '' },
    mailcliConfig: config?.mailcliConfig ?? '~/.mailcli.json',
    workspaceRoot: config?.workspaceRoot ?? '~/dsh-mail-workspace',
    debugLog: config?.debugLog ?? '~/dsh-mail-workspace/_logs/plugin.log',
  })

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
          runtime: {
            ...(typeof mailClient?.status === 'function' ? mailClient.status() : {}),
            ...(typeof bridge?.status === 'function' ? bridge.status() : {}),
          },
          capabilities: { configEditor: typeof ctx.get('configEditor') === 'object' },
        })
        return
      }
      if (req.method === 'GET' && route === '/log') {
        const tail = await readLogTail(config?.debugLog ?? '~/dsh-mail-workspace/_logs/plugin.log', 60)
        sendJson(res, 200, { tail })
        return
      }
      if (req.method === 'POST' && route === '/config') {
        const body = await readJsonBody(req)
        const patch = sanitizeSettings(body ?? {})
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
        await editor.edit(entry, current => {
          const next = { ...current, ...patch }
          if (patch.mailTools) next.mailTools = { ...(current?.mailTools ?? {}), ...patch.mailTools }
          if (patch.model) next.model = { ...(current?.model ?? {}), ...patch.model }
          if (patch.approvalMail) next.approvalMail = { ...(current?.approvalMail ?? {}), ...patch.approvalMail }
          return next
        })
        writeLog('info', `设置页保存配置：${Object.keys(patch).join(', ')}`)
        sendJson(res, 200, { ok: true, saved: Object.keys(patch) })
        return
      }
      if (req.method === 'POST' && route === '/test') {
        if (typeof mailClient?.testConnection !== 'function') {
          sendJson(res, 501, { error: '邮件客户端未就绪' })
          return
        }
        const result = await mailClient.testConnection()
        sendJson(res, 200, { ok: true, result })
        return
      }
      sendJson(res, 404, { error: 'not found' })
    } catch (error) {
      writeLog('warn', `设置页路由失败：${error instanceof Error ? error.message : String(error)}`)
      sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) })
    }
  }

  const dispose = webServer.register({ kind: 'prefix', path: ROUTE_PREFIX, handler })
  writeLog('info', `设置页路由已挂载：${ROUTE_PREFIX}/*`)
  return dispose
}
