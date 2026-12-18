# Changelog

本项目的所有重要变更记录在此。版本号遵循语义化版本：`MAJOR.MINOR.PATCH`。

## [0.4.5] - 2026-12-18 — 显式接入 DSH 宿主路由准入

### 修复

- 设置页 Host 路由（`/mail-chat/*`）在 `webServer.register` 显式声明 `auth: 'required'`，由 DSH Connection 统一做来源与登录认证，未认证请求在进入 handler 前被拒绝；原有的回环地址 + `x-dsh-mail-chat` 自定义头检查保留为第二层保护。
- `package.json` 增加 `engines.dsh: ">=0.3.0-rc.3"`，与已有的 `AgentToolRegistry` 依赖一致，不支持路由准入的旧版 DSH 会在兼容性检查时被拒绝。

### 测试与文档

- `web-routes-mock-test` 增加对路由 `auth === 'required'` 与 `engines.dsh` 的断言；
- README 与 ARCHITECTURE 更新安全边界说明。

## [0.4.4] - 2026-12-17 — 适配 DSH 0.3.0-rc.3 工具可见性

### 修复

- **`mail_attachment` / `mail_attach` 在 DSH 0.3 上对所有会话可见**：`0.2.3-alpha.2` 起 `ctx.tools.register(tool, { when })` 移除了 `when` 条件，插件传入的谓词被静默忽略，两个邮件工具成了全局工具。
  现改用 `@deepseek-ai/dsh-tools/pipeline` 的 `AgentToolRegistry`：`ctx.tools.include(registry)` 挂载注册表，通过 `registry.set(agent, names)` 只给邮件会话的 Agent 添加工具；在 `agent/created`、`onAgentReady`、初始化完成后的 `ctx.agents.list()` 扫描以及线程解绑（`onMailSessionRemoved`）时同步可见性。
- `package.json` 增加 peerDependency `@deepseek-ai/dsh-tools: ^0.3.0-rc.3`（也是 linked 插件解析 DSH 包所需），插件版本 0.4.3 → 0.4.4。

### 测试与文档

- 把与 DSH 运行时无关的 `DEFAULT_MAIL_TOOLS` / `shouldGuardMailTools` / `createMailAdapter` 移到 `lib/helpers.js`，`index.js` 继续重新导出；`bridge-mock-test` 改为直接引用，纯 Node 的 mock 测试不再需要解析 DSH 包。
- 新增 `scripts/tool-visibility-test.mjs` 并接入 `npm test`：用假 `AgentToolRegistry` + 最小 ctx 回归验证「启动时已有/之后恢复的邮件会话可见两个邮件工具，非邮件会话不可见」，同时防止再次退回 `ctx.tools.register(tool, { when })`。
- `ARCHITECTURE.md` 的集成点表与 `mail_attachment` 说明更新为 `AgentToolRegistry` 方案。

## [0.4.3] - 2026-12-17 — Markdown → HTML 回信

### 新增

- 插件发送的邮件现在自动按 Markdown 渲染出 HTML 备选部分（同时保留纯文本），标题、列表、代码块、引用、表格、链接等可在邮件客户端直接阅读；
- 新增 `lib/markdown.js`：零依赖 Markdown → HTML 渲染器，全部使用内联样式；原始 HTML 一律转义，链接/图片仅允许 `http(s):` / `mailto:`；
- 新配置 `reply.renderMarkdown`（默认 `true`）：关闭后只发纯文本；设置页「回信行为」与 Host API 均支持切换；
- Provider 契约 `OutboundMessage` 增加可选 `html` 字段；`imap-smtp` 在存在 `html` 时发送 `text`+`html` 的 multipart/alternative（含附件的回信同样适用）。

### 测试与文档

- 新增 `scripts/markdown-test.mjs`（语法/嵌套列表/表格/转义/危险协议/邮件外壳），并接入 `npm test`；
- `bridge-mock-test` / `web-routes-mock-test` / `e2e-local-mail` 补充 HTML 回信、开关关闭与配置读写断言；
- `live-profile-test` / `live-content-check` 支持 DSH Web token 鉴权与当前模型（`MAIL_SWITCH_MODEL`），并新增真实 Markdown→HTML 回信、关闭开关校验；
- 独立 `mailtest` profile + GreenMail 真机实测：内容级 10 项、流程级 7 项全部通过（含组件 `text+html` 实收、Markdown 标签渲染、关闭开关后仅纯文本）；
- README、`ARCHITECTURE.md`、`PROVIDER_GUIDE.md`、`docs/DETAIL.md`、`cordis.patch.yml`、`scripts/fixtures/mailtest-profile.patch.yml` 同步更新。

## [0.4.2] - 2026-11-30 — 独立 profile 真机联调

### 新增

- `scripts/live-profile-test.mjs`：对**运行中的独立 DSH profile**（默认 127.0.0.1:18765）+ GreenMail 发真实邮件，验证续聊、指令、模型切换、入/出站附件、设置 API、审批等；
- `scripts/fixtures/mailcli-greenmail.example.json`：GreenMail 本地账号的 mailcli 配置模板；
- `scripts/fixtures/mailtest-profile.patch.yml`：`mailtest` profile 的插件/模型配置模板（含 opencode-go-chat 免费模型）；
- README 增加「本地 profile 真机联调」完整步骤。

### 验证记录（真机 profile）

在独立 `mailtest` profile（web 模板 + 本插件 + GreenMail + `opencode-go-chat/beam-free`，`hy4-flash-free` 已被上游废弃）上实测，并用 `scripts/live-content-check.mjs` 做**内容级**校验（正文、线程头、页脚、引用、附件字节、截断）：

- 邮件 → 建会话 → 真实模型回答 → 回信（线程头/页脚/模型名正确）：✅
- 回复回信 → 追加同一会话：✅
- `/status`、`/model`（切到 `beam-free` 后回答页脚生效）：✅
- 入站附件 `mail_attachment`、出站附件 `mail_attach`：✅
- 设置 API 读写与持久化：✅
- 重启 profile 后线程/游标持久化、续聊不新建会话：✅
- 白名单开启后陌生发件人被忽略（无回信、无新会话）：✅
- 审批：该 profile 未启用审批策略，未触发（属于配置差异，mock/真协议测试已覆盖 YES/NO 流程）。
- 错误邮件：真机验证中被上游废弃模型（`hy4-flash-free` 410 ModelDeprecated）真实触发，摘要正文 + `error-*.log` 附件、自定义页脚均正确。
- 内容级校验全部通过：精确回答、线程头/主题标记唯一、`/model` 后页脚模型跟随线程、出站附件字节、引用原文、自定义页脚占位符、长回答截断 + 全文 `.md`、`/status` 数值一致。

### 修复（真机内容校验发现）

- **`/model` 后回信页脚仍显示全局默认模型**：页脚改为读取线程级模型覆盖（`thread.model`）。
- **插件重载后出站附件队列丢失**：出站附件队列（path/name/size）随 `threads.json` 持久化，重载/重启后继续随回信发出。

## [0.4.1] - 2026-11-30 — 本地端到端测试

### 新增

- `scripts/e2e-local-mail.mjs`：用 **GreenMail**（内存版 IMAP/SMTP 服务器）跑真实协议端到端测试，覆盖
  收信/游标/附件下载、SMTP 发信与线程头、建会话与回合回信、回复追加、`/help /status /model /new /stop`、
  出站附件、长回答截断、错误邮件（摘要+日志附件）、邮件审批（YES token）、线程持久化（新实例续聊）。
- `package.json` 增加 `npm test`（三套 mock）与 `npm run e2e`（真实协议）；README 补充运行方式与依赖（Java + GreenMail jar，缓存于 `.cache/`，已 gitignore）。

### 说明

- E2E 首次运行会自动从 Maven Central 下载 GreenMail standalone jar；也可自行放置到 `.cache/greenmail-standalone-2.1.0.jar`。
- 测试使用 127.0.0.1 的 SMTP 3025 / IMAP 3143 与两个测试账号（`bridge@example.com` / `user@example.com`），运行前会清空测试邮箱。

## [0.4.0] - 2026-11-30 — Provider 设置接口 + 邮件指令

### 新增

- **Provider 设置接口**：设置页「邮箱账号 / Provider」可直接配置 IMAP/SMTP 主机、端口、SSL、发件人、收件箱文件夹与授权码；
  - 两种模式：复用 `mailcli` 配置，或自定义 IMAP/SMTP；
  - 授权码写入 DSH 凭据（`DSH_MAIL_CHAT_IMAP_PASSWORD`），不写进 yml、不回显、可单独清除；
  - Provider 支持从 Host 注入的内存凭据初始化，为多账号/更多 Provider 铺路；
  - 新增 `GET/POST /mail-chat/provider`、`POST /mail-chat/provider/clear-password`。
- **邮件指令集**：邮件正文第一行可直接发指令，不消耗模型轮次：
  - `/help` 帮助、`/status` 运行状态与今日统计；
  - `/new [第一句话]` 强制开新会话、`/model provider/model` 切换当前线程模型（`/model default` 恢复）、`/stop` 停止当前回合；
  - 未知指令回帮助；指令只对白名单地址生效。

### 说明

- 自定义账号若未配置授权码，插件启动会在日志里明确报错，设置页仍可打开补填；
- 自定义账号切换后由配置重载触发重新连接，无需手动重启；
- 指令邮件不注入会话正文，处理结果作为普通回信发出。

## [0.3.1] - 2026-11-30 — 默认工作区设置

### 新增

- 设置页新增「默认工作区」：可从已有 DSH 工作区下拉选择，也可手填目录（绝对路径或以 `~` 开头）与侧栏项目名；
- Host 新增 `GET /mail-chat/workspaces`，返回已注册工作区列表与当前默认工作区；
- 工作区路径非法（相对路径）时保存返回 400，不再静默接受。

### 说明

- 默认工作区只影响**之后新建**的邮件会话；已有线程与其会话 cwd 不变；
- 状态文件、日志路径仍按各自配置，不随工作区自动迁移。

## [0.3.0] - 2026-11-30 — 设置项扩展

设置页从「能改」升级为「基本覆盖日常调优」，并补了运维入口。

### 新增

- **收件策略**：收件箱文件夹、来信正文字符上限、发件人黑名单、新线程主题前缀。
- **回信行为**：回信字符上限、最小回信间隔、页脚三档（会话信息/自定义模板/隐藏）、是否引用来信原文、空回答兜底文案。
- **模型与提示词**：reasoning effort、模型不可用时是否回退默认、只对邮件会话生效的附加系统提示词。
- **失败通知与日志**：错误邮件开关、日志级别、日志轮转大小。
- **运维入口**：「立即检查新邮件」按钮、重置收信游标、今日统计（来信/回信/失败/平均回合耗时）。
- **最近邮件**：最近 30 条处理记录（时间/主题/结果），支持一键重新处理。
- **线程管理**：查看邮件线程→会话映射，解绑线程或解绑并归档会话。

### 变更

- 配置默认值整理进 `cordis.patch.yml` 并分组注释（`mailcliConfig`、`useIdle`、`mailbox`、`reply`、`model`、`agent`、`errorMail`、`log` 等）。
- `mail_attach` 加入默认工具白名单（此前会被工具守卫拦截）。

### 已知取舍

- 自定义 IMAP/SMTP 地址、发件人、认证码需要 Provider 设置接口抽象，暂不在本次范围（已列入后续计划）。
- 系统通知暂未接入，失败通知以邮件 + 日志为主。

## [0.2.0] - 2026-11-30 — 首个可用版本

邮件 ↔ DSH 会话通道，M0–M3 主线功能全部落地并通过真机验收。

### 新增

- **邮件收信 → DSH 会话**：白名单发件人的邮件自动新建会话，正文作为用户消息投递；主题即会话标题；会话出现在侧栏「邮件会话」项目。
- **回复即续聊**：回复回信通过 `In-Reply-To` / `References` + 主题 `[dsh-xxxxxxxx]` 标记路由回同一会话。
- **自动回信**：回合结束把最终回答回给发件人；失败时回「摘要正文 + 完整日志附件」。
- **线程/游标持久化**：重启后线程映射、收信游标、已处理 Message-ID 都不丢，不重复回信。
- **崩溃恢复**：回合中途退出 DSH，重启后按会话日志补发「因关闭被中断」；SMTP 发送失败按 2s/8s/30s 退避，仍失败进巡检队列。
- **邮件审批**：敏感操作的审批转成邮件 `YES <token>` / `NO <token>`（一次性、限时、绑定线程发件人），其它会话仍走 GUI。
- **附件双向**：
  - 入站：`mail_attachment` 工具按需把邮件附件拉进工作区；
  - 出站：`mail_attach` 工具把工作区文件排进下一封回信；长回答自动转 `.md` 附件。
- **两个安全开关**：`useAllowlist`（发件人白名单）、`mailTools.enabled`（工具白名单），默认都开。
- **工具白名单**：邮件会话在 `agent.ctx` 上挂 `tools.guard`，只放行文件/搜索/只读类工具与我方邮件工具。
- **设置界面**：设置 → 邮件会话，可改白名单、工具白名单、轮询、模型、审批开关/超时，查看运行状态、测试邮箱连接、看插件日志。
- **Provider 抽象**：收发拆进 `providers/imap-smtp`，`lib/connector.js` 驱动、`lib/providers.js` 注册表（内置 + 外部模块），旧配置向后兼容。
- **IMAP IDLE**：服务器支持时秒级触发；QQ 推送不可靠时以 5s 轮询兜底。

### 修复

- 未开启 IDLE 时 `mailbox.uidNext` 是本地缓存、永不更新导致漏信 → 改为每轮 `UID SEARCH`。
- 重启重复处理历史邮件/重复回信 → 游标与已处理 Message-ID 持久化。
- 新建邮件会话时工具白名单挂在 `threads.set()` 之前导致 guard 不生效。
- 退出时清空 pending 导致崩溃恢复失效 → 保留并同步落盘。
- 回信主题 `[dsh-*]` 标记随往返累加。
- `mail_attach` 漏加进默认工具白名单导致被 guard 拦截。

### 测试

- `scripts/bridge-mock-test.mjs`：会话桥全链路（路由/回信/错误邮件/审批/出站附件/持久化）。
- `scripts/connector-mock-test.mjs`：Provider 驱动层（轮询/过滤/去重/游标/转发）。
- `scripts/web-routes-mock-test.mjs`：设置页 Host API（越权/字段白名单/连接测试）。
- `scripts/mail-smoke.py` / `scripts/graph-smoke.mjs`：真实邮箱与 Outlook/Graph 备用冒烟。
