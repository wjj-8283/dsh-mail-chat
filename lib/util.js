/** 纯工具函数：路径展开、正文清理、引用归一化。 */
import { homedir } from 'node:os'
import { resolve } from 'node:path'

/** 展开 ~ 路径。 */
export function expandHome(path) {
  if (typeof path !== 'string' || path.length === 0) return path
  if (path === '~') return homedir()
  if (path.startsWith('~/')) return resolve(homedir(), path.slice(2))
  return path
}

/** 去掉引用历史与签名，避免把整条邮件链重复灌进模型上下文。 */
export function cleanBody(text) {
  if (!text) return ''
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const cutPatterns = [
    /^On .+ wrote:$/i,
    /^在.+写道[:：]\s*$/,
    /^-{2,}\s*Original Message\s*-{2,}$/i,
    /^-{2,}\s*原始邮件\s*-{2,}$/i,
    /^From:\s.+$/i,
    /^发件人[:：]\s*.+$/,
  ]
  const kept = []
  for (const line of lines) {
    if (cutPatterns.some(pattern => pattern.test(line.trim()))) break
    if (line.trim() === '--') break
    if (/^>/.test(line)) continue
    kept.push(line)
  }
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

/** 把 mailparser 的 references（string | string[]）归一化成数组。 */
export function normalizeReferences(value) {
  if (!value) return []
  if (Array.isArray(value)) return value.filter(Boolean).map(String)
  return String(value)
    .split(/\s+/)
    .map(part => part.trim())
    .filter(Boolean)
}
