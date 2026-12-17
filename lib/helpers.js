/**
 * 与 DSH 运行时无关的小工具/常量：邮件会话工具白名单默认值、白名单开关判断、
 * 邮件客户端适配器。独立成模块，index.js 会重新导出，本地 mock 测试也可直接引用，
 * 避免测试为了拿这几个纯函数而加载依赖 DSH 包解析的 Host 入口。
 */

/** 是否启用邮件会话的工具白名单（mailTools.enabled，默认 true）。 */
export function shouldGuardMailTools(config) {
  return config?.mailTools?.enabled !== false
}

/** 邮件会话默认允许的工具：只保留文件/搜索/只读类能力 + 我们自己的邮件工具。 */
export const DEFAULT_MAIL_TOOLS = [
  'bash', 'read', 'write', 'edit', 'glob', 'grep', 'read_image',
  'web_search', 'web_fetch', 'present', 'todo_write', 'skill',
  'mail_attachment', 'mail_attach',
]

/**
 * 把 MailClient 包装成桥需要的窄接口（send + downloadAttachment）。
 * 独立导出便于单测：两个方法都必须转发到真实客户端，漏一个就会让工具报
 * “当前邮件 Provider 不支持下载附件”。
 * @param {() => any | undefined} getClient 延迟取邮件客户端
 */
export function createMailAdapter(getClient) {
  const requireClient = () => {
    const client = getClient()
    if (!client) throw new Error('邮件客户端尚未就绪')
    return client
  }
  return {
    send: options => requireClient().send(options),
    downloadAttachment: options => requireClient().downloadAttachment(options),
  }
}
