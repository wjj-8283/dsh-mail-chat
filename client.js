window.__ModuleLoader__.load({
  id: '@local/dsh-mail-chat',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useState, useCallback } = React

    // ---------------------------------------------------------------- i18n
    const DICT = {
      zh: {
        title: '邮件会话',
        subtitle: '把邮件变成 DSH 会话通道：邮件进来自动建会话，回合结束自动回信。',
        loading: '加载中…',
        loadFailed: '读取设置失败',
        retry: '重试',
        securityTitle: '安全',
        allowlistLabel: '发件人白名单',
        allowlistDesc: '开启后只接受列表里的地址；关闭则接受所有发件人（仅建议专用邮箱测试用）。',
        allowlistPlaceholder: '每行一个邮箱地址',
        toolsLabel: '工具白名单',
        toolsDesc: '开启后邮件会话只允许调用列表里的工具；关闭则邮件会话可使用全部工具（风险更高）。',
        toolsPlaceholder: '每行一个工具名，例如 bash',
        approvalLabel: '邮件审批',
        approvalDesc: '需要审批的操作会回信请求 YES/NO <一次性 token>；关闭则完全交给 GUI 审批。',
        approvalTimeoutLabel: '审批超时（秒）',
        approvalTimeoutDesc: '超时未回复按拒绝处理，范围 30–3600。',
        behaviorTitle: '行为',
        pollLabel: '轮询间隔（秒）',
        pollDesc: 'IMAP IDLE 不可靠时的兜底轮询间隔，范围 1–300。',
        backlogLabel: '启动补处理（封）',
        backlogDesc: '首次启动时补处理最近 N 封历史邮件；已有游标时不再生效。',
        modelTitle: '模型',
        modelProvider: 'Provider',
        modelName: '模型 id',
        runtimeTitle: '运行状态',
        mailbox: '邮箱',
        imap: 'IMAP',
        connected: '已连接',
        disconnected: '未连接',
        lastUid: '已处理到 uid',
        threads: '会话映射',
        pending: '待回信',
        workspace: '工作区',
        save: '保存设置',
        saving: '正在保存…',
        saved: '已保存，配置正在重载（页面稍后刷新状态）',
        saveFailed: '保存失败',
        test: '测试邮箱连接',
        testing: '正在连接…',
        testOk: '连接正常，收件箱 {n} 封，最大 uid {uid}',
        testFailed: '连接失败',
        logTitle: '插件日志（最近 60 行）',
        refreshLog: '刷新日志',
        noConfigEditor: '当前 profile 不支持从界面写配置，请直接编辑 cordis.patch.yml。',
        readOnly: '只读',
      },
      en: {
        title: 'Mail chat',
        subtitle: 'Turn email into a DSH session channel: inbound mail starts a session, finished turns reply by mail.',
        loading: 'Loading…',
        loadFailed: 'Failed to load settings',
        retry: 'Retry',
        securityTitle: 'Security',
        allowlistLabel: 'Sender allowlist',
        allowlistDesc: 'When on, only listed senders are accepted. When off, every sender is accepted (dedicated mailboxes only).',
        allowlistPlaceholder: 'One email address per line',
        toolsLabel: 'Tool allowlist',
        toolsDesc: 'When on, mail sessions may call only the listed tools. When off, every tool is available (higher risk).',
        toolsPlaceholder: 'One tool name per line, e.g. bash',
        approvalLabel: 'Email approvals',
        approvalDesc: 'Operations that need approval are asked by email with a one-time YES/NO token. When off, approvals stay in the GUI.',
        approvalTimeoutLabel: 'Approval timeout (seconds)',
        approvalTimeoutDesc: 'Unanswered requests are rejected after this delay, 30–3600.',
        behaviorTitle: 'Behavior',
        pollLabel: 'Poll interval (seconds)',
        pollDesc: 'Fallback polling when IMAP IDLE is unreliable, 1–300.',
        backlogLabel: 'Startup backlog (messages)',
        backlogDesc: 'On first start, process the most recent N historical messages; ignored once a cursor exists.',
        modelTitle: 'Model',
        modelProvider: 'Provider',
        modelName: 'Model id',
        runtimeTitle: 'Runtime',
        mailbox: 'Mailbox',
        imap: 'IMAP',
        connected: 'connected',
        disconnected: 'disconnected',
        lastUid: 'Last uid',
        threads: 'Thread mappings',
        pending: 'Pending replies',
        workspace: 'Workspace',
        save: 'Save settings',
        saving: 'Saving…',
        saved: 'Saved. The plugin is reloading its config (state refreshes shortly).',
        saveFailed: 'Save failed',
        test: 'Test mailbox connection',
        testing: 'Connecting…',
        testOk: 'Connected. Inbox: {n} messages, max uid {uid}',
        testFailed: 'Connection failed',
        logTitle: 'Plugin log (last 60 lines)',
        refreshLog: 'Refresh log',
        noConfigEditor: 'This profile cannot persist configuration from the UI; edit cordis.patch.yml instead.',
        readOnly: 'read only',
      },
    }

    function detectLocale() {
      const lang = String(globalThis.navigator?.language ?? 'zh').toLowerCase()
      return lang.startsWith('zh') ? 'zh' : 'en'
    }

    function translate(locale, key, vars) {
      const dict = DICT[locale] ?? DICT.zh
      let text = dict[key] ?? DICT.zh[key] ?? key
      for (const [name, value] of Object.entries(vars ?? {})) {
        text = text.split(`{${name}}`).join(String(value))
      }
      return text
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
      const url = new URL(path, apiBase())
      const headers = { 'x-dsh-mail-chat': '1', ...(options.headers ?? {}) }
      const response = await fetch(url, { ...options, headers })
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

    // ---------------------------------------------------------------- styles
    const STYLE_ID = 'dsh-mail-chat-settings-style'
    const CSS = `
      .dsh-mail-chat-settings { display: flex; flex-direction: column; gap: 20px; padding: 4px 2px 24px; color: var(--dsw-alias-label-primary, #1f2329); font-size: 13px; line-height: 1.55; }
      .dsh-mail-chat-settings h2 { margin: 0; font-size: 15px; font-weight: 600; }
      .dsh-mail-chat-settings .mc-sub { color: var(--dsw-alias-label-secondary, #646a73); margin: 2px 0 0; }
      .dsh-mail-chat-settings .mc-card { border: 1px solid var(--dsw-alias-border-l2, #dfe2e8); border-radius: 10px; padding: 14px 16px; display: flex; flex-direction: column; gap: 12px; background: var(--dsw-alias-bg-layer-2, #fff); }
      .dsh-mail-chat-settings .mc-card-title { font-weight: 600; font-size: 13px; }
      .dsh-mail-chat-settings .mc-row { display: flex; align-items: flex-start; gap: 10px; }
      .dsh-mail-chat-settings .mc-row-text { display: flex; flex-direction: column; gap: 2px; flex: 1; }
      .dsh-mail-chat-settings .mc-hint { color: var(--dsw-alias-label-tertiary, #8f959e); font-size: 12px; }
      .dsh-mail-chat-settings input[type="checkbox"] { margin-top: 3px; width: 15px; height: 15px; accent-color: var(--dsw-alias-label-primary, #1f2329); }
      .dsh-mail-chat-settings textarea, .dsh-mail-chat-settings input[type="text"], .dsh-mail-chat-settings input[type="number"] {
        width: 100%; box-sizing: border-box; padding: 7px 9px; border-radius: 8px; font: inherit;
        border: 1px solid var(--dsw-alias-border-l2, #dfe2e8); background: transparent; color: inherit;
      }
      .dsh-mail-chat-settings textarea { min-height: 76px; resize: vertical; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
      .dsh-mail-chat-settings textarea:disabled, .dsh-mail-chat-settings input:disabled { opacity: .55; }
      .dsh-mail-chat-settings .mc-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
      .dsh-mail-chat-settings label.mc-field { display: flex; flex-direction: column; gap: 4px; }
      .dsh-mail-chat-settings .mc-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
      .dsh-mail-chat-settings button { font: inherit; padding: 6px 14px; border-radius: 8px; cursor: pointer; border: 1px solid var(--dsw-alias-border-l2, #dfe2e8); background: transparent; color: inherit; }
      .dsh-mail-chat-settings button.primary { border-color: transparent; background: var(--dsw-alias-label-primary, #1f2329); color: var(--dsw-alias-bg-layer-2, #fff); }
      .dsh-mail-chat-settings button:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, rgba(31,35,41,.06)); }
      .dsh-mail-chat-settings button.primary:hover:not(:disabled) { opacity: .88; background: var(--dsw-alias-label-primary, #1f2329); }
      .dsh-mail-chat-settings button:disabled { opacity: .5; cursor: default; }
      .dsh-mail-chat-settings .mc-status-banner { border-radius: 8px; padding: 8px 10px; font-size: 12px; }
      .dsh-mail-chat-settings .mc-status-banner.error { color: var(--dsw-alias-state-error-primary, #d93026); border: 1px solid var(--dsw-alias-state-error-primary, #d93026); }
      .dsh-mail-chat-settings .mc-status-banner.ok { color: var(--dsw-alias-state-success-primary, #2ea121); border: 1px solid var(--dsw-alias-state-success-primary, #2ea121); }
      .dsh-mail-chat-settings .mc-runtime { display: grid; grid-template-columns: 130px 1fr; gap: 4px 12px; font-size: 12px; }
      .dsh-mail-chat-settings .mc-runtime dt { color: var(--dsw-alias-label-tertiary, #8f959e); }
      .dsh-mail-chat-settings .mc-runtime dd { margin: 0; word-break: break-all; }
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

    // ---------------------------------------------------------------- view
    function MailChatSettings() {
      const locale = detectLocale()
      const t = useCallback((key, vars) => translate(locale, key, vars), [locale])
      useStyles()

      const [loading, setLoading] = useState(true)
      const [loadError, setLoadError] = useState('')
      const [state, setState] = useState(undefined)
      const [busy, setBusy] = useState('')
      const [notice, setNotice] = useState(undefined)
      const [logTail, setLogTail] = useState('')
      const [form, setForm] = useState(undefined)

      const load = useCallback(async () => {
        setLoading(true)
        setLoadError('')
        try {
          const data = await request('state')
          setState(data)
          setForm({
            useAllowlist: Boolean(data.settings?.useAllowlist),
            allowlistText: (data.settings?.allowlist ?? []).join('\n'),
            mailToolsEnabled: data.settings?.mailTools?.enabled !== false,
            mailToolsText: (data.settings?.mailTools?.allow ?? []).join('\n'),
            pollSeconds: Number(data.settings?.pollSeconds ?? 15),
            startupBacklog: Number(data.settings?.startupBacklog ?? 0),
            approvalEnabled: data.settings?.approvalMail?.enabled !== false,
            approvalTimeout: Number(data.settings?.approvalMail?.timeoutSeconds ?? 300),
            provider: data.settings?.model?.provider ?? '',
            model: data.settings?.model?.model ?? '',
          })
        } catch (error) {
          setLoadError(error instanceof Error ? error.message : String(error))
        } finally {
          setLoading(false)
        }
      }, [])

      const loadLog = useCallback(async () => {
        try {
          const data = await request('log')
          setLogTail(data.tail ?? '')
        } catch (error) {
          setLogTail(`（读取日志失败：${error instanceof Error ? error.message : String(error)}）`)
        }
      }, [])

      useEffect(() => {
        void load()
      }, [load])

      const patchForm = useCallback(patch => setForm(current => ({ ...current, ...patch })), [])

      const save = useCallback(async () => {
        if (!form) return
        setBusy('save')
        setNotice(undefined)
        try {
          const payload = {
            useAllowlist: Boolean(form.useAllowlist),
            allowlist: splitLines(form.allowlistText),
            mailTools: {
              enabled: Boolean(form.mailToolsEnabled),
              allow: splitLines(form.mailToolsText),
            },
            pollSeconds: Number(form.pollSeconds),
            startupBacklog: Number(form.startupBacklog),
            model: { provider: form.provider.trim(), model: form.model.trim() },
            approvalMail: {
              enabled: Boolean(form.approvalEnabled),
              timeoutSeconds: Number(form.approvalTimeout),
            },
          }
          await request('config', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          })
          setNotice({ kind: 'ok', text: t('saved') })
          setTimeout(() => {
            void load()
          }, 1500)
        } catch (error) {
          setNotice({ kind: 'error', text: `${t('saveFailed')}：${error instanceof Error ? error.message : String(error)}` })
        } finally {
          setBusy('')
        }
      }, [form, load, t])

      const test = useCallback(async () => {
        setBusy('test')
        setNotice(undefined)
        try {
          const data = await request('test', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
          const result = data.result ?? {}
          setNotice({ kind: 'ok', text: t('testOk', { n: result.messages ?? 0, uid: result.maxUid ?? 0 }) })
        } catch (error) {
          setNotice({ kind: 'error', text: `${t('testFailed')}：${error instanceof Error ? error.message : String(error)}` })
        } finally {
          setBusy('')
        }
      }, [t])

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

      const runtime = state?.runtime ?? {}
      const canWrite = state?.capabilities?.configEditor !== false
      const disabled = !canWrite || busy !== ''
      const connected = runtime.imapConnected === true

      return h(
        'div',
        { className: 'dsh-mail-chat-settings' },
        h('header', null, h('h2', null, t('title')), h('p', { className: 'mc-sub' }, t('subtitle'))),
        notice
          ? h('div', { className: `mc-status-banner ${notice.kind}` }, notice.text)
          : null,
        canWrite ? null : h('div', { className: 'mc-status-banner error' }, t('noConfigEditor')),

        h(
          'section',
          { className: 'mc-card' },
          h('div', { className: 'mc-card-title' }, t('securityTitle')),
          h(
            'div',
            { className: 'mc-row' },
            h('input', {
              type: 'checkbox',
              id: 'mc-use-allowlist',
              checked: Boolean(form.useAllowlist),
              disabled,
              onChange: event => patchForm({ useAllowlist: event.target.checked }),
            }),
            h(
              'div',
              { className: 'mc-row-text' },
              h('label', { htmlFor: 'mc-use-allowlist' }, t('allowlistLabel')),
              h('span', { className: 'mc-hint' }, t('allowlistDesc')),
            ),
          ),
          h('textarea', {
            value: form.allowlistText,
            placeholder: t('allowlistPlaceholder'),
            disabled: disabled || !form.useAllowlist,
            onChange: event => patchForm({ allowlistText: event.target.value }),
          }),
          h(
            'div',
            { className: 'mc-row' },
            h('input', {
              type: 'checkbox',
              id: 'mc-mail-tools',
              checked: Boolean(form.mailToolsEnabled),
              disabled,
              onChange: event => patchForm({ mailToolsEnabled: event.target.checked }),
            }),
            h(
              'div',
              { className: 'mc-row-text' },
              h('label', { htmlFor: 'mc-mail-tools' }, t('toolsLabel')),
              h('span', { className: 'mc-hint' }, t('toolsDesc')),
            ),
          ),
          h('textarea', {
            value: form.mailToolsText,
            placeholder: t('toolsPlaceholder'),
            disabled: disabled || !form.mailToolsEnabled,
            onChange: event => patchForm({ mailToolsText: event.target.value }),
          }),
          h(
            'div',
            { className: 'mc-row' },
            h('input', {
              type: 'checkbox',
              id: 'mc-approval-mail',
              checked: Boolean(form.approvalEnabled),
              disabled,
              onChange: event => patchForm({ approvalEnabled: event.target.checked }),
            }),
            h(
              'div',
              { className: 'mc-row-text' },
              h('label', { htmlFor: 'mc-approval-mail' }, t('approvalLabel')),
              h('span', { className: 'mc-hint' }, t('approvalDesc')),
            ),
          ),
        ),

        h(
          'section',
          { className: 'mc-card' },
          h('div', { className: 'mc-card-title' }, t('behaviorTitle')),
          h(
            'div',
            { className: 'mc-grid' },
            h(
              'label',
              { className: 'mc-field' },
              h('span', null, t('pollLabel')),
              h('input', {
                type: 'number',
                min: 1,
                max: 300,
                value: form.pollSeconds,
                disabled,
                onChange: event => patchForm({ pollSeconds: Number(event.target.value) }),
              }),
              h('span', { className: 'mc-hint' }, t('pollDesc')),
            ),
            h(
              'label',
              { className: 'mc-field' },
              h('span', null, t('backlogLabel')),
              h('input', {
                type: 'number',
                min: 0,
                max: 50,
                value: form.startupBacklog,
                disabled,
                onChange: event => patchForm({ startupBacklog: Number(event.target.value) }),
              }),
              h('span', { className: 'mc-hint' }, t('backlogDesc')),
            ),
            h(
              'label',
              { className: 'mc-field' },
              h('span', null, t('approvalTimeoutLabel')),
              h('input', {
                type: 'number',
                min: 30,
                max: 3600,
                value: form.approvalTimeout,
                disabled: disabled || !form.approvalEnabled,
                onChange: event => patchForm({ approvalTimeout: Number(event.target.value) }),
              }),
              h('span', { className: 'mc-hint' }, t('approvalTimeoutDesc')),
            ),
          ),
        ),

        h(
          'section',
          { className: 'mc-card' },
          h('div', { className: 'mc-card-title' }, t('modelTitle')),
          h(
            'div',
            { className: 'mc-grid' },
            h(
              'label',
              { className: 'mc-field' },
              h('span', null, t('modelProvider')),
              h('input', {
                type: 'text',
                value: form.provider,
                disabled,
                onChange: event => patchForm({ provider: event.target.value }),
              }),
            ),
            h(
              'label',
              { className: 'mc-field' },
              h('span', null, t('modelName')),
              h('input', {
                type: 'text',
                value: form.model,
                disabled,
                onChange: event => patchForm({ model: event.target.value }),
              }),
            ),
          ),
        ),

        h(
          'section',
          { className: 'mc-card' },
          h('div', { className: 'mc-card-title' }, t('runtimeTitle')),
          h(
            'dl',
            { className: 'mc-runtime' },
            h('dt', null, t('mailbox')),
            h('dd', null, runtime.user ?? '—'),
            h('dt', null, t('imap')),
            h('dd', null, `${runtime.imapHost ?? '—'} · ${connected ? t('connected') : t('disconnected')}`),
            h('dt', null, t('lastUid')),
            h('dd', null, String(runtime.lastUid ?? '—')),
            h('dt', null, t('threads')),
            h('dd', null, String(runtime.threads ?? 0)),
            h('dt', null, t('pending')),
            h('dd', null, String(runtime.pending ?? 0)),
            h('dt', null, t('workspace')),
            h('dd', null, runtime.workspaceRoot ?? state?.settings?.workspaceRoot ?? '—'),
          ),
        ),

        h(
          'div',
          { className: 'mc-actions' },
          h('button', { type: 'button', className: 'primary', disabled, onClick: () => void save() }, busy === 'save' ? t('saving') : t('save')),
          h('button', { type: 'button', disabled: busy !== '', onClick: () => void test() }, busy === 'test' ? t('testing') : t('test')),
          h('button', { type: 'button', disabled: false, onClick: () => void loadLog() }, t('refreshLog')),
        ),

        logTail
          ? h(
              'section',
              { className: 'mc-card' },
              h('div', { className: 'mc-card-title' }, t('logTitle')),
              h('pre', { className: 'mc-log' }, logTail),
            )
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
                  return ctx.locale.bind('mail-chat')(detectLocale() === 'zh' ? 'title' : 'title')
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
