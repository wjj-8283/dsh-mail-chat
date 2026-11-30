# Changelog

本项目的所有重要变更记录在此。版本号遵循语义化版本：`MAJOR.MINOR.PATCH`。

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
