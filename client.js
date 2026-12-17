window.__ModuleLoader__.load({
  id: '@wjj-8283/dsh-mail-chat',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useState } = React

    // ---------------------------------------------------------------- i18n
    const DICT = {
      zh: {
        title: '邮件会话',
        subtitle: '把邮件变成 DSH 会话通道：邮件进来自动建会话，回合结束自动回信。',
        loading: '加载中…',
        loadFailed: '读取设置失败',
        retry: '重试',
        save: '保存设置',
        saving: '正在保存…',
        saved: '已保存，配置正在重载（页面稍后刷新状态）',
        saveFailed: '保存失败',
        test: '测试邮箱连接',
        testing: '正在连接…',
        testOk: '连接正常，收件箱 {n} 封，最大 uid {uid}',
        testFailed: '连接失败',
        check: '立即检查新邮件',
        checking: '检查中…',
        checkDone: '已检查，当前 uid {uid}',
        resetCursor: '重置收信游标',
        resetCursorDesc: '清空游标与去重表，下次按启动补处理重新扫描（排障用）。',
        resetDone: '游标已重置',
        accountTitle: '邮箱账号 / Provider',
        accountModeLabel: '账号来源',
        accountModeMailcli: '复用 mailcli 配置（~/.mailcli.json）',
        accountModeCustom: '自定义 IMAP/SMTP',
        accountUserLabel: '邮箱地址',
        accountFromLabel: '发件人地址（可选）',
        accountImapHost: 'IMAP 主机',
        accountImapPort: '端口',
        accountSmtpHost: 'SMTP 主机',
        accountSmtpPort: '端口',
        accountSecure: 'SSL/TLS',
        accountMailbox: '收件箱文件夹',
        accountPasswordLabel: '授权码 / 应用密码',
        accountPasswordHint: '只写入 DSH 凭据，保存后不再回显；留空表示保持不变。',
        accountPasswordConfigured: '授权码已配置',
        accountPasswordMissing: '授权码未配置',
        accountSave: '保存账号设置',
        accountSaved: '账号设置已保存，插件正在重载（若授权码有变会重新连接）',
        accountClearPassword: '清除授权码',
        accountCleared: '授权码已清除',
        accountSaveFailed: '保存账号设置失败',
        workspaceTitle: '默认工作区',
        workspaceDesc: '邮件会话的工作目录与侧栏项目名，只影响之后新建的会话。',
        workspaceExisting: '选择已有工作区',
        workspaceCustom: '自定义目录…',
        workspaceRootLabel: '工作区目录',
        workspaceRootDesc: '绝对路径或以 ~ 开头；首次使用会自动注册为侧栏项目。',
        workspaceProjectLabel: '侧栏项目名',
        workspaceProjectDesc: '新建会话时若目录未注册，用这个名字创建项目。',
        securityTitle: '收件与白名单',
        allowlistLabel: '发件人白名单',
        allowlistDesc: '开启后只接受下面的地址；关闭则接受所有发件人。',
        allowlistPlaceholder: '每行一个邮箱地址',
        blocklistLabel: '发件人黑名单',
        blocklistDesc: '即使命中白名单也忽略这些地址（每行一个）。',
        prefixLabel: '新线程主题前缀',
        prefixDesc: '非空时，只有主题以这些前缀开头的新邮件才会新建会话（回复不受影响）。每行一个。',
        mailboxLabel: '收件箱文件夹',
        mailboxDesc: 'IMAP 文件夹名，默认 INBOX；隔离更干净可用子文件夹。',
        pollLabel: '轮询间隔（秒）',
        pollDesc: 'IDLE 不可靠时的兜底轮询，1–300。',
        idleLabel: '启用 IMAP IDLE',
        idleDesc: '服务器支持时秒级收信；QQ 推送不稳定可关闭走纯轮询。',
        backlogLabel: '启动补处理（封）',
        backlogDesc: '首次启动补处理最近 N 封历史；已有游标时不生效。',
        bodyCharsLabel: '来信正文字符上限',
        bodyCharsDesc: '超过后截断，避免超长邮件撑爆上下文。',
        toolsTitle: '工具与附件',
        toolsLabel: '工具白名单',
        toolsDesc: '邮件会话只允许调用列表里的工具；关闭则可用全部工具（风险更高）。',
        toolsPlaceholder: '每行一个工具名，例如 bash',
        approvalLabel: '邮件审批',
        approvalDesc: '需要审批的操作回信请求 YES/NO <一次性 token>；关闭则交给 GUI。',
        approvalTimeoutLabel: '审批超时（秒）',
        approvalTimeoutDesc: '超时未回复按拒绝处理，30–3600。',
        outboundLabel: '允许出站附件',
        outboundDesc: 'agent 可用 mail_attach 把工作区文件附在下一封回信里。',
        outboundMaxLabel: '单封最多附件数',
        attachMBLabel: '附件大小上限（MB）',
        replyTitle: '回信行为',
        maxReplyCharsLabel: '回信字符上限',
        maxReplyCharsDesc: '超过后截断，全文自动作为 .md 附件。',
        minIntervalLabel: '最小回信间隔（秒）',
        minIntervalDesc: '同一线程两封回信之间的最小间隔，防止轰炸。',
        footerModeLabel: '回信页脚',
        footerModeSession: '会话信息（默认）',
        footerModeCustom: '自定义',
        footerModeNone: '不显示',
        footerTextLabel: '自定义页脚',
        footerTextDesc: '支持占位符 {session} / {turn} / {model}。',
        quoteLabel: '引用来信原文',
        quoteDesc: '回信里附上用户来信的 quoted 文本。',
        markdownLabel: 'Markdown 渲染（HTML 回信）',
        markdownDesc: '把回信正文按 Markdown 渲染成 HTML 备选部分，同时保留纯文本；关闭则只发纯文本。',
        emptyAnswerLabel: '空回答兜底文案',
        emptyAnswerDesc: '模型本轮没有输出文本时回什么。',
        modelTitle: '模型与提示词',
        modelProvider: 'Provider',
        modelName: '模型 id',
        effortLabel: '推理强度（可选）',
        effortDesc: '部分模型支持，例如 high；留空用适配器默认值。',
        fallbackLabel: '模型不可用时回退默认',
        fallbackDesc: '关闭后固定模型选择失败会直接报错，不再降级。',
        promptLabel: '附加系统提示词',
        promptDesc: '只对邮件会话生效，例如「回答尽量简洁、用中文」。',
        observeTitle: '失败通知与日志',
        errorMailLabel: '失败时发错误邮件',
        errorMailDesc: '关闭后执行失败只写日志，不打扰发件人。',
        logLevelLabel: '日志级别',
        logBytesLabel: '日志轮转大小（字节）',
        statsTitle: '今日统计',
        statMails: '来信',
        statReplies: '回信',
        statFailures: '失败',
        statAvg: '平均回合耗时',
        recentTitle: '最近邮件',
        recentRefresh: '刷新',
        recentReplay: '重新处理',
        recentEmpty: '还没有处理记录',
        threadTitle: '线程管理',
        threadRefresh: '刷新',
        threadUnbind: '解绑',
        threadArchive: '归档会话',
        threadEmpty: '还没有线程映射',
        threadConfirmArchive: '归档会同时把对应 DSH 会话移入归档，继续吗？',
        runtimeTitle: '运行状态',
        mailbox: '邮箱',
        providerField: 'Provider',
        imap: 'IMAP',
        connected: '已连接',
        disconnected: '未连接',
        folder: '文件夹',
        lastUid: '已处理到 uid',
        threads: '会话映射',
        pending: '待回信',
        workspace: '工作区',
        logTitle: '插件日志（最近 60 行）',
        refreshLog: '刷新日志',
        noConfigEditor: '当前 profile 不支持从界面写配置，请直接编辑 cordis.patch.yml。',
        outcomeCreated: '新建会话',
        outcomeAppended: '追加会话',
        outcomeReplayed: '重新处理',
        outcomeApproval: '审批',
        outcomeCommand: '指令',
        outcomeWhitelist: '白名单拦截',
        outcomeBlocklisted: '黑名单',
        outcomePrefix: '前缀不匹配',
        outcomeFailed: '失败',
      },
      en: {
        title: 'Mail chat',
        subtitle: 'Turn email into a DSH session channel: inbound mail starts a session, finished turns reply by mail.',
        loading: 'Loading…',
        loadFailed: 'Failed to load settings',
        retry: 'Retry',
        save: 'Save settings',
        saving: 'Saving…',
        saved: 'Saved. The plugin is reloading its config (state refreshes shortly).',
        saveFailed: 'Save failed',
        test: 'Test mailbox connection',
        testing: 'Connecting…',
        testOk: 'Connected. Inbox: {n} messages, max uid {uid}',
        testFailed: 'Connection failed',
        check: 'Check new mail now',
        checking: 'Checking…',
        checkDone: 'Checked. Current uid {uid}',
        resetCursor: 'Reset receive cursor',
        resetCursorDesc: 'Clears the cursor and dedupe table; the next poll re-initializes from the startup backlog.',
        resetDone: 'Cursor reset',
        accountTitle: 'Mailbox account / Provider',
        accountModeLabel: 'Credential source',
        accountModeMailcli: 'Reuse mailcli config (~/.mailcli.json)',
        accountModeCustom: 'Custom IMAP/SMTP',
        accountUserLabel: 'Mailbox address',
        accountFromLabel: 'From address (optional)',
        accountImapHost: 'IMAP host',
        accountImapPort: 'Port',
        accountSmtpHost: 'SMTP host',
        accountSmtpPort: 'Port',
        accountSecure: 'SSL/TLS',
        accountMailbox: 'Inbox folder',
        accountPasswordLabel: 'Auth code / app password',
        accountPasswordHint: 'Stored in DSH credentials only; never echoed back. Leave empty to keep the current one.',
        accountPasswordConfigured: 'Auth code configured',
        accountPasswordMissing: 'Auth code missing',
        accountSave: 'Save account',
        accountSaved: 'Account saved; the plugin is reloading (it reconnects when credentials change)',
        accountClearPassword: 'Clear auth code',
        accountCleared: 'Auth code cleared',
        accountSaveFailed: 'Saving account failed',
        workspaceTitle: 'Default workspace',
        workspaceDesc: 'Working directory and sidebar project for mail sessions; applies to sessions created afterwards.',
        workspaceExisting: 'Choose an existing workspace',
        workspaceCustom: 'Custom directory…',
        workspaceRootLabel: 'Workspace directory',
        workspaceRootDesc: 'Absolute path or starts with ~; it is registered as a sidebar project on first use.',
        workspaceProjectLabel: 'Sidebar project title',
        workspaceProjectDesc: 'Used when a new session creates the project for a directory that is not registered yet.',
        securityTitle: 'Receiving & allowlist',
        allowlistLabel: 'Sender allowlist',
        allowlistDesc: 'When on, only listed senders are accepted. When off, every sender is accepted.',
        allowlistPlaceholder: 'One email address per line',
        blocklistLabel: 'Sender blocklist',
        blocklistDesc: 'Ignore these addresses even when the allowlist matches (one per line).',
        prefixLabel: 'New-thread subject prefixes',
        prefixDesc: 'When set, a new session starts only when the subject begins with one of these prefixes (replies unaffected).',
        mailboxLabel: 'Inbox folder',
        mailboxDesc: 'IMAP folder name, INBOX by default; use a subfolder for tighter isolation.',
        pollLabel: 'Poll interval (seconds)',
        pollDesc: 'Fallback polling when IMAP IDLE is unreliable, 1–300.',
        idleLabel: 'Enable IMAP IDLE',
        idleDesc: 'Instant delivery when the server supports it; disable for pure polling.',
        backlogLabel: 'Startup backlog (messages)',
        backlogDesc: 'On first start, process the most recent N messages; ignored once a cursor exists.',
        bodyCharsLabel: 'Inbound body limit (chars)',
        bodyCharsDesc: 'Longer bodies are truncated to protect the context window.',
        toolsTitle: 'Tools & attachments',
        toolsLabel: 'Tool allowlist',
        toolsDesc: 'Mail sessions may call only the listed tools. When off, every tool is available (higher risk).',
        toolsPlaceholder: 'One tool name per line, e.g. bash',
        approvalLabel: 'Email approvals',
        approvalDesc: 'Approval requests ask by email with a one-time YES/NO token. When off, they stay in the GUI.',
        approvalTimeoutLabel: 'Approval timeout (seconds)',
        approvalTimeoutDesc: 'Unanswered requests are rejected after this delay, 30–3600.',
        outboundLabel: 'Allow outbound attachments',
        outboundDesc: 'The agent may queue workspace files for the next reply with mail_attach.',
        outboundMaxLabel: 'Max attachments per reply',
        attachMBLabel: 'Attachment size limit (MB)',
        replyTitle: 'Reply behavior',
        maxReplyCharsLabel: 'Reply character limit',
        maxReplyCharsDesc: 'Longer answers are truncated and the full text becomes a .md attachment.',
        minIntervalLabel: 'Minimum reply interval (seconds)',
        minIntervalDesc: 'Minimum gap between replies in one thread.',
        footerModeLabel: 'Reply footer',
        footerModeSession: 'Session info (default)',
        footerModeCustom: 'Custom',
        footerModeNone: 'Hidden',
        footerTextLabel: 'Custom footer',
        footerTextDesc: 'Supports {session} / {turn} / {model} placeholders.',
        quoteLabel: 'Quote original mail',
        quoteDesc: 'Include the inbound message text as a quoted block.',
        markdownLabel: 'Render Markdown (HTML reply)',
        markdownDesc: 'Render the reply as an HTML alternative alongside plain text. When off, replies are plain text only.',
        emptyAnswerLabel: 'Empty-answer fallback',
        emptyAnswerDesc: 'What to reply when the model produced no text.',
        modelTitle: 'Model & prompt',
        modelProvider: 'Provider',
        modelName: 'Model id',
        effortLabel: 'Reasoning effort (optional)',
        effortDesc: 'Adapter-defined value such as high; empty uses the adapter default.',
        fallbackLabel: 'Fall back to the default model',
        fallbackDesc: 'When off, a failed fixed-model selection is an error instead of a fallback.',
        promptLabel: 'Extra system prompt',
        promptDesc: 'Applies to mail sessions only, e.g. "answer briefly in Chinese".',
        observeTitle: 'Error mail & logging',
        errorMailLabel: 'Send an error mail on failure',
        errorMailDesc: 'When off, failures are only logged.',
        logLevelLabel: 'Log level',
        logBytesLabel: 'Log rotation size (bytes)',
        statsTitle: 'Today',
        statMails: 'Mails',
        statReplies: 'Replies',
        statFailures: 'Failures',
        statAvg: 'Avg turn',
        recentTitle: 'Recent mail',
        recentRefresh: 'Refresh',
        recentReplay: 'Replay',
        recentEmpty: 'No processed mail yet',
        threadTitle: 'Threads',
        threadRefresh: 'Refresh',
        threadUnbind: 'Unbind',
        threadArchive: 'Archive session',
        threadEmpty: 'No thread mappings yet',
        threadConfirmArchive: 'Archiving also moves the DSH session into the archive. Continue?',
        runtimeTitle: 'Runtime',
        mailbox: 'Mailbox',
        providerField: 'Provider',
        imap: 'IMAP',
        connected: 'connected',
        disconnected: 'disconnected',
        folder: 'Folder',
        lastUid: 'Last uid',
        threads: 'Thread mappings',
        pending: 'Pending replies',
        workspace: 'Workspace',
        logTitle: 'Plugin log (last 60 lines)',
        refreshLog: 'Refresh log',
        noConfigEditor: 'This profile cannot persist configuration from the UI; edit cordis.patch.yml instead.',
        outcomeCreated: 'Created',
        outcomeAppended: 'Appended',
        outcomeReplayed: 'Replayed',
        outcomeApproval: 'Approval',
        outcomeCommand: 'Command',
        outcomeWhitelist: 'Not allowlisted',
        outcomeBlocklisted: 'Blocklisted',
        outcomePrefix: 'Prefix mismatch',
        outcomeFailed: 'Failed',
      },
    }

    function detectLocale() {
      const lang = String(globalThis.navigator?.language ?? 'zh').toLowerCase()
      return lang.startsWith('zh') ? 'zh' : 'en'
    }

    function makeT(locale) {
      return (key, vars) => {
        const dict = DICT[locale] ?? DICT.zh
        let text = dict[key] ?? DICT.zh[key] ?? key
        for (const [name, value] of Object.entries(vars ?? {})) {
          text = text.split(`{${name}}`).join(String(value))
        }
        return text
      }
    }

    // ---------------------------------------------------------------- API
    function apiBase() {
      try {
        return new URL('mail-chat/', globalThis.document?.baseURI ?? '/')
      } catch {
        return new URL('/mail-chat/', 'http://localhost/')
      }
    }

    async function request(path, options = {}) {
      const response = await fetch(new URL(path, apiBase()), {
        ...options,
        headers: { 'x-dsh-mail-chat': '1', ...(options.headers ?? {}) },
      })
      const text = await response.text()
      let body
      try {
        body = text ? JSON.parse(text) : {}
      } catch {
        body = { error: text }
      }
      if (!response.ok) throw new Error(body?.error ?? `HTTP ${response.status}`)
      return body
    }

    const splitLines = value =>
      String(value ?? '')
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean)

    const formatTime = iso => {
      if (!iso) return '—'
      try {
        return new Date(iso).toLocaleString()
      } catch {
        return String(iso)
      }
    }

    // ---------------------------------------------------------------- styles
    const STYLE_ID = 'dsh-mail-chat-settings-style'
    const CSS = `
      .dsh-mail-chat-settings { display: flex; flex-direction: column; gap: 18px; padding: 4px 2px 24px; color: var(--dsw-alias-label-primary, #1f2329); font-size: 13px; line-height: 1.55; }
      .dsh-mail-chat-settings h2 { margin: 0; font-size: 15px; font-weight: 600; }
      .dsh-mail-chat-settings .mc-sub { color: var(--dsw-alias-label-secondary, #646a73); margin: 2px 0 0; }
      .dsh-mail-chat-settings .mc-card { border: 1px solid var(--dsw-alias-border-l2, #dfe2e8); border-radius: 10px; padding: 14px 16px; display: flex; flex-direction: column; gap: 12px; background: var(--dsw-alias-bg-layer-2, #fff); }
      .dsh-mail-chat-settings .mc-card-title { font-weight: 600; font-size: 13px; display: flex; align-items: center; justify-content: space-between; gap: 8px; }
      .dsh-mail-chat-settings .mc-row { display: flex; align-items: flex-start; gap: 10px; }
      .dsh-mail-chat-settings .mc-row-text { display: flex; flex-direction: column; gap: 2px; flex: 1; }
      .dsh-mail-chat-settings .mc-hint { color: var(--dsw-alias-label-tertiary, #8f959e); font-size: 12px; }
      .dsh-mail-chat-settings input[type="checkbox"] { margin-top: 3px; width: 15px; height: 15px; accent-color: var(--dsw-alias-label-primary, #1f2329); }
      .dsh-mail-chat-settings textarea, .dsh-mail-chat-settings input[type="text"], .dsh-mail-chat-settings input[type="number"], .dsh-mail-chat-settings select {
        width: 100%; box-sizing: border-box; padding: 7px 9px; border-radius: 8px; font: inherit;
        border: 1px solid var(--dsw-alias-border-l2, #dfe2e8); background: transparent; color: inherit;
      }
      .dsh-mail-chat-settings textarea { min-height: 70px; resize: vertical; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
      .dsh-mail-chat-settings textarea:disabled, .dsh-mail-chat-settings input:disabled, .dsh-mail-chat-settings select:disabled { opacity: .55; }
      .dsh-mail-chat-settings .mc-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
      .dsh-mail-chat-settings label.mc-field { display: flex; flex-direction: column; gap: 4px; }
      .dsh-mail-chat-settings .mc-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
      .dsh-mail-chat-settings button { font: inherit; padding: 6px 14px; border-radius: 8px; cursor: pointer; border: 1px solid var(--dsw-alias-border-l2, #dfe2e8); background: transparent; color: inherit; }
      .dsh-mail-chat-settings button.primary { border-color: transparent; background: var(--dsw-alias-label-primary, #1f2329); color: var(--dsw-alias-bg-layer-2, #fff); }
      .dsh-mail-chat-settings button.mini { padding: 3px 9px; font-size: 12px; }
      .dsh-mail-chat-settings button:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, rgba(31,35,41,.06)); }
      .dsh-mail-chat-settings button.primary:hover:not(:disabled) { opacity: .88; background: var(--dsw-alias-label-primary, #1f2329); }
      .dsh-mail-chat-settings button:disabled { opacity: .5; cursor: default; }
      .dsh-mail-chat-settings .mc-status-banner { border-radius: 8px; padding: 8px 10px; font-size: 12px; }
      .dsh-mail-chat-settings .mc-status-banner.error { color: var(--dsw-alias-state-error-primary, #d93026); border: 1px solid var(--dsw-alias-state-error-primary, #d93026); }
      .dsh-mail-chat-settings .mc-status-banner.ok { color: var(--dsw-alias-state-success-primary, #2ea121); border: 1px solid var(--dsw-alias-state-success-primary, #2ea121); }
      .dsh-mail-chat-settings .mc-runtime { display: grid; grid-template-columns: 130px 1fr; gap: 4px 12px; font-size: 12px; }
      .dsh-mail-chat-settings .mc-runtime dt { color: var(--dsw-alias-label-tertiary, #8f959e); }
      .dsh-mail-chat-settings .mc-runtime dd { margin: 0; word-break: break-all; }
      .dsh-mail-chat-settings .mc-stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; font-size: 12px; }
      .dsh-mail-chat-settings .mc-stat { border: 1px solid var(--dsw-alias-border-l2, #dfe2e8); border-radius: 8px; padding: 8px 10px; display: flex; flex-direction: column; gap: 2px; }
      .dsh-mail-chat-settings .mc-stat b { font-size: 16px; font-weight: 600; }
      .dsh-mail-chat-settings table.mc-table { width: 100%; border-collapse: collapse; font-size: 12px; }
      .dsh-mail-chat-settings table.mc-table th, .dsh-mail-chat-settings table.mc-table td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--dsw-alias-border-l2, #dfe2e8); vertical-align: top; }
      .dsh-mail-chat-settings table.mc-table th { color: var(--dsw-alias-label-tertiary, #8f959e); font-weight: 500; }
      .dsh-mail-chat-settings .mc-empty { color: var(--dsw-alias-label-tertiary, #8f959e); font-size: 12px; }
      .dsh-mail-chat-settings pre.mc-log { margin: 0; max-height: 220px; overflow: auto; padding: 10px; border-radius: 8px; background: var(--dsw-alias-bg-module-platform, rgba(31,35,41,.04)); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; line-height: 1.5; white-space: pre-wrap; }
    `

    function useStyles() {
      useEffect(() => {
        const doc = globalThis.document
        if (!doc) return undefined
        let node = doc.getElementById(STYLE_ID)
        if (!node) {
          node = doc.createElement('style')
          node.id = STYLE_ID
          node.textContent = CSS
          doc.head.appendChild(node)
        }
        return undefined
      }, [])
    }

    // ---------------------------------------------------------------- view helpers
    function Card({ title, action, children }) {
      return h('section', { className: 'mc-card' }, h('div', { className: 'mc-card-title' }, h('span', null, title), action ?? null), children)
    }

    function Toggle({ id, label, desc, checked, disabled, onChange }) {
      return h(
        'div',
        { className: 'mc-row' },
        h('input', { type: 'checkbox', id, checked: Boolean(checked), disabled, onChange: event => onChange(event.target.checked) }),
        h(
          'div',
          { className: 'mc-row-text' },
          h('label', { htmlFor: id }, label),
          desc ? h('span', { className: 'mc-hint' }, desc) : null,
        ),
      )
    }

    function Field({ label, desc, children }) {
      return h(
        'label',
        { className: 'mc-field' },
        h('span', null, label),
        children,
        desc ? h('span', { className: 'mc-hint' }, desc) : null,
      )
    }

    // ---------------------------------------------------------------- main component
    function MailChatSettings() {
      const locale = detectLocale()
      const t = useCallback((key, vars) => makeT(locale)(key, vars), [locale])
      useStyles()

      const [loading, setLoading] = useState(true)
      const [loadError, setLoadError] = useState('')
      const [state, setState] = useState(undefined)
      const [busy, setBusy] = useState('')
      const [notice, setNotice] = useState(undefined)
      const [form, setForm] = useState(undefined)
      const [logTail, setLogTail] = useState('')
      const [recent, setRecent] = useState([])
      const [threads, setThreads] = useState([])
      const [workspaces, setWorkspaces] = useState([])
      const [providerInfo, setProviderInfo] = useState(undefined)
      const [accountForm, setAccountForm] = useState(undefined)

      const load = useCallback(async () => {
        setLoading(true)
        setLoadError('')
        try {
          const [data, recentData, threadsData, workspaceData, providerData] = await Promise.all([
            request('state'),
            request('recent').catch(() => ({ recent: [] })),
            request('threads').catch(() => ({ threads: [] })),
            request('workspaces').catch(() => ({ workspaces: [] })),
            request('provider').catch(() => undefined),
          ])
          setState(data)
          setRecent(recentData.recent ?? [])
          setThreads(threadsData.threads ?? [])
          setWorkspaces(workspaceData.workspaces ?? [])
          if (providerData) {
            setProviderInfo(providerData)
            setAccountForm({
              mode: providerData.mode ?? 'mailcli',
              user: providerData.user ?? '',
              from: providerData.from ?? '',
              imapHost: providerData.imap?.host ?? '',
              imapPort: Number(providerData.imap?.port ?? 993),
              imapSecure: providerData.imap?.secure !== false,
              mailbox: providerData.imap?.mailbox ?? 'INBOX',
              smtpHost: providerData.smtp?.host ?? '',
              smtpPort: Number(providerData.smtp?.port ?? 465),
              smtpSecure: providerData.smtp?.secure !== false,
              password: '',
            })
          }
          const s = data.settings ?? {}
          setForm({
            useAllowlist: s.useAllowlist !== false,
            allowlistText: (s.allowlist ?? []).join('\n'),
            blocklistText: (s.blocklist ?? []).join('\n'),
            prefixText: (s.subjectPrefixes ?? []).join('\n'),
            mailbox: s.mailbox ?? 'INBOX',
            pollSeconds: Number(s.pollSeconds ?? 15),
            useIdle: s.useIdle !== false,
            startupBacklog: Number(s.startupBacklog ?? 0),
            maxBodyChars: Number(s.maxBodyChars ?? 80000),
            mailToolsEnabled: s.mailTools?.enabled !== false,
            mailToolsText: (s.mailTools?.allow ?? []).join('\n'),
            approvalEnabled: s.approvalMail?.enabled !== false,
            approvalTimeout: Number(s.approvalMail?.timeoutSeconds ?? 300),
            outboundEnabled: s.outbound?.enabled !== false,
            outboundMaxFiles: Number(s.outbound?.maxFiles ?? 5),
            maxAttachmentMB: Number(s.maxAttachmentMB ?? 10),
            maxReplyChars: Number(s.maxReplyChars ?? 80000),
            minReplyInterval: Number(s.reply?.minReplyIntervalSeconds ?? 10),
            footerMode: s.reply?.footerMode ?? 'session',
            footerText: s.reply?.footerText ?? '',
            quoteOriginal: s.reply?.quoteOriginal === true,
            renderMarkdown: s.reply?.renderMarkdown !== false,
            emptyAnswerText: s.reply?.emptyAnswerText ?? '',
            provider: s.model?.provider ?? '',
            model: s.model?.model ?? '',
            reasoningEffort: s.model?.reasoningEffort ?? '',
            fallbackToDefault: s.model?.fallbackToDefault !== false,
            systemPromptExtra: s.agent?.systemPromptExtra ?? '',
            errorMailEnabled: s.errorMail?.enabled !== false,
            logLevel: s.log?.level ?? 'info',
            logBytes: Number(s.log?.maxBytes ?? 2 * 1024 * 1024),
            workspaceRoot: s.workspaceRoot ?? '~/dsh-mail-workspace',
            workspaceProject: s.workspaceTitle ?? '邮件会话',
            workspacePick: '',
          })
        } catch (error) {
          setLoadError(error instanceof Error ? error.message : String(error))
        } finally {
          setLoading(false)
        }
      }, [])

      useEffect(() => {
        void load()
      }, [load])

      const patchForm = useCallback(patch => setForm(current => ({ ...current, ...patch })), [])
      const canWrite = state?.capabilities?.configEditor !== false
      const disabled = !canWrite || busy !== ''
      const runtime = state?.runtime ?? {}
      const stats = runtime.stats ?? {}

      const save = useCallback(async () => {
        if (!form) return
        setBusy('save')
        setNotice(undefined)
        try {
          await request('config', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              useAllowlist: form.useAllowlist,
              allowlist: splitLines(form.allowlistText),
              blocklist: splitLines(form.blocklistText),
              subjectPrefixes: splitLines(form.prefixText),
              mailbox: form.mailbox,
              pollSeconds: form.pollSeconds,
              useIdle: form.useIdle,
              startupBacklog: form.startupBacklog,
              maxBodyChars: form.maxBodyChars,
              mailTools: { enabled: form.mailToolsEnabled, allow: splitLines(form.mailToolsText) },
              approvalMail: { enabled: form.approvalEnabled, timeoutSeconds: form.approvalTimeout },
              outbound: { enabled: form.outboundEnabled, maxFiles: form.outboundMaxFiles },
              maxAttachmentMB: form.maxAttachmentMB,
              maxReplyChars: form.maxReplyChars,
              reply: {
                minReplyIntervalSeconds: form.minReplyInterval,
                footerMode: form.footerMode,
                footerText: form.footerText,
                quoteOriginal: form.quoteOriginal,
                renderMarkdown: form.renderMarkdown,
                emptyAnswerText: form.emptyAnswerText,
              },
              model: {
                provider: form.provider,
                model: form.model,
                reasoningEffort: form.reasoningEffort,
                fallbackToDefault: form.fallbackToDefault,
              },
              agent: { systemPromptExtra: form.systemPromptExtra },
              errorMail: { enabled: form.errorMailEnabled },
              log: { level: form.logLevel, maxBytes: form.logBytes },
              workspaceRoot: form.workspaceRoot,
              workspaceTitle: form.workspaceProject,
            }),
          })
          setNotice({ kind: 'ok', text: t('saved') })
          setTimeout(() => void load(), 1500)
        } catch (error) {
          setNotice({ kind: 'error', text: `${t('saveFailed')}：${error instanceof Error ? error.message : String(error)}` })
        } finally {
          setBusy('')
        }
      }, [form, load, t])

      const runAction = useCallback(
        async (name, path, body, okText) => {
          setBusy(name)
          setNotice(undefined)
          try {
            const data = await request(path, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(body ?? {}),
            })
            if (name === 'recent' && data.recent) setRecent(data.recent)
            if (name === 'threads' && data.threads) setThreads(data.threads)
            setNotice({ kind: 'ok', text: typeof okText === 'function' ? okText(data) : okText })
            if (name === 'check') setTimeout(() => void load(), 800)
          } catch (error) {
            setNotice({ kind: 'error', text: error instanceof Error ? error.message : String(error) })
          } finally {
            setBusy('')
          }
        },
        [load],
      )

      const patchAccount = useCallback(patch => setAccountForm(current => ({ ...current, ...patch })), [])

      const saveAccount = useCallback(async () => {
        if (!accountForm) return
        setBusy('account')
        setNotice(undefined)
        try {
          await request('provider', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              mode: accountForm.mode,
              user: accountForm.user,
              from: accountForm.from,
              imap: {
                host: accountForm.imapHost,
                port: accountForm.imapPort,
                secure: accountForm.imapSecure,
                mailbox: accountForm.mailbox,
              },
              smtp: { host: accountForm.smtpHost, port: accountForm.smtpPort, secure: accountForm.smtpSecure },
              ...(accountForm.password ? { password: accountForm.password } : {}),
            }),
          })
          setNotice({ kind: 'ok', text: t('accountSaved') })
          setTimeout(() => void load(), 1500)
        } catch (error) {
          setNotice({ kind: 'error', text: `${t('accountSaveFailed')}：${error instanceof Error ? error.message : String(error)}` })
        } finally {
          setBusy('')
        }
      }, [accountForm, load, t])

      const clearPassword = useCallback(async () => {
        setBusy('account')
        setNotice(undefined)
        try {
          await request('provider/clear-password', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{}',
          })
          setNotice({ kind: 'ok', text: t('accountCleared') })
          setTimeout(() => void load(), 800)
        } catch (error) {
          setNotice({ kind: 'error', text: error instanceof Error ? error.message : String(error) })
        } finally {
          setBusy('')
        }
      }, [load, t])

      const loadLog = useCallback(async () => {
        try {
          setLogTail((await request('log')).tail ?? '')
        } catch (error) {
          setLogTail(`（读取日志失败：${error instanceof Error ? error.message : String(error)}）`)
        }
      }, [])

      const outcomeLabel = useCallback(
        outcome => {
          const map = {
            created: t('outcomeCreated'),
            appended: t('outcomeAppended'),
            replayed: t('outcomeReplayed'),
            approval: t('outcomeApproval'),
            command: t('outcomeCommand'),
            'whitelist-blocked': t('outcomeWhitelist'),
            blocklisted: t('outcomeBlocklisted'),
            'prefix-skipped': t('outcomePrefix'),
            failed: t('outcomeFailed'),
          }
          return map[outcome] ?? outcome
        },
        [t],
      )

      if (loading && !form) {
        return h('div', { className: 'dsh-mail-chat-settings' }, h('p', { className: 'mc-sub' }, t('loading')))
      }
      if (loadError) {
        return h(
          'div',
          { className: 'dsh-mail-chat-settings' },
          h('p', { className: 'mc-sub' }, `${t('loadFailed')}：${loadError}`),
          h('div', { className: 'mc-actions' }, h('button', { type: 'button', onClick: () => void load() }, t('retry'))),
        )
      }

      return h(
        'div',
        { className: 'dsh-mail-chat-settings' },
        h('header', null, h('h2', null, t('title')), h('p', { className: 'mc-sub' }, t('subtitle'))),
        notice ? h('div', { className: `mc-status-banner ${notice.kind}` }, notice.text) : null,
        canWrite ? null : h('div', { className: 'mc-status-banner error' }, t('noConfigEditor')),

        // ---------------- 收件与白名单
        h(
          Card,
          { title: t('securityTitle') },
          h(Toggle, {
            id: 'mc-use-allowlist',
            label: t('allowlistLabel'),
            desc: t('allowlistDesc'),
            checked: form.useAllowlist,
            disabled,
            onChange: value => patchForm({ useAllowlist: value }),
          }),
          h('textarea', {
            value: form.allowlistText,
            placeholder: t('allowlistPlaceholder'),
            disabled: disabled || !form.useAllowlist,
            onChange: event => patchForm({ allowlistText: event.target.value }),
          }),
          h(Toggle, {
            id: 'mc-blocklist',
            label: t('blocklistLabel'),
            desc: t('blocklistDesc'),
            checked: splitLines(form.blocklistText).length > 0,
            disabled,
            onChange: value => patchForm({ blocklistText: value ? form.blocklistText : '' }),
          }),
          h('textarea', {
            value: form.blocklistText,
            placeholder: t('allowlistPlaceholder'),
            disabled,
            onChange: event => patchForm({ blocklistText: event.target.value }),
          }),
          h(Field, { label: t('prefixLabel'), desc: t('prefixDesc') },
            h('textarea', {
              value: form.prefixText,
              placeholder: '[DSH]',
              disabled,
              onChange: event => patchForm({ prefixText: event.target.value }),
            }),
          ),
          h(
            'div',
            { className: 'mc-grid' },
            h(Field, { label: t('mailboxLabel'), desc: t('mailboxDesc') },
              h('input', { type: 'text', value: form.mailbox, disabled, onChange: event => patchForm({ mailbox: event.target.value }) }),
            ),
            h(Field, { label: t('pollLabel'), desc: t('pollDesc') },
              h('input', { type: 'number', min: 1, max: 300, value: form.pollSeconds, disabled, onChange: event => patchForm({ pollSeconds: Number(event.target.value) }) }),
            ),
            h(Field, { label: t('backlogLabel'), desc: t('backlogDesc') },
              h('input', { type: 'number', min: 0, max: 50, value: form.startupBacklog, disabled, onChange: event => patchForm({ startupBacklog: Number(event.target.value) }) }),
            ),
            h(Field, { label: t('bodyCharsLabel'), desc: t('bodyCharsDesc') },
              h('input', { type: 'number', min: 1000, max: 500000, value: form.maxBodyChars, disabled, onChange: event => patchForm({ maxBodyChars: Number(event.target.value) }) }),
            ),
          ),
          h(Toggle, {
            id: 'mc-use-idle',
            label: t('idleLabel'),
            desc: t('idleDesc'),
            checked: form.useIdle,
            disabled,
            onChange: value => patchForm({ useIdle: value }),
          }),
          h(
            'div',
            { className: 'mc-actions' },
            h('button', { type: 'button', disabled: busy !== '', onClick: () => void runAction('reset', 'reset-cursor', {}, t('resetDone')) }, t('resetCursor')),
            h('span', { className: 'mc-hint' }, t('resetCursorDesc')),
          ),
        ),

        // ---------------- 默认工作区
        h(
          Card,
          { title: t('workspaceTitle') },
          h('p', { className: 'mc-hint' }, t('workspaceDesc')),
          h(
            'div',
            { className: 'mc-actions' },
            h(
              'select',
              {
                value: form.workspacePick,
                disabled,
                onChange: event => {
                  const picked = event.target.value
                  const workspace = workspaces.find(item => item.id === picked)
                  patchForm({
                    workspacePick: picked,
                    ...(workspace ? { workspaceRoot: workspace.path, workspaceProject: workspace.title || form.workspaceProject } : {}),
                  })
                },
              },
              h('option', { value: '' }, t('workspaceExisting')),
              workspaces.map(workspace => h('option', { key: workspace.id, value: workspace.id }, `${workspace.title} · ${workspace.path}`)),
              h('option', { value: '__custom__' }, t('workspaceCustom')),
            ),
          ),
          h(
            'div',
            { className: 'mc-grid' },
            h(Field, { label: t('workspaceRootLabel'), desc: t('workspaceRootDesc') },
              h('input', { type: 'text', value: form.workspaceRoot, disabled, onChange: event => patchForm({ workspaceRoot: event.target.value }) }),
            ),
            h(Field, { label: t('workspaceProjectLabel'), desc: t('workspaceProjectDesc') },
              h('input', { type: 'text', value: form.workspaceProject, disabled, onChange: event => patchForm({ workspaceProject: event.target.value }) }),
            ),
          ),
        ),

        // ---------------- 邮箱账号 / Provider
        accountForm
          ? h(
              Card,
              { title: t('accountTitle') },
              h(Field, { label: t('accountModeLabel') },
                h(
                  'select',
                  { value: accountForm.mode, disabled, onChange: event => patchAccount({ mode: event.target.value }) },
                  h('option', { value: 'mailcli' }, t('accountModeMailcli')),
                  h('option', { value: 'custom' }, t('accountModeCustom')),
                ),
              ),
              accountForm.mode === 'custom'
                ? h(
                    React.Fragment,
                    null,
                    h(
                      'div',
                      { className: 'mc-grid' },
                      h(Field, { label: t('accountUserLabel') },
                        h('input', { type: 'text', value: accountForm.user, disabled, onChange: event => patchAccount({ user: event.target.value }) }),
                      ),
                      h(Field, { label: t('accountFromLabel') },
                        h('input', { type: 'text', value: accountForm.from, disabled, onChange: event => patchAccount({ from: event.target.value }) }),
                      ),
                      h(Field, { label: t('accountImapHost') },
                        h('input', { type: 'text', value: accountForm.imapHost, disabled, onChange: event => patchAccount({ imapHost: event.target.value }) }),
                      ),
                      h(Field, { label: t('accountImapPort') },
                        h('input', { type: 'number', min: 1, max: 65535, value: accountForm.imapPort, disabled, onChange: event => patchAccount({ imapPort: Number(event.target.value) }) }),
                      ),
                      h(Field, { label: t('accountSmtpHost') },
                        h('input', { type: 'text', value: accountForm.smtpHost, disabled, onChange: event => patchAccount({ smtpHost: event.target.value }) }),
                      ),
                      h(Field, { label: t('accountSmtpPort') },
                        h('input', { type: 'number', min: 1, max: 65535, value: accountForm.smtpPort, disabled, onChange: event => patchAccount({ smtpPort: Number(event.target.value) }) }),
                      ),
                      h(Field, { label: t('accountMailbox') },
                        h('input', { type: 'text', value: accountForm.mailbox, disabled, onChange: event => patchAccount({ mailbox: event.target.value }) }),
                      ),
                    ),
                    h(
                      'div',
                      { className: 'mc-row' },
                      h('input', { type: 'checkbox', id: 'mc-imap-secure', checked: accountForm.imapSecure, disabled, onChange: event => patchAccount({ imapSecure: event.target.checked }) }),
                      h('label', { htmlFor: 'mc-imap-secure' }, `IMAP ${t('accountSecure')}`),
                      h('input', { type: 'checkbox', id: 'mc-smtp-secure', checked: accountForm.smtpSecure, disabled, onChange: event => patchAccount({ smtpSecure: event.target.checked }) }),
                      h('label', { htmlFor: 'mc-smtp-secure' }, `SMTP ${t('accountSecure')}`),
                    ),
                    h(Field, { label: t('accountPasswordLabel'), desc: t('accountPasswordHint') },
                      h('input', {
                        type: 'password',
                        value: accountForm.password,
                        disabled,
                        placeholder: providerInfo?.passwordConfigured ? t('accountPasswordConfigured') : t('accountPasswordMissing'),
                        onChange: event => patchAccount({ password: event.target.value }),
                      }),
                    ),
                  )
                : h('p', { className: 'mc-hint' }, providerInfo?.mailcliConfig ?? '~/.mailcli.json'),
              h(
                'div',
                { className: 'mc-actions' },
                h('button', { type: 'button', className: 'primary', disabled, onClick: () => void saveAccount() }, busy === 'account' ? t('saving') : t('accountSave')),
                accountForm.mode === 'custom'
                  ? h('button', { type: 'button', disabled: busy !== '', onClick: () => void clearPassword() }, t('accountClearPassword'))
                  : null,
                h('span', { className: 'mc-hint' }, providerInfo?.passwordConfigured ? t('accountPasswordConfigured') : t('accountPasswordMissing')),
              ),
            )
          : null,

        // ---------------- 工具与附件
        h(
          Card,
          { title: t('toolsTitle') },
          h(Toggle, {
            id: 'mc-mail-tools',
            label: t('toolsLabel'),
            desc: t('toolsDesc'),
            checked: form.mailToolsEnabled,
            disabled,
            onChange: value => patchForm({ mailToolsEnabled: value }),
          }),
          h('textarea', {
            value: form.mailToolsText,
            placeholder: t('toolsPlaceholder'),
            disabled: disabled || !form.mailToolsEnabled,
            onChange: event => patchForm({ mailToolsText: event.target.value }),
          }),
          h(Toggle, {
            id: 'mc-approval-mail',
            label: t('approvalLabel'),
            desc: t('approvalDesc'),
            checked: form.approvalEnabled,
            disabled,
            onChange: value => patchForm({ approvalEnabled: value }),
          }),
          h(
            'div',
            { className: 'mc-grid' },
            h(Field, { label: t('approvalTimeoutLabel'), desc: t('approvalTimeoutDesc') },
              h('input', { type: 'number', min: 30, max: 3600, value: form.approvalTimeout, disabled: disabled || !form.approvalEnabled, onChange: event => patchForm({ approvalTimeout: Number(event.target.value) }) }),
            ),
            h(Field, { label: t('attachMBLabel') },
              h('input', { type: 'number', min: 1, max: 50, value: form.maxAttachmentMB, disabled, onChange: event => patchForm({ maxAttachmentMB: Number(event.target.value) }) }),
            ),
          ),
          h(Toggle, {
            id: 'mc-outbound',
            label: t('outboundLabel'),
            desc: t('outboundDesc'),
            checked: form.outboundEnabled,
            disabled,
            onChange: value => patchForm({ outboundEnabled: value }),
          }),
          h(Field, { label: t('outboundMaxLabel') },
            h('input', { type: 'number', min: 1, max: 20, value: form.outboundMaxFiles, disabled: disabled || !form.outboundEnabled, onChange: event => patchForm({ outboundMaxFiles: Number(event.target.value) }) }),
          ),
        ),

        // ---------------- 回信行为
        h(
          Card,
          { title: t('replyTitle') },
          h(
            'div',
            { className: 'mc-grid' },
            h(Field, { label: t('maxReplyCharsLabel'), desc: t('maxReplyCharsDesc') },
              h('input', { type: 'number', min: 500, max: 500000, value: form.maxReplyChars, disabled, onChange: event => patchForm({ maxReplyChars: Number(event.target.value) }) }),
            ),
            h(Field, { label: t('minIntervalLabel'), desc: t('minIntervalDesc') },
              h('input', { type: 'number', min: 0, max: 600, value: form.minReplyInterval, disabled, onChange: event => patchForm({ minReplyInterval: Number(event.target.value) }) }),
            ),
          ),
          h(Field, { label: t('footerModeLabel') },
            h(
              'select',
              { value: form.footerMode, disabled, onChange: event => patchForm({ footerMode: event.target.value }) },
              h('option', { value: 'session' }, t('footerModeSession')),
              h('option', { value: 'custom' }, t('footerModeCustom')),
              h('option', { value: 'none' }, t('footerModeNone')),
            ),
          ),
          form.footerMode === 'custom'
            ? h(Field, { label: t('footerTextLabel'), desc: t('footerTextDesc') },
                h('textarea', {
                  value: form.footerText,
                  placeholder: '— 由 dsh-mail-chat 回复 · 会话 {session}',
                  disabled,
                  onChange: event => patchForm({ footerText: event.target.value }),
                }),
              )
            : null,
          h(Toggle, {
            id: 'mc-quote',
            label: t('quoteLabel'),
            desc: t('quoteDesc'),
            checked: form.quoteOriginal,
            disabled,
            onChange: value => patchForm({ quoteOriginal: value }),
          }),
          h(Toggle, {
            id: 'mc-markdown',
            label: t('markdownLabel'),
            desc: t('markdownDesc'),
            checked: form.renderMarkdown,
            disabled,
            onChange: value => patchForm({ renderMarkdown: value }),
          }),
          h(Field, { label: t('emptyAnswerLabel'), desc: t('emptyAnswerDesc') },
            h('input', { type: 'text', value: form.emptyAnswerText, disabled, onChange: event => patchForm({ emptyAnswerText: event.target.value }) }),
          ),
        ),

        // ---------------- 模型与提示词
        h(
          Card,
          { title: t('modelTitle') },
          h(
            'div',
            { className: 'mc-grid' },
            h(Field, { label: t('modelProvider') },
              h('input', { type: 'text', value: form.provider, disabled, onChange: event => patchForm({ provider: event.target.value }) }),
            ),
            h(Field, { label: t('modelName') },
              h('input', { type: 'text', value: form.model, disabled, onChange: event => patchForm({ model: event.target.value }) }),
            ),
            h(Field, { label: t('effortLabel'), desc: t('effortDesc') },
              h('input', { type: 'text', value: form.reasoningEffort, disabled, onChange: event => patchForm({ reasoningEffort: event.target.value }) }),
            ),
          ),
          h(Toggle, {
            id: 'mc-fallback',
            label: t('fallbackLabel'),
            desc: t('fallbackDesc'),
            checked: form.fallbackToDefault,
            disabled,
            onChange: value => patchForm({ fallbackToDefault: value }),
          }),
          h(Field, { label: t('promptLabel'), desc: t('promptDesc') },
            h('textarea', {
              value: form.systemPromptExtra,
              disabled,
              onChange: event => patchForm({ systemPromptExtra: event.target.value }),
            }),
          ),
        ),

        // ---------------- 失败通知与日志
        h(
          Card,
          { title: t('observeTitle') },
          h(Toggle, {
            id: 'mc-error-mail',
            label: t('errorMailLabel'),
            desc: t('errorMailDesc'),
            checked: form.errorMailEnabled,
            disabled,
            onChange: value => patchForm({ errorMailEnabled: value }),
          }),
          h(
            'div',
            { className: 'mc-grid' },
            h(Field, { label: t('logLevelLabel') },
              h(
                'select',
                { value: form.logLevel, disabled, onChange: event => patchForm({ logLevel: event.target.value }) },
                ['debug', 'info', 'warn', 'error'].map(level => h('option', { key: level, value: level }, level)),
              ),
            ),
            h(Field, { label: t('logBytesLabel') },
              h('input', { type: 'number', min: 10240, max: 104857600, value: form.logBytes, disabled, onChange: event => patchForm({ logBytes: Number(event.target.value) }) }),
            ),
          ),
        ),

        // ---------------- 运行状态 + 统计
        h(
          Card,
          { title: t('runtimeTitle') },
          h(
            'dl',
            { className: 'mc-runtime' },
            h('dt', null, t('mailbox')),
            h('dd', null, runtime.user ?? '—'),
            h('dt', null, t('providerField')),
            h('dd', null, runtime.providerId ?? '—'),
            h('dt', null, t('imap')),
            h('dd', null, `${runtime.imapHost ?? '—'} · ${runtime.imapConnected ? t('connected') : t('disconnected')}`),
            h('dt', null, t('folder')),
            h('dd', null, runtime.mailbox ?? '—'),
            h('dt', null, t('lastUid')),
            h('dd', null, String(runtime.lastUid ?? '—')),
            h('dt', null, t('threads')),
            h('dd', null, String(runtime.threads ?? 0)),
            h('dt', null, t('pending')),
            h('dd', null, String(runtime.pending ?? 0)),
            h('dt', null, t('workspace')),
            h('dd', null, runtime.workspaceRoot ?? state?.settings?.workspaceRoot ?? '—'),
          ),
          h(
            'div',
            { className: 'mc-stats' },
            h('div', { className: 'mc-stat' }, h('span', { className: 'mc-hint' }, t('statMails')), h('b', null, String(stats.mails ?? 0))),
            h('div', { className: 'mc-stat' }, h('span', { className: 'mc-hint' }, t('statReplies')), h('b', null, String(stats.replies ?? 0))),
            h('div', { className: 'mc-stat' }, h('span', { className: 'mc-hint' }, t('statFailures')), h('b', null, String(stats.failures ?? 0))),
            h(
              'div',
              { className: 'mc-stat' },
              h('span', { className: 'mc-hint' }, t('statAvg')),
              h('b', null, stats.turnCount ? `${(stats.turnMsSum / stats.turnCount / 1000).toFixed(1)}s` : '—'),
            ),
          ),
          h(
            'div',
            { className: 'mc-actions' },
            h(
              'button',
              {
                type: 'button',
                disabled: busy !== '',
                onClick: () =>
                  void runAction('check', 'check', {}, data => t('checkDone', { uid: data.runtime?.lastUid ?? '?' })),
              },
              busy === 'check' ? t('checking') : t('check'),
            ),
            h('button', { type: 'button', disabled: busy !== '', onClick: () => void runAction('test', 'test', {}, data => t('testOk', { n: data.result?.messages ?? 0, uid: data.result?.maxUid ?? 0 })) }, busy === 'test' ? t('testing') : t('test')),
          ),
        ),

        // ---------------- 最近邮件
        h(
          Card,
          {
            title: t('recentTitle'),
            action: h('button', { type: 'button', className: 'mini', disabled: false, onClick: () => void load() }, t('recentRefresh')),
          },
          recent.length === 0
            ? h('p', { className: 'mc-empty' }, t('recentEmpty'))
            : h(
                'table',
                { className: 'mc-table' },
                h('thead', null, h('tr', null, h('th', null, '时间'), h('th', null, '主题'), h('th', null, '结果'), h('th', null, ''))),
                h(
                  'tbody',
                  null,
                  recent.map(item =>
                    h(
                      'tr',
                      { key: item.id },
                      h('td', null, formatTime(item.at ?? item.date)),
                      h('td', null, item.subject ?? '—'),
                      h('td', null, outcomeLabel(item.outcome)),
                      h('td', null, h('button', { type: 'button', className: 'mini', disabled: busy !== '', onClick: () => void runAction('recent', 'replay', { id: item.id }, t('outcomeReplayed')) }, t('recentReplay'))),
                    ),
                  ),
                ),
              ),
        ),

        // ---------------- 线程管理
        h(
          Card,
          {
            title: t('threadTitle'),
            action: h('button', { type: 'button', className: 'mini', disabled: false, onClick: () => void load() }, t('threadRefresh')),
          },
          threads.length === 0
            ? h('p', { className: 'mc-empty' }, t('threadEmpty'))
            : h(
                'table',
                { className: 'mc-table' },
                h('thead', null, h('tr', null, h('th', null, '标记'), h('th', null, '主题'), h('th', null, '最近来信'), h('th', null, ''))),
                h(
                  'tbody',
                  null,
                  threads.map(item =>
                    h(
                      'tr',
                      { key: item.sessionId },
                      h('td', null, item.tag ?? '—'),
                      h('td', null, item.subject ?? '—'),
                      h('td', null, formatTime(item.lastInbound?.date)),
                      h(
                        'td',
                        null,
                        h('button', { type: 'button', className: 'mini', disabled: busy !== '', onClick: () => void runAction('threads', 'threads', { action: 'unbind', sessionId: item.sessionId }, t('threadUnbind')) }, t('threadUnbind')),
                        ' ',
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'mini',
                            disabled: busy !== '',
                            onClick: () => {
                              if (!globalThis.confirm?.(t('threadConfirmArchive'))) return
                              void runAction('threads', 'threads', { action: 'archive', sessionId: item.sessionId }, t('threadArchive'))
                            },
                          },
                          t('threadArchive'),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
        ),

        // ---------------- 保存 + 日志
        h(
          'div',
          { className: 'mc-actions' },
          h('button', { type: 'button', className: 'primary', disabled, onClick: () => void save() }, busy === 'save' ? t('saving') : t('save')),
          h('button', { type: 'button', disabled: false, onClick: () => void loadLog() }, t('refreshLog')),
        ),
        logTail
          ? h(Card, { title: t('logTitle') }, h('pre', { className: 'mc-log' }, logTail))
          : null,
      )
    }

    // ---------------------------------------------------------------- plugin
    function apply(ctx) {
      ctx.effect(() => {
        try {
          return ctx.locale.register('mail-chat', DICT)
        } catch {
          return () => {}
        }
      }, 'mail-chat: locale')
      ctx.slots.inject('settings.section', () => {
        try {
          return ctx.slots.register(
            {
              name: 'settings.section',
              id: 'dsh-mail-chat',
              order: 320,
              label: () => {
                try {
                  return ctx.locale.bind('mail-chat')('title')
                } catch {
                  return 'Mail chat'
                }
              },
              locale: 'mail-chat',
            },
            MailChatSettings,
          )
        } catch {
          return () => {}
        }
      })
    }

    return { inject: ['slots', 'locale'], apply }
  },
})
