/**
 * dsh-mail-chat —— 把邮件变成 DSH 会话通道的 Host bundle（M1）。
 *
 * 流程：
 *   IMAP 轮询 → 白名单邮件 → 新建/复用 DSH 会话 → followup 注入正文
 *   → 监听 turn/end → 抽取回答 → SMTP 回信
 *
 * 配置见 cordis.patch.yml；邮箱凭据直接复用 ~/.mailcli.json（0600）。
 */
import { AgentToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import { SessionBridge } from './lib/bridge.js'
import { MailConnector } from './lib/connector.js'
import { resolveProviderSpec } from './lib/providers.js'
import { configureLog, setLogFile, writeLog } from './lib/log.js'
import { mountSettingsRoutes } from './lib/web.js'
import { DEFAULT_MAIL_TOOLS, createMailAdapter, shouldGuardMailTools } from './lib/helpers.js'

export { DEFAULT_MAIL_TOOLS, createMailAdapter, shouldGuardMailTools }

/** 依赖的 DSH 服务；任一缺失时插件保持未激活。 */
export const inject = ['sessionController', 'sessions', 'workspaceRegistry', 'sessionTitle']

/**
 * Host plugin 入口。
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {object} config 插件配置
 */
export function apply(ctx, config) {
  setLogFile(config.debugLog ?? '~/dsh-mail-workspace/_logs/plugin.log')
  configureLog({ level: config.log?.level ?? 'info', maxFileBytes: Number(config.log?.maxBytes ?? 2 * 1024 * 1024) })
  writeLog('info', `apply()：mailcliConfig=${config.mailcliConfig ?? '~/.mailcli.json'} workspaceRoot=${config.workspaceRoot ?? '~/dsh-mail-workspace'} startupBacklog=${config.startupBacklog ?? 0} pollSeconds=${config.pollSeconds ?? 25}`)
  /** @type {MailClient | undefined} */
  let mailClient
  const bridge = new SessionBridge({
    ctx,
    config,
    // 延迟绑定：MailClient 在异步初始化后才有
    mail: createMailAdapter(() => mailClient),
    onAgentReady: agent => prepareAgent(agent),
    onMailSessionRemoved: sessionId => syncMailToolsForSession(sessionId),
    runtimeStatus: () => (mailClient ? mailClient.status() : {}),
  })

  // 邮件会话的工具白名单：模型可以看见/调用全局工具，但 guard 在真正执行前拦截
  const guardMailTools = shouldGuardMailTools(config)
  const allowedTools = new Set((config.mailTools?.allow ?? DEFAULT_MAIL_TOOLS).map(String))
  writeLog('info', guardMailTools
    ? `工具白名单：开启（${allowedTools.size} 个允许项）`
    : '工具白名单：已关闭（邮件会话可使用全部工具）')
  const guardedSessions = new Set()
  const guardDisposers = []

  // 0.2.3-alpha.2 起 ctx.tools.register 不再接受 { when }：改用按 Agent 过滤的
  // AgentToolRegistry，只把 mail_attachment / mail_attach 添加到邮件会话的 Agent。
  let mailToolRegistry
  let mailToolNames = []

  /** 按会话是否为邮件会话，更新该 Agent 可见的邮件工具（Agent 是 WeakMap 键，可安全重复调用）。 */
  const syncMailTools = agent => {
    if (!mailToolRegistry) return
    const sessionId = String(agent?.session?.id ?? '')
    if (!sessionId) return
    try {
      mailToolRegistry.set(agent, bridge.isMailSession(sessionId) ? mailToolNames : [])
    } catch (error) {
      writeLog('warn', `设置邮件会话工具可见性失败（${sessionId}）：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const syncMailToolsForSession = sessionId => {
    if (!mailToolRegistry) return
    try {
      const agent = ctx.get('agents')?.get?.(String(sessionId))
      if (agent) syncMailTools(agent)
    } catch (error) {
      writeLog('warn', `查找邮件会话 Agent 失败（${sessionId}）：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const syncMailToolsForLiveAgents = () => {
    if (!mailToolRegistry) return
    let agents = []
    try {
      agents = ctx.get('agents')?.list?.() ?? []
    } catch {
      agents = []
    }
    for (const agent of agents) syncMailTools(agent)
  }

  const guardAgent = agent => {
    if (!guardMailTools) return
    const sessionId = String(agent?.session?.id ?? '')
    if (!sessionId || !bridge.isMailSession(sessionId) || guardedSessions.has(sessionId)) return
    try {
      const tools = agent.ctx?.tools
      if (!tools || typeof tools.guard !== 'function') return
      const dispose = tools.guard(exec => {
        const name = String(exec?.name ?? '')
        if (allowedTools.has(name)) return undefined
        writeLog('info', `工具白名单拒绝：${name}（会话 ${sessionId}）`)
        return { reason: `邮件会话只允许这些工具：${[...allowedTools].join(', ')}；已拒绝 ${name}` }
      })
      guardDisposers.push(dispose)
      guardedSessions.add(sessionId)
      writeLog('info', `已为邮件会话 ${sessionId} 启用工具白名单（${allowedTools.size} 个）`)
    } catch (error) {
      writeLog('warn', `工具白名单启用失败（${sessionId}）：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  // 恢复/续聊的会话走 agent/created；新建会话在 bridge 里回调
  const preparedSessions = new Set()
  const promptDisposers = []
  const extraPrompt = String(config.agent?.systemPromptExtra ?? '').trim()
  const prepareAgent = agent => {
    const sessionId = String(agent?.session?.id ?? '')
    if (!sessionId) return
    if (extraPrompt && !preparedSessions.has(sessionId) && bridge.isMailSession(sessionId)) {
      try {
        const dispose = agent.ctx.systemPrompt.section({ name: 'mail-chat:extra', order: 500, text: extraPrompt })
        promptDisposers.push(dispose)
        writeLog('info', `已为邮件会话 ${sessionId} 附加系统提示词`)
      } catch (error) {
        writeLog('warn', `系统提示词附加失败（${sessionId}）：${error instanceof Error ? error.message : String(error)}`)
      }
    }
    preparedSessions.add(sessionId)
    guardAgent(agent)
    syncMailTools(agent)
  }

  ctx.on('agent/created', ({ agent }) => {
    prepareAgent(agent)
  })

  // 邮件审批：prepend 抢在 GUI 转发应答者之前认领；非邮件会话交还 next()
  ctx.on('approval/request', (request, next) => bridge.handleApprovalRequest(request, next), { prepend: true })
  writeLog('info', '邮件审批应答者已注册（approval/request, prepend）')

  ctx.on('session/event', (session, event) => {
    bridge.onSessionEvent(session, event)
  })

  ctx.effect(() => () => {
    bridge.stop()
    void mailClient?.stop()
    for (const dispose of guardDisposers.splice(0)) {
      try {
        dispose()
      } catch {
        /* 忽略 */
      }
    }
    for (const dispose of promptDisposers.splice(0)) {
      try {
        dispose()
      } catch {
        /* 忽略 */
      }
    }
  })

  // 只对邮件会话暴露 mail_attachment（入站）与 mail_attach（出站附件）
  ctx.inject(['tools'], toolCtx => {
    toolCtx.effect(() => {
      const registry = new AgentToolRegistry()
      const disposers = []
      const names = []
      try {
        disposers.push(registry.register(bridge.toolDefinition()))
        names.push('mail_attachment')
        writeLog('info', 'mail_attachment 工具已注册')
      } catch (error) {
        writeLog('error', `mail_attachment 工具注册失败：${error instanceof Error ? error.message : String(error)}`)
      }
      if (config.outbound?.enabled !== false) {
        try {
          disposers.push(registry.register(bridge.attachToolDefinition()))
          names.push('mail_attach')
          writeLog('info', 'mail_attach 工具已注册')
        } catch (error) {
          writeLog('error', `mail_attach 工具注册失败：${error instanceof Error ? error.message : String(error)}`)
        }
      }
      try {
        disposers.push(toolCtx.tools.include(registry))
        mailToolRegistry = registry
        mailToolNames = names
        syncMailToolsForLiveAgents()
        writeLog('info', '邮件工具注册表已挂载（仅邮件会话可见）')
      } catch (error) {
        writeLog('error', `邮件工具注册表挂载失败：${error instanceof Error ? error.message : String(error)}`)
      }
      return () => {
        if (mailToolRegistry === registry) {
          mailToolRegistry = undefined
          mailToolNames = []
        }
        for (const dispose of disposers) {
          try {
            dispose()
          } catch {
            /* 忽略 */
          }
        }
      }
    })
  })

  // 设置页的 Host 侧 API（/mail-chat/*）；没有 webServer 的 profile 自动跳过
  ctx.inject(['webServer'], webCtx => {
    webCtx.effect(() =>
      mountSettingsRoutes(webCtx, {
        config,
        mailClient: {
          status: () => (mailClient ? mailClient.status() : {}),
          testConnection: () => {
            if (!mailClient) throw new Error('邮件客户端尚未就绪')
            return mailClient.testConnection()
          },
        },
        bridge,
        connector: mailClient,
      }),
    )
  })

  void (async () => {
    try {
      await bridge.init()
      syncMailToolsForLiveAgents()
      let effectiveConfig = config
      const spec = resolveProviderSpec(config)
      if (spec.config?.authMode === 'credentials') {
        const credentials = ctx.get('credentials')
        const refName = String(spec.config.passwordRef ?? 'DSH_MAIL_CHAT_IMAP_PASSWORD')
        const hit = await credentials?.resolve?.(refName)
        if (!hit?.value) {
          throw new Error(`未找到授权码凭据 ${refName}；请在设置 → 邮件会话 → 邮箱账号里填写授权码`)
        }
        effectiveConfig = {
          ...config,
          provider: {
            ...(config.provider && typeof config.provider === 'object' ? config.provider : { id: spec.id }),
            config: { ...spec.config, password: hit.value },
          },
        }
        writeLog('info', `已从 DSH 凭据读取邮箱授权码（${refName}）`)
      }
      mailClient = new MailConnector({
        config: {
          ...effectiveConfig,
          stateFile: config.stateFile ?? '~/dsh-mail-workspace/_state/mail-state.json',
          maxAttachmentMB: config.maxAttachmentMB ?? 10,
        },
        ctx,
        onMail: mail => bridge.onMail(mail),
      })
      await mailClient.start()
      bridge.startMaintenance()
      const status = mailClient.status()
      ctx.logger?.info?.(`dsh-mail-chat: 已启动（${status.user ?? '?'}，provider=${status.providerId ?? '?'}，轮询 ${status.pollSeconds ?? '?'}s）`)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      ctx.logger?.error?.(`dsh-mail-chat: 启动失败：${message}`)
      writeLog('error', `启动失败：${message}`)
    }
  })()
}
