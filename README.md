# dsh-mail-chat

把**邮件**变成 DeepSeek Harness（DSH）的会话通道。

- 白名单发件人的邮件到达 → 自动新建一个 DSH 会话，正文作为用户消息投递进去；
- 在邮件客户端里**回复那封回信** → 追加到同一个会话（靠 `In-Reply-To` / `References` + 主题里的 `[dsh-xxxxxxxx]` 标记路由）；
- 每个回合结束 → 把最终回答自动回信给你；回合报错 → 回「摘要正文 + 完整日志附件」；
- 回信按 Markdown 渲染成 HTML 备选部分（同时保留纯文本），标题/列表/代码块/表格在邮件客户端里可直接阅读；
- 会话同时出现在 DSH 桌面端侧栏的「邮件会话」项目里，可以随时打开手动接管；
- 邮件里的附件不自动下载，agent 需要时调用 `mail_attachment` 工具按需拉进工作区。

```
你的邮箱 ──▶ 专用 QQ 邮箱 ──IMAP/SMTP──▶ dsh-mail-chat bundle ──▶ DSH 会话
                                            │
                                            └─▶ 回合结束/报错 ──▶ 回信
```

## 状态（v0.4.4）

> DSH 版本：面向 **0.3.0-rc.3**（工具可见性使用 `AgentToolRegistry`；`package.json` 的 peerDependencies 声明了 `@deepseek-ai/dsh-tools`）。

| 阶段 | 内容 | 状态 |
| --- | --- | --- |
| M0 | 真实邮箱 → 建会话 → 回合回信（含登录、模型固定、侧栏可见） | ✅ 已验收 |
| M1 | 线程/游标持久化、白名单、错误邮件、`mail_attachment` 附件工具 | ✅ 已验收 |
| M2 | 失败重试、崩溃补偿、工具白名单、IMAP IDLE + 5s 轮询兜底 | ✅ 已验收 |
| M3 | 出站附件、Provider 抽象、邮件审批 | ✅ 已实现（多账号暂未做） |

## 快速开始

### 1. 准备邮箱（直接复用 mailcli 配置）

```bash
mailcli config preset qq          # 已配置过可跳过
mailcli config set user '<专用QQ邮箱地址>'
mailcli config set password '<授权码>'   # 网页端开启 IMAP/SMTP 后生成的授权码，不是登录密码
mailcli config set from_addr '<专用QQ邮箱地址>'
mailcli test --all
```

凭据只存在 `~/.mailcli.json`（0600），插件运行时读取，不写进 yml、不写日志。

### 2. 安装插件

npm 包名为 `@wjj-8283/dsh-mail-chat`（[npm 页面](https://www.npmjs.com/package/@wjj-8283/dsh-mail-chat)），下面两种方式任选其一。

#### 方式一：从 npm 用命令行安装

先**完全退出 DSH 桌面端**，再执行：

```bash
dsh plugin --profile desktop add @wjj-8283/dsh-mail-chat@0.4.4
```

刚发布的版本在 24 小时内可能被 pnpm 的 `minimumReleaseAge` 跳过，所以首次安装建议像上面这样带上明确版本号；以后升级把 `@0.4.4` 换成新版本即可。
命令会从 npm registry 下载插件、安装到 `desktop` profile，并自动把它加入 profile 的 bundle 列表。
装完重新打开 DSH。

#### 方式二：在 DSH GUI 里安装

1. 打开 DSH，在左侧栏点击 **插件**；
2. 点击 **添加插件**，在包名输入框填写 `@wjj-8283/dsh-mail-chat@0.4.4`（对话框接受 `包名@版本`）；
3. 按需选择 **安装源**（npm 官方源或中国大陆镜像源），点击 **安装**；
4. 安装完成后点击 **立即启用**；如果已关闭对话框，也可以在 **已安装插件** 里找到它并打开开关；
5. 重启 DSH 桌面端，打开 **设置 → 邮件会话** 完成邮箱配置。

本地开发时也可以在 **添加插件** 中填本地目录的绝对路径；发布前的调试安装见下文「本地 profile 真机联调」。

### 3. 配置

`cordis.patch.yml` 里的字段：

| 字段 | 说明 |
| --- | --- |
| `mailcliConfig` | 邮箱配置文件，默认 `~/.mailcli.json` |
| `pollSeconds` | 轮询间隔，默认 15 |
| `useAllowlist` | 是否启用发件人白名单，默认 `true`；设为 `false` 则接受所有发件人（仅建议专用邮箱测试用） |
| `allowlist` | 白名单开启时允许的地址；`['*']` 表示全部放行 |
| `workspaceRoot` / `workspaceTitle` | 邮件会话的工作目录与侧栏项目名 |
| `model` | 固定模型（不可用时回退默认） |
| `reply.renderMarkdown` | 回信按 Markdown 渲染 HTML 备选部分，默认 `true`；`false` 只发纯文本 |
| `stateFile` / `threadStateFile` | 游标与线程映射的持久化位置 |
| `debugLog` | 文件日志位置 |
| `maxAttachmentMB` | 入站/出站附件单文件上限 |
| `outbound.enabled` | 是否允许 agent 用 `mail_attach` 发附件，默认 `true` |
| `outbound.maxFiles` | 单封回信最多附件数，默认 `5` |
| `approvalMail.enabled` | 是否启用邮件审批，默认 `true`（关闭则审批留在 GUI） |
| `approvalMail.timeoutSeconds` | 审批等待超时，默认 `300`；超时按拒绝处理 |
| `mailTools.enabled` | 是否启用邮件会话的工具白名单，默认 `true`；`false` 则邮件会话可用全部工具（风险更高） |
| `mailTools.allow` | 白名单开启时允许的工具名列表 |

改完配置重启 DSH 生效。

## 设置界面

安装并重启 DSH 后，打开 **设置 → 邮件会话**：

- **收件与白名单**：白名单开关/列表、黑名单、主题前缀、收件箱文件夹、轮询间隔、IDLE 开关、启动补处理、来信正文字符上限、重置游标；
- **默认工作区**：选择已有工作区或手填目录/侧栏项目名，决定之后新建邮件会话的 cwd；
- **邮箱账号 / Provider**：复用 mailcli 配置或自定义 IMAP/SMTP（主机/端口/SSL/发件人/收件箱/授权码），授权码存 DSH 凭据；
- **工具与附件**：工具白名单开关/列表、邮件审批开关/超时、出站附件开关/数量上限、附件大小上限；
- **回信行为**：回信字符上限、最小回信间隔、页脚（会话信息/自定义模板/隐藏）、是否引用原文、Markdown 渲染（HTML 回信）开关、空回答兜底；
- **模型与提示词**：provider/model、reasoning effort、模型回退开关、只对邮件会话生效的附加系统提示词；
- **失败通知与日志**：错误邮件开关、日志级别、日志轮转大小；
- **运行状态**：邮箱、Provider、IMAP 连接、文件夹、已处理 uid、会话映射、待回信数、今日统计；
- **最近邮件**：最近 30 条处理记录，可重新处理；
- **线程管理**：线程→会话映射，可解绑或解绑并归档；
- 「测试邮箱连接」「立即检查新邮件」「刷新最近/线程/日志」。

保存会写入当前 profile 的 patch 层（等价于手动编辑 `cordis.patch.yml`），随后插件自动重载配置。
Host 侧 API 显式声明 `auth: 'required'`，接入 DSH 宿主路由准入（要求已登录的 Peer；插件声明 `engines.dsh >=0.3.0-rc.3`），并额外只接受来自 127.0.0.1、带 `x-dsh-mail-chat: 1` 请求头的请求；浏览器里的其它页面无法调用。

## 排查

```bash
tail -50 ~/dsh-mail-workspace/_logs/plugin.log          # 插件日志
cat ~/dsh-mail-workspace/_state/mail-state.json         # 收信游标 + 已处理 Message-ID
cat ~/dsh-mail-workspace/_state/threads.json            # 邮件线程 → 会话映射
ls ~/dsh-mail-workspace/_attachments/                   # 按需下载的附件
ls ~/.dsh/sessions/--Users-*-dsh-mail-workspace--/      # 邮件会话的持久化日志
```

## 开发与测试

| 文件 | 用途 |
| --- | --- |
| [ARCHITECTURE.md](ARCHITECTURE.md) | 架构设计、DSH 集成点、决策记录、里程碑 |
| [PROVIDER_GUIDE.md](PROVIDER_GUIDE.md) | 新增邮箱/登录方式的 Provider 契约与清单 |
| `node scripts/markdown-test.mjs` | Markdown → HTML 邮件渲染与安全转义测试 |
| `node scripts/bridge-mock-test.mjs` | 会话桥全链路 mock 测试（不发真实邮件） |
| `node scripts/tool-visibility-test.mjs` | 邮件工具仅对邮件会话可见（AgentToolRegistry 迁移回归；假注册表 + 最小 ctx） |
| `node scripts/connector-mock-test.mjs` | Provider 驱动层测试（轮询/去重/游标持久化/转发） |
| `node scripts/web-routes-mock-test.mjs` | 设置页 Host API 测试（越权/字段白名单/连接测试） |
| `scripts/e2e-local-mail.mjs` | 真实协议端到端（GreenMail 内存 IMAP/SMTP）：收发/回信/附件/审批/指令/持久化 |
| `scripts/live-profile-test.mjs` | 独立 profile 真机联调：续聊/指令/模型切换/双向附件/设置 API |
| `scripts/live-content-check.mjs` | 真机内容级校验：正文/线程头/页脚/引用/附件字节/长回答截断/status 数值 |
| `python3 scripts/mail-smoke.py test\|inbox\|reply` | 真实邮箱 IMAP/SMTP 冒烟（零依赖） |
| `node scripts/graph-smoke.mjs` | Outlook/Graph 备用冒烟（暂缓，留档） |

```bash
npm test                              # 五套 mock：Markdown / 会话桥 / 工具可见性 / Provider 驱动 / 设置 API
npm run e2e                           # 真实 IMAP+SMTP 端到端（GreenMail，需 Java）
python3 scripts/mail-smoke.py inbox   # 用 ~/.mailcli.json 的真实连接
```

## 目录结构

```
index.js                    # Host plugin 入口：服务注入、启动、工具注册
lib/connector.js            # Provider 驱动层：轮询调度、游标/去重持久化、转发
lib/providers.js            # Provider 注册表（内置 + 外部 module 加载）
providers/imap-smtp/        # 第一版 Provider：QQ/163 等标准 IMAP+SMTP
lib/bridge.js               # 邮件 → 会话桥（路由、注入、回信、错误邮件、工具定义）
lib/markdown.js             # Markdown → HTML 邮件渲染器（零依赖、转义/协议白名单）
lib/web.js                  # 设置页 Host API（/mail-chat/*）
lib/helpers.js              # 与 DSH 运行时无关的白名单默认值 / 邮件适配器
lib/util.js · lib/log.js    # 工具函数 / 文件日志
client.js                   # 设置页（Client settings.section）
cordis.patch.yml            # 插件配置（bundle patch）
locale/ icon.svg docs/      # 插件管理器展示资源
scripts/                    # 冒烟 / mock / Graph 测试脚本
```

## 本地 profile 真机联调（可选，调插件本身时用）

不碰桌面端 profile，起一个独立 DSH web profile + 本地邮件服务器做端到端调试。

1. **启动 GreenMail**（首次需下载 jar，见 `.cache/`）：

```bash
java -Dgreenmail.setup.test.smtp -Dgreenmail.setup.test.imap \
  -Dgreenmail.users='bridge:pass@example.com,user:pass@example.com' \
  -Dgreenmail.users.login=email -Dgreenmail.hostname=127.0.0.1 \
  -jar .cache/greenmail-standalone-2.1.0.jar
```

2. **创建独立 profile**（从 shipped web 模板复制）：

```bash
dsh --profile mailtest --from-default-profile web --help
```

3. **安装插件并改配置**：
   - `~/.dsh/profiles/mailtest/package.json` 的 `dependencies` 加
     `"@wjj-8283/dsh-mail-chat": "link:/你的仓库绝对路径"`，`dsh.profile.bundles` 追加 `@wjj-8283/dsh-mail-chat`；
   - `~/.dsh/profiles/mailtest/cordis.patch.yml` 用
     [scripts/fixtures/mailtest-profile.patch.yml](scripts/fixtures/mailtest-profile.patch.yml) 作模板（替换绝对路径）；
   - 本地账号配置用 [scripts/fixtures/mailcli-greenmail.example.json](scripts/fixtures/mailcli-greenmail.example.json)，
     拷到 `.cache/mailcli-greenmail.json` 并让 `mailcliConfig` 指过去；
   - 执行 `dsh plugin --profile mailtest install`。

4. **启动并测试**：

```bash
dsh --profile mailtest --no-open --port 18765
# 启动日志会打印 http://127.0.0.1:18765/?token=...；当前 DSH Web 需要该 token 才能调用设置 API：
export MAIL_WEB_URL='http://127.0.0.1:18765/?token=...'
node scripts/live-profile-test.mjs        # 流程级：续聊/指令/模型切换/双向附件/设置 API
node scripts/live-content-check.mjs       # 内容级：正文/线程头/页脚/引用/附件字节/截断/Markdown HTML/status
MAIL_DUMP=1 node scripts/live-content-check.mjs   # 同时打印每封回信正文
```

模型切换默认使用 `opencode-go/deepseek-v4-pro`（当前 profile 默认 `opencode-go/deepseek-v4.1-flash`），可用 `MAIL_SWITCH_MODEL=provider/model` 覆盖；也可用 `MAIL_WEB_TOKEN` 代替 URL 里的 token。

5. **清理**：停掉 `dsh` 进程与 GreenMail；不再需要 profile 时可 `rm -rf ~/.dsh/profiles/mailtest`。
   联调只写 `~/dsh-mail-test-workspace`，不影响真实邮箱与桌面端状态。

## 后续计划

- **多账号**：配置升级为 `accounts` 数组，线程与状态按账号分区。
- **桌面系统通知**：回合完成/失败时发系统通知（当前只有邮件与日志）。
- **SPF/DKIM 校验**：白名单之外的域名级校验。

## 已知限制

- 只在 DSH 桌面端运行期间收信；App 关闭时邮件在服务器排队，下次启动继续。
- 白名单外的邮件直接忽略（不会回「未授权」）。
- 邮件审批等待期间该回合会阻塞（默认最长 300 秒），超时按拒绝处理；应用重启会取消所有未决审批。
- 附件按需下载依赖邮件还在邮箱里；被清理后工具会明确报错。
- 工作区 `~/dsh-mail-workspace` 是邮件会话的默认落点，agent 的权限应配合 `workspace-write` 使用。

## License

[MIT](LICENSE) © 2026 wjj-8283
