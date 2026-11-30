/**
 * 极简文件日志：插件跑在 DSH Host 里，console 看不到，所以同时写一份到磁盘。
 * 支持级别过滤与按大小轮转（target → target.1），可在设置里调整。
 */
import { appendFile, mkdir, rename, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { homedir } from 'node:os'
import { resolve } from 'node:path'

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 }

let target
let minLevel = 'info'
let maxBytes = 2 * 1024 * 1024
let knownSize = -1

/** 展开 ~ 并设置日志文件路径。 */
export function setLogFile(path) {
  if (!path) {
    target = undefined
    return
  }
  if (path === '~') target = homedir()
  else if (path.startsWith('~/')) target = resolve(homedir(), path.slice(2))
  else target = path
  knownSize = -1
}

/** 设置日志级别（debug/info/warn/error）与轮转阈值。 */
export function configureLog({ level, maxFileBytes } = {}) {
  if (typeof level === 'string' && LEVELS[level] !== undefined) minLevel = level
  if (Number.isFinite(Number(maxFileBytes)) && Number(maxFileBytes) > 0) maxBytes = Number(maxFileBytes)
  knownSize = -1
}

/** 追加一行日志；级别不足或写入失败都静默跳过，日志不能影响主流程。 */
export function writeLog(level, message) {
  if (!target) return
  const weight = LEVELS[level] ?? LEVELS.info
  if (weight < (LEVELS[minLevel] ?? LEVELS.info)) return
  const line = `[${new Date().toISOString()}] [${level}] ${message}\n`
  void (async () => {
    try {
      await mkdir(dirname(target), { recursive: true })
      if (knownSize < 0) {
        try {
          knownSize = (await stat(target)).size
        } catch {
          knownSize = 0
        }
      }
      if (knownSize > maxBytes) {
        try {
          await rename(target, `${target}.1`)
        } catch {
          /* 轮转失败就继续写 */
        }
        knownSize = 0
      }
      await appendFile(target, line, 'utf8')
      knownSize += Buffer.byteLength(line)
    } catch {
      /* 日志失败不影响主流程 */
    }
  })()
}
