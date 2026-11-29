/**
 * 极简文件日志：插件跑在 DSH Host 里，console 看不到，所以同时写一份到磁盘。
 * 默认写到 ~/dsh-mail-workspace/_logs/plugin.log（可在配置里改 debugLog）。
 */
import { appendFile, mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { homedir } from 'node:os'
import { resolve } from 'node:path'

let target

/** 展开 ~ 并设置日志文件路径。 */
export function setLogFile(path) {
  if (!path) {
    target = undefined
    return
  }
  if (path === '~') target = homedir()
  else if (path.startsWith('~/')) target = resolve(homedir(), path.slice(2))
  else target = path
}

/** 追加一行日志；任何失败都吞掉，日志不能影响主流程。 */
export function writeLog(level, message) {
  if (!target) return
  const line = `[${new Date().toISOString()}] [${level}] ${message}\n`
  void (async () => {
    try {
      await mkdir(dirname(target), { recursive: true })
      await appendFile(target, line, 'utf8')
    } catch {
      /* 日志失败不影响主流程 */
    }
  })()
}
