# MailProvider 开发指南

> 面向"再加一个邮箱"的人。目标：**新增一种邮箱/登录方式 = 新增一个 Provider 模块**，不碰主程序。
> 主程序（Router / SessionBridge / MailStore / 回信策略）只依赖本文定义的接口与归一化数据。

---

## 1. 分层与边界

```
┌──────────────────────── 主程序（核心，不随邮箱变化） ────────────────────────┐
│ MailConnector → Router → SessionBridge → MailStore → mail_attachment 工具    │
│ 只认 InboundEnvelope / InboundContent / OutboundMessage / ProviderError     │
└──────────────────────────────────▲───────────────────────────────────────────┘
                                   │ 接口
┌──────────────────────────────────┴───────────────────────────────────────────┐
│ Provider（每种邮箱一个实现）                                                  │
│ 登录/凭据刷新 · 拉新邮件 · 取正文 · 取附件 · 发信(含线程) · 游标语义           │
│ providers/imap-smtp（第一版）  providers/outlook-graph（暂缓）  <...>        │
└──────────────────────────────────────────────────────────────────────────────┘
```

**Provider 负责**：鉴权与 token 刷新、协议细节（Graph/IMAP/SMTP/API）、邮箱侧格式（MIME/HTML/附件）、游标推进、线程头或原生回复、限流重试策略。

**Provider 不负责**：白名单判定、线程映射到会话、会话创建/注入、回信文案、错误邮件拼装、DSH 服务访问。

---

## 2. 目录结构与加载

```
dsh-mail-chat/
  index.js                     # bundle 入口：apply(ctx, config)
  src/core/                    # MailConnector / Router / SessionBridge / MailStore
  providers/
    imap-smtp/                 # 第一版：QQ/163 授权码 + 标准 IMAP/SMTP（已实现）
      index.js                 # export default class implements MailProvider
      provider.json            # { id, version, configSchema, capabilities }
    outlook-graph/             # 暂缓：Graph API（调研与脚本保留）
      index.js
      provider.json
    _template/                 # 复制这个开始写新 Provider
      index.js
      provider.json
```

加载规则（在 `provider` 配置段）：

```yaml
provider:
  id: imap-smtp                        # 先找内置 providers/<id>
  module: '/abs/path/index.js'          # 可选：外部模块，优先级高于内置同名
  config: { ... }                       # 交给 Provider 自己校验
```

- 内置 Provider 从 bundle 内 `providers/<id>/index.js` 加载。
- 外部 Provider 从 `module` 加载，要求 `export default class`；`provider.json` 可省略，改由 `static meta` 提供。
- 加载失败 / `init` 失败 → 插件启动失败并打印明确诊断，**不静默降级**。
- 主程序对 Provider 模块只做 `import()` + `new` + 调接口，不读它的内部字段。

---

## 3. 接口（唯一契约）

```ts
export interface ProviderMeta {
  id: string                      // 'imap-smtp'
  version: string                 // Provider 自己的版本，便于排障
  contract: 1                     // 本文契约版本；主程序只接受 1
  capabilities: {
    idle: boolean                 // 支持实时推送（IMAP IDLE / Graph subscription）
    nativeReply: boolean          // 能否原生回复（自动维护邮件线程）
    attachments: boolean          // 能否按需取附件
    outboundAttachments: boolean  // 发送时能否带附件
  }
  configSchema?: object           // JSON Schema；主程序装前校验
}

export default class MyProvider implements MailProvider {
  static meta: ProviderMeta
  readonly id: string

  init(ctx: ProviderContext): Promise<void>
  poll(cursor: ProviderCursor | null): Promise<{ envelopes: InboundEnvelope[]; cursor: ProviderCursor }>
  fetchContent(envelope: InboundEnvelope): Promise<InboundContent>
  fetchAttachment(envelope: InboundEnvelope, attachmentId: string): Promise<FetchedAttachment>
  send(outbound: OutboundMessage): Promise<{ ref?: string }>
  dispose(): Promise<void>
}

export interface ProviderContext {
  config: unknown                    // 已按 configSchema 校验
  credentials: CredentialStore       // 读/写 refresh token、密码等
  logger: Logger
  signal: AbortSignal                // 插件卸载时 abort；长任务要响应
  now(): number                      // 便于测试注入时间
}

export interface ProviderCursor {
  // 完全由 Provider 定义的不透明 JSON；主程序只保存/回传
  [key: string]: unknown
}
```

### 3.1 归一化数据

```ts
export interface InboundEnvelope {
  /** Provider 内唯一且稳定的引用；附件/回复/去重都用它 */
  ref: string
  /** 用于去重的稳定键（internetMessageId 优先，否则 ref） */
  dedupeKey: string
  from: string
  to?: string[]
  subject: string
  receivedAt: string                  // ISO 8601
  thread?: {
    internetMessageId?: string
    inReplyTo?: string
    references?: string[]
    conversationId?: string
    /** Provider 若支持原生回复，给出回复时要用的目标（一般 = 本封信） */
    replyRef?: string
  }
  attachmentMeta: { id: string; name: string; contentType: string; size: number }[]
}

export interface InboundContent { text: string; html?: string }

export interface OutboundMessage {
  subject: string
  text: string
  /** 可选的 HTML 备选正文（主程序已按 Markdown 渲染并转义）；有则发 multipart/alternative */
  html?: string
  /** 线程目标；给了就优先用原生回复（capabilities.nativeReply） */
  replyTo?: InboundEnvelope
  references?: string[]
  messageId?: string
  attachments?: { name: string; contentType: string; bytes: Uint8Array }[]
}

export interface FetchedAttachment { name: string; contentType: string; bytes: Uint8Array }
```

### 3.2 错误语义

Provider 的所有失败都抛 `ProviderError`：

```ts
export class ProviderError extends Error {
  constructor(
    public code:
      | 'auth-expired'   // token 失效：不重试，通知用户重新授权
      | 'auth-failed'    // 配置错：不重试，告警
      | 'network'        // 可重试
      | 'rate-limited'   // 可重试，按 retryAfterMs
      | 'not-found'      // 邮件/附件没了：不重试
      | 'unsupported'    // 能力不支持：主程序降级
      | 'unknown',
    message: string,
    public options: { retryable: boolean; retryAfterMs?: number; details?: unknown } = { retryable: false },
  ) { super(message) }
}
```

主程序据 `code/retryable` 决定：退避重试 / 标记 auth-expired 并告警 / 回信说明 / 降级。

---

## 4. 生命周期与硬性要求

| 阶段 | 要求 |
| --- | --- |
| `init` | 读 config → 校验 → 用 `credentials` 取/刷新 token → 连通性自检（失败抛 `ProviderError`）。**不要**在这里拉全量邮件 |
| `poll(null)` | 冷启动：从"最近 N 天/N 封"开始，返回游标；不要回扫整个邮箱 |
| `poll(cursor)` | 只返回 **新**消息；重复返回同一封是允许的（主程序按 `dedupeKey` 去重） |
| `fetchContent` | 只在路由命中后调用；返回清理前的原始文本，引用历史剥离由 Provider 做（各邮箱引用格式不同） |
| `fetchAttachment` | 只在 `mail_attachment` 工具触发时调用；超限抛 `not-found` 或 `unsupported` |
| `send` | 必须保证线程正确（原生 reply 或 `In-Reply-To`/`References`）；`outbound.html` 存在时把 `text`+`html` 作为 multipart/alternative 发送；失败抛 `ProviderError` |
| `dispose` | 关闭连接、清理定时器/订阅；响应 `ctx.signal` |

其他硬性约定：

1. **不访问 DSH 服务**：Provider 只拿 `config/credentials/logger/signal/now`，不 import `@deepseek-ai/*` 运行时服务。
2. **不落盘到工作区**：附件字节返回给主程序，由主程序写到 `_attachments/`。
3. **不打印敏感信息**：日志里 token/正文脱敏（正文只记长度）。
4. **幂等**：`poll` 可重复；`send` 由主程序保证"每回合只调一次"，Provider 不必自己去重。
5. **可测试**：`now()`、`credentials`、HTTP 客户端都从 `ctx` 注入，便于 mock。

---

## 5. 新增一个邮箱：5 步

1. 复制 `providers/_template/` → `providers/<your-mailbox>/`，改 `provider.json`（id、capabilities、configSchema）。
2. 实现 `init`：登录/刷新 token；把长期凭据写入 `credentials`（key 用 `provider.id` 前缀）。
3. 实现 `poll/fetchContent/fetchAttachment`：先只做收，游标从"最近 7 天"开始。
4. 实现 `send`：先只做纯文本回信；能原生回复就用原生，否则手拼线程头。
5. 跑一致性测试（见 §7），然后在 yml 里把 `provider.id` 换掉即可上线，**不改一行核心代码**。

---

## 6. 模板骨架

```js
// providers/<id>/index.js
export default class MailProviderImpl {
  static meta = {
    id: 'my-mailbox',
    version: '0.0.1',
    contract: 1,
    capabilities: { idle: false, nativeReply: false, attachments: true, outboundAttachments: true },
    configSchema: {
      type: 'object',
      required: ['endpoint'],
      properties: { endpoint: { type: 'string' }, pollSeconds: { type: 'number', default: 25 } },
    },
  }

  async init(ctx) {
    this.ctx = ctx
    this.token = await ctx.credentials.get('my-mailbox-token')   // 或 device-code 流程
    if (!this.token) throw new ProviderError('auth-expired', '尚未授权', { retryable: false })
  }

  async poll(cursor) {
    const since = cursor?.since ?? new Date(Date.now() - 7 * 864e5).toISOString()
    try {
      const messages = await this.api.listInbox({ since })        // 只取头字段
      return {
        envelopes: messages.map(toEnvelope),
        cursor: { since: new Date().toISOString() },
      }
    } catch (e) { throw wrap(e) }
  }

  async fetchContent(envelope) { /* 取正文 + 剥离引用历史 */ }
  async fetchAttachment(envelope, id) { /* 按需取字节 */ }
  async send(outbound) { /* 原生回复优先，否则手拼线程头 */ }
  async dispose() { /* 关连接/取消订阅 */ }
}

function toEnvelope(m) {
  return {
    ref: String(m.id), dedupeKey: m.internetMessageId ?? String(m.id),
    from: m.from, subject: m.subject, receivedAt: m.receivedAt,
    thread: { internetMessageId: m.internetMessageId, conversationId: m.conversationId },
    attachmentMeta: (m.attachments ?? []).map(a => ({ id: a.id, name: a.name, contentType: a.contentType, size: a.size })),
  }
}
```

---

## 7. 一致性测试（每个 Provider 必过）

主程序提供 `mock-provider`（内存实现）与测试脚手架，Provider 只需替换成真实实现：

| # | 用例 | 期望 |
| --- | --- | --- |
| 1 | 冷启动 `poll(null)` | 返回最近 N 天邮件与可用游标 |
| 2 | 连续两次 `poll(cursor)` | 不重复产生"新"消息（或重复但 `dedupeKey` 一致） |
| 3 | 游标失效（注入过期游标） | Provider 自行重建，主程序无感 |
| 4 | `fetchContent` 含引用历史 | 返回文本已剥离引用 |
| 5 | 带附件邮件 | `attachmentMeta` 完整，未下载字节 |
| 6 | `fetchAttachment` 正常/超限/已删除 | 成功 / `unsupported` / `not-found` |
| 7 | `send` 回复一封来信 | 邮件客户端同串（原生或线程头） |
| 8 | `send` 带日志附件 | 附件可打开、大小正确 |
| 9 | token 过期 | `auth-expired`，重授权后恢复 |
| 10 | 网络超时/限流 | `network`/`rate-limited` + 退避后成功 |

> 有了 mock Provider，**不连真邮箱也能跑通整条链路**（收信→建会话→注入→turn/end→回信），这也是 M2 的回归基础。

---

## 8. 第一个实现：`imap-smtp`（QQ / 163）要点

| 环节 | 做法 |
| --- | --- |
| 准备 | QQ 邮箱网页端 → 设置 → 账户 → 开启 IMAP/SMTP 服务 → 生成**授权码**（不是登录密码）；直接复用 `~/.mailcli.json`（0600），Provider 读取，不复制进 yml |
| 登录 | IMAP/SMTP 都用授权码做密码，授权码存 `credentials`（不进 yml）；163/126 等要求登录后先发 IMAP `ID` 命令，否则报 "Unsafe Login" |
| 收信 | `imap.qq.com:993` TLS；`{uidValidity, uid}` 游标；默认 25s 轮询，IDLE 可选（QQ 可能限流） |
| 取头 | `BODY.PEEK[HEADER.FIELDS (FROM SUBJECT MESSAGE-ID IN-REPLY-TO REFERENCES DATE AUTO-SUBMITTED PRECEDENCE RETURN-PATH)]` —— 只拉头做路由 |
| 正文 | 命中后 `BODY.PEEK[]` + `mailparser`；text/plain 优先、HTML 转文本；剥离引用历史与签名 |
| 附件 | `mail_attachment` 触发时按 UID 重新 `BODY.PEEK[]` 解析 MIME part；邮件不移动不删除 |
| 发信 | `smtp.qq.com:465` SSL；自己拼 `In-Reply-To` / `References` / `Message-ID`（`make_msgid`），主题加 `[dsh-xxxxxxxx]`，带 `Auto-Submitted: auto-replied` |
| 游标 | UIDVALIDITY 变化时回扫最近 N 封，按 `Message-ID` 去重 |
| 注意 | `From` 必须是登录地址（QQ 强制）；高频自动发信有风控，回信间隔要限；测试时可先给收件人加白避免进垃圾箱 |

冒烟脚本：`scripts/mail-smoke.py`（零依赖，Python 标准库），用法见文件头。它验证的正是本 Provider 的链路：
`test`（登录）→ `inbox`（取头）→ `reply`（拼线程头 + 附件回信）→ 检查邮件客户端里是否同串。

### 8.1 后续可选：`outlook-graph`

调研结论（2026 年现状，已实测）：

- Outlook 个人账号 IMAP 禁用 basic auth，必须 OAuth2；新账号 **SMTP AUTH 在邮箱级被禁用**（XOAUTH2 也 535）。
- Graph `Mail.Send` 支持个人 MSA，但需要 OAuth2 应用注册；**纯个人账号没有 Entra 租户**，门户注册应用会报 `Selected user account does not exist in tenant 'Microsoft Services'`。要用已有租户（如 `*@*.onmicrosoft.com`）注册应用并开启公共客户端流。
- 发信链路：`createReply`（草稿）→ 可选改 subject → 有附件则上传 → `send`；scope 需 `Mail.ReadWrite Mail.Send offline_access`。
- 冒烟脚本：`scripts/graph-smoke.mjs`（设备码登录 → 读信 → 草稿回信带附件 → 发送）。

---

## 9. 版本与兼容

- `meta.contract` 是接口契约版本；主程序遇到不认识的版本直接拒绝启动，不猜。
- 新增可选字段不算破坏性变更；删改字段/语义必须升 `contract`。
- Provider 的 `config` 由自己的 `configSchema` 校验；主程序只透传，不做字段解释。
- 每个 Provider 在 `provider.json` 里写 `version`，错误邮件日志里会带上，便于排障。
