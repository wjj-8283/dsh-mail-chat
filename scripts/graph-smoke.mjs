#!/usr/bin/env node
/**
 * Microsoft Graph 冒烟脚本（不依赖 DSH，零第三方依赖，Node >= 20）
 *
 * 作用：在接入插件之前，先把「登录 → 读 INBOX → 草稿回信（可带附件）→ 发送」这条链路
 *      在你自己的 Azure 应用上跑一遍，确认账号、权限、线程都正常。
 *
 * 前置：
 *   1. Azure 门户 → 应用注册（个人账号也可注册）
 *      - 账户类型：「任何组织目录中的账户和个人 Microsoft 账户」
 *      - 身份验证 → 允许公共客户端流：是（设备码流程必须）
 *      - 无需 client secret，无需重定向 URI
 *   2. 权限：不需要在门户里预授权，用户同意会在设备码登录时弹出。
 *
 * 用法：
 *   GRAPH_CLIENT_ID=<client id> node scripts/graph-smoke.mjs login
 *   GRAPH_CLIENT_ID=<client id> node scripts/graph-smoke.mjs whoami
 *   GRAPH_CLIENT_ID=<client id> node scripts/graph-smoke.mjs inbox
 *   GRAPH_CLIENT_ID=<client id> node scripts/graph-smoke.mjs reply --id <messageId> --body "收到，正在处理"
 *   GRAPH_CLIENT_ID=<client id> node scripts/graph-smoke.mjs reply --id <messageId> --body "..." --attach ./error.log
 *   GRAPH_CLIENT_ID=<client id> node scripts/graph-smoke.mjs sendmail --to me@example.com --subject "test"
 *
 * Token 缓存：仓库根目录的 .graph-token.json（已 gitignore），只存 refresh_token。
 * 任何时候想重新授权：删掉该文件，重新 login。
 */

import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'

const GRAPH = 'https://graph.microsoft.com/v1.0'
const LOGIN = 'https://login.microsoftonline.com'
const SCOPES = 'Mail.ReadWrite Mail.Send offline_access'
const TOKEN_FILE = resolve(process.cwd(), '.graph-token.json')
const DEFAULT_TENANT = 'consumers'

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    'client-id': { type: 'string' },
    tenant: { type: 'string' },
    id: { type: 'string' },
    body: { type: 'string' },
    subject: { type: 'string' },
    to: { type: 'string' },
    attach: { type: 'string', multiple: true },
    top: { type: 'string' },
  },
})

const command = positionals[0]
const clientId = values['client-id'] ?? process.env.GRAPH_CLIENT_ID
const tenant = values.tenant ?? process.env.GRAPH_TENANT ?? DEFAULT_TENANT

if (!clientId) {
  console.error('缺少 client id：设置环境变量 GRAPH_CLIENT_ID，或用 --client-id 传入。')
  process.exit(2)
}

if (!command) {
  console.error('用法：node scripts/graph-smoke.mjs <login|whoami|inbox|reply|sendmail> [参数]')
  process.exit(2)
}

// ---------------------------------------------------------------- helpers

async function failure(label, response) {
  const text = await response.text()
  throw new Error(`${label} 失败：HTTP ${response.status}\n${text.slice(0, 2000)}`)
}

function log(...args) {
  console.log(...args)
}

async function readTokenFile() {
  try {
    return JSON.parse(await readFile(TOKEN_FILE, 'utf8'))
  } catch {
    return undefined
  }
}

async function saveTokenFile(data) {
  await writeFile(TOKEN_FILE, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 })
}

/** 用 refresh_token 换 access_token；返回 { accessToken } 并把轮换后的 refresh_token 写回。 */
async function accessToken() {
  const cache = await readTokenFile()
  if (!cache?.refreshToken) {
    throw new Error('没有可用的 refresh token，请先运行：node scripts/graph-smoke.mjs login')
  }
  if (cache.clientId !== clientId) {
    throw new Error('缓存的 token 属于另一个 client id，请删掉 .graph-token.json 后重新 login。')
  }
  const response = await fetch(`${LOGIN}/${tenant}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      grant_type: 'refresh_token',
      refresh_token: cache.refreshToken,
      scope: SCOPES,
    }),
  })
  if (!response.ok) await failure('刷新 token', response)
  const payload = await response.json()
  if (payload.refresh_token) {
    await saveTokenFile({ ...cache, refreshToken: payload.refresh_token, savedAt: new Date().toISOString() })
  }
  return payload.access_token
}

/** 调用 Graph，返回解析后的 JSON（204 返回 null）。 */
async function graph(method, path, { token, body } = {}) {
  const headers = { authorization: `Bearer ${token}` }
  if (body !== undefined) headers['content-type'] = 'application/json'
  const response = await fetch(`${GRAPH}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!response.ok) await failure(`${method} ${path}`, response)
  if (response.status === 204) return null
  const text = await response.text()
  return text ? JSON.parse(text) : null
}

async function readFiles(files) {
  const attachments = []
  for (const file of files ?? []) {
    const bytes = await readFile(file)
    attachments.push({
      name: file.split('/').pop(),
      contentType: guessContentType(file),
      bytes,
    })
  }
  return attachments
}

function guessContentType(file) {
  const ext = file.toLowerCase().split('.').pop()
  const map = {
    txt: 'text/plain', log: 'text/plain', md: 'text/markdown',
    json: 'application/json', csv: 'text/csv',
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
    pdf: 'application/pdf', zip: 'application/zip',
  }
  return map[ext] ?? 'application/octet-stream'
}

async function graphAttachment({ token, draftId, file }) {
  const bytes = await readFile(file)
  await graph('POST', `/me/messages/${encodeURIComponent(draftId)}/attachments`, {
    token,
    body: {
      '@odata.type': '#microsoft.graph.fileAttachment',
      name: file.split('/').pop(),
      contentType: guessContentType(file),
      contentBytes: bytes.toString('base64'),
    },
  })
}

// ---------------------------------------------------------------- commands

/** 设备码登录：打印 code，等用户在浏览器授权，拿到并保存 refresh_token。 */
async function login() {
  const response = await fetch(`${LOGIN}/${tenant}/oauth2/v2.0/devicecode`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, scope: SCOPES }),
  })
  if (!response.ok) await failure('申请设备码', response)
  const device = await response.json()

  log('')
  log('  在浏览器打开：', device.verification_uri)
  log('  输入代码：    ', device.user_code)
  log('  申请的作用域：', SCOPES)
  log('  等待授权中……（本窗口保持打开）')
  log('')

  const deadline = Date.now() + (device.expires_in ?? 900) * 1000
  const interval = (device.interval ?? 5) * 1000
  let payload
  for (;;) {
    if (Date.now() > deadline) throw new Error('设备码已过期，请重新 login。')
    await new Promise(r => setTimeout(r, interval))
    const poll = await fetch(`${LOGIN}/${tenant}/oauth2/v2.0/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        device_code: device.device_code,
      }),
    })
    payload = await poll.json()
    if (payload.error === 'authorization_pending') continue
    if (payload.error === 'slow_down') {
      await new Promise(r => setTimeout(r, interval))
      continue
    }
    if (payload.error) throw new Error(`授权失败：${payload.error} ${payload.error_description ?? ''}`)
    break
  }

  if (!payload.refresh_token) {
    throw new Error('没有拿到 refresh_token（缺少 offline_access？）。')
  }
  await saveTokenFile({
    clientId,
    tenant,
    scopes: SCOPES,
    refreshToken: payload.refresh_token,
    savedAt: new Date().toISOString(),
  })
  log('  授权成功，refresh token 已写入 .graph-token.json')
  log('')
  await whoami(payload.access_token)
}

async function whoami(existingToken) {
  const token = existingToken ?? (await accessToken())
  const me = await graph('GET', '/me', { token })
  log(`已登录：${me.displayName} <${me.mail ?? me.userPrincipalName}>`)
  return me
}

async function inbox() {
  const token = await accessToken()
  const top = values.top ?? '10'
  const result = await graph(
    'GET',
    `/me/mailFolders/inbox/messages?$top=${top}` +
      '&$select=id,subject,from,receivedDateTime,internetMessageId,conversationId,hasAttachments',
    { token },
  )
  const rows = result.value ?? []
  log(`INBOX 最近 ${rows.length} 封：`)
  for (const [index, message] of rows.entries()) {
    const from = message.from?.emailAddress?.address ?? '?'
    const attach = message.hasAttachments ? ' [附件]' : ''
    log(`  ${index + 1}. [${message.receivedDateTime}] ${from}${attach}`)
    log(`     主题：${message.subject ?? '(无主题)'}`)
    log(`     id：${message.id}`)
  }
  if (rows.length === 0) log('  （收件箱是空的）')
  return rows
}

/** 对指定来信做「草稿 → 改主题 → 加附件 → 发送」，完整复现回信链路。 */
async function reply() {
  const messageId = values.id
  const body = values.body ?? '这是一封来自 graph-smoke 的测试回信。'
  if (!messageId) throw new Error('reply 需要 --id <messageId>（先跑 inbox 拿 id）。')

  const token = await accessToken()
  const draft = await graph('POST', `/me/messages/${encodeURIComponent(messageId)}/createReply`, {
    token,
    body: {},
  })
  log(`已创建回复草稿：${draft.id}`)
  log(`原会话 id：${draft.conversationId}`)
  log(`自动主题：${draft.subject}`)

  // 模拟插件的「主题标记」：在 Re: 后面加 [dsh-xxxxxxxx]。
  const tag = '[dsh-smoke01]'
  const subject = draft.subject?.includes(tag) ? draft.subject : `${draft.subject ?? ''} ${tag}`.trim()
  if (subject !== draft.subject) {
    await graph('PATCH', `/me/messages/${encodeURIComponent(draft.id)}`, {
      token,
      body: { subject },
    })
    log(`已改主题：${subject}`)
  }

  if (values.attach?.length) {
    for (const file of values.attach) {
      await graphAttachment({ token, draftId: draft.id, file })
      log(`已加附件：${file}`)
    }
  }

  await graph('PATCH', `/me/messages/${encodeURIComponent(draft.id)}`, {
    token,
    body: { body: { contentType: 'Text', content: body } },
  })
  await graph('POST', `/me/messages/${encodeURIComponent(draft.id)}/send`, { token })
  log('回信已发送。去邮件客户端确认它和来信在同一会话串里。')
  log('（如果不在同串，说明线程维护有问题，需要回退到手拼 In-Reply-To/References。）')
}

/** 全新发一封信（验证发信权限与附件）。 */
async function sendmail() {
  const to = values.to
  if (!to) throw new Error('sendmail 需要 --to <address>。')
  const token = await accessToken()
  const attachments = await readFiles(values.attach)
  const message = {
    subject: values.subject ?? 'graph-smoke 测试信',
    body: { contentType: 'Text', content: values.body ?? 'hello from graph-smoke' },
    toRecipients: [{ emailAddress: { address: to } }],
    attachments: attachments.map(a => ({
      '@odata.type': '#microsoft.graph.fileAttachment',
      name: a.name,
      contentType: a.contentType,
      contentBytes: a.bytes.toString('base64'),
    })),
  }
  await graph('POST', '/me/sendMail', { token, body: { message, saveToSentItems: true } })
  log(`已发送到 ${to}（附件 ${attachments.length} 个）。`)
}

// ---------------------------------------------------------------- main

try {
  switch (command) {
    case 'login': await login(); break
    case 'whoami': await whoami(); break
    case 'inbox': await inbox(); break
    case 'reply': await reply(); break
    case 'sendmail': await sendmail(); break
    default:
      console.error(`未知命令：${command}`)
      process.exit(2)
  }
} catch (error) {
  console.error('\n出错了：')
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
}
