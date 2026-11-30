/**
 * Provider 注册表：按配置加载具体邮件实现。
 *
 * - 内置：imap-smtp（见 providers/imap-smtp）
 * - 外部：config.provider.module 指向一个 ESM 模块，默认导出实现 MailProvider 的类
 * - 兼容旧配置：没有 provider 段时，按顶层 mailcliConfig/startupBacklog/useIdle 组装 imap-smtp
 */
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const BUILTIN = {
  'imap-smtp': () => import('../providers/imap-smtp/index.js'),
}

/** 解析出 { id, module, config }，不加载实现。 */
export function resolveProviderSpec(config) {
  const explicit = config?.provider
  if (explicit && typeof explicit === 'object') {
    const id = String(explicit.id ?? 'imap-smtp')
    return {
      id,
      module: typeof explicit.module === 'string' && explicit.module ? explicit.module : undefined,
      config: explicit.config && typeof explicit.config === 'object' ? explicit.config : {},
    }
  }
  return {
    id: 'imap-smtp',
    module: undefined,
    config: {
      mailcliConfig: config?.mailcliConfig ?? '~/.mailcli.json',
      startupBacklog: config?.startupBacklog ?? 0,
      useIdle: config?.useIdle !== false,
      mailbox: config?.mailbox ?? 'INBOX',
    },
  }
}

/**
 * 加载并初始化 Provider。
 * @returns {Promise<{id: string, provider: object, capabilities: object}>}
 */
export async function loadProvider({ config, logger }) {
  const spec = resolveProviderSpec(config)
  let mod
  if (spec.module) {
    mod = await import(pathToFileURL(resolve(spec.module)).href)
  } else {
    const loader = BUILTIN[spec.id]
    if (!loader) throw new Error(`未知 Provider：${spec.id}（内置只有 ${Object.keys(BUILTIN).join(', ')}）`)
    mod = await loader()
  }
  const Provider = mod.default ?? mod.Provider
  if (typeof Provider !== 'function') throw new Error(`Provider ${spec.id} 没有默认导出的实现类`)
  const provider = new Provider()
  if (typeof provider.init !== 'function') throw new Error(`Provider ${spec.id} 缺少 init()`)
  await provider.init({ config: spec.config, logger })
  return { id: spec.id, provider, capabilities: Provider.capabilities ?? provider.capabilities ?? {} }
}
