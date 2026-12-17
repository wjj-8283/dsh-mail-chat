/**
 * 零依赖 Markdown → HTML 渲染器（专为邮件正文设计）。
 *
 * 目标：
 * - 把模型/指令输出的 Markdown 渲染成邮件客户端可直接显示的 HTML；
 * - 所有原始 HTML 一律转义（不信任模型输出的标签/属性），链接只接受 http(s)/mailto；
 * - 只用内联样式，兼容常见邮件客户端（不支持 <style> 的客户端也能正常显示）。
 */

const STYLE = {
  body: 'margin:0;padding:0;background-color:#f6f8fa;',
  container:
    "max-width:760px;margin:0 auto;padding:24px 18px;background-color:#ffffff;color:#1f2328;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Hiragino Sans GB','Microsoft YaHei',Arial,sans-serif;font-size:15px;line-height:1.7;word-break:break-word;",
  p: 'margin:0 0 12px;',
  h: {
    1: 'margin:22px 0 12px;font-size:24px;line-height:1.35;font-weight:700;',
    2: 'margin:20px 0 10px;font-size:21px;line-height:1.35;font-weight:700;',
    3: 'margin:18px 0 10px;font-size:18px;line-height:1.4;font-weight:700;',
    4: 'margin:16px 0 8px;font-size:16px;line-height:1.4;font-weight:700;',
    5: 'margin:14px 0 8px;font-size:15px;line-height:1.4;font-weight:700;',
    6: 'margin:14px 0 8px;font-size:14px;line-height:1.4;font-weight:700;color:#57606a;',
  },
  ul: 'margin:0 0 12px;padding-left:24px;',
  ol: 'margin:0 0 12px;padding-left:24px;',
  li: 'margin:4px 0;',
  blockquote:
    'margin:0 0 12px;padding:8px 14px;border-left:3px solid #d0d7de;background-color:#f6f8fa;color:#57606a;',
  pre: "margin:0 0 12px;padding:12px 14px;background-color:#f6f8fa;border:1px solid #d0d7de;border-radius:6px;overflow-x:auto;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,'Liberation Mono',monospace;font-size:13px;line-height:1.55;white-space:pre-wrap;word-break:break-word;",
  preCode: 'font-family:inherit;font-size:inherit;color:#1f2328;background:transparent;padding:0;',
  inlineCode:
    "padding:2px 5px;background-color:#eff1f3;border-radius:4px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,'Liberation Mono',monospace;font-size:0.9em;color:#cf222e;",
  a: 'color:#0969da;text-decoration:underline;',
  hr: 'margin:18px 0;border:none;border-top:1px solid #d0d7de;',
  table: 'width:100%;border-collapse:collapse;margin:0 0 12px;font-size:14px;',
  th: 'border:1px solid #d0d7de;padding:6px 10px;background-color:#f6f8fa;font-weight:600;',
  td: 'border:1px solid #d0d7de;padding:6px 10px;vertical-align:top;',
  img: 'max-width:100%;height:auto;border-radius:4px;',
  strong: 'font-weight:700;',
  em: 'font-style:italic;',
  del: 'text-decoration:line-through;color:#6e7781;',
}

const ESCAPABLE = /[\\`*_{}[\]()#+\-.!|~>]/

/** HTML 转义（文本与属性值通用）。 */
export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

/** 只允许安全协议的链接；不合法返回空串（调用方降级为纯文本）。 */
function safeUrl(raw) {
  const value = String(raw ?? '').trim()
  if (!value || /[\u0000-\u001f\u007f]/.test(value)) return ''
  if (/^(https?:|mailto:)/i.test(value)) return value
  return ''
}

function anchor(href, labelHtml) {
  const safe = safeUrl(href)
  if (!safe) return labelHtml
  return `<a href="${escapeHtml(safe)}" style="${STYLE.a}" target="_blank" rel="noopener noreferrer">${labelHtml}</a>`
}

function countIndent(line) {
  const match = String(line).match(/^[ \t]*/)
  return match ? match[0].replaceAll('\t', '    ').length : 0
}

function matchListItem(line) {
  const match = String(line).match(/^([ \t]*)([-*+]|\d+[.)])\s+(.*)$/)
  if (!match) return null
  return {
    indent: match[1].replaceAll('\t', '    ').length,
    ordered: /\d/.test(match[2][0]),
    marker: match[2],
    content: match[3],
  }
}

function splitTableRow(row) {
  let text = String(row).trim()
  if (text.startsWith('|')) text = text.slice(1)
  if (text.endsWith('|') && !text.endsWith('\\|')) text = text.slice(0, -1)
  const cells = []
  let current = ''
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]
    if (char === '\\' && text[i + 1] === '|') {
      current += '|'
      i += 1
      continue
    }
    if (char === '|') {
      cells.push(current.trim())
      current = ''
    } else {
      current += char
    }
  }
  cells.push(current.trim())
  return cells
}

function isTableSeparator(line) {
  if (!line || !line.includes('-') || !line.includes('|')) return false
  const cells = splitTableRow(line)
  return cells.length > 0 && cells.every(cell => /^:?-{3,}:?$/.test(cell))
}

function isTableStart(lines, index) {
  if (!lines[index]?.includes('|')) return false
  return isTableSeparator(lines[index + 1] ?? '')
}

function isFenceStart(line) {
  return /^\s{0,3}(`{3,}|~{3,})/.test(line)
}

function isHeadingStart(line) {
  return /^\s{0,3}#{1,6}\s+/.test(line)
}

function isHrStart(line) {
  return /^\s{0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/.test(line)
}

function isQuoteStart(line) {
  return /^\s{0,3}>/.test(line)
}

function isListStart(line) {
  return matchListItem(line) !== null
}

function startsBlock(lines, index) {
  const line = lines[index] ?? ''
  return (
    isFenceStart(line) ||
    isHeadingStart(line) ||
    isHrStart(line) ||
    isQuoteStart(line) ||
    isListStart(line) ||
    isTableStart(lines, index)
  )
}

/** 行内 Markdown：代码、链接、图片、强调、删除线、自动链接、换行。 */
function renderInline(input) {
  const text = String(input ?? '')
  let out = ''
  let i = 0
  while (i < text.length) {
    const char = text[i]

    // 反斜杠转义
    if (char === '\\' && i + 1 < text.length && ESCAPABLE.test(text[i + 1])) {
      out += escapeHtml(text[i + 1])
      i += 2
      continue
    }

    // 行内代码
    if (char === '`') {
      let run = 1
      while (text[i + run] === '`') run += 1
      const fence = '`'.repeat(run)
      const end = text.indexOf(fence, i + run)
      if (end > i + run) {
        let code = text.slice(i + run, end)
        if (code.startsWith(' ') && code.endsWith(' ') && code.trim()) code = code.slice(1, -1)
        out += `<code style="${STYLE.inlineCode}">${escapeHtml(code)}</code>`
        i = end + run
        continue
      }
    }

    // 图片 ![alt](url)
    if (char === '!' && text[i + 1] === '[') {
      const parsed = parseLinkAt(text, i + 1)
      if (parsed) {
        const safe = safeUrl(parsed.url)
        const alt = escapeHtml(stripInlineMarkdown(parsed.label))
        if (safe) out += `<img src="${escapeHtml(safe)}" alt="${alt}" style="${STYLE.img}">`
        else out += alt
        i = parsed.end
        continue
      }
    }

    // 链接 [text](url)
    if (char === '[') {
      const parsed = parseLinkAt(text, i)
      if (parsed) {
        const label = renderInline(parsed.label)
        out += anchor(parsed.url, label)
        i = parsed.end
        continue
      }
    }

    // <https://…> / <mailto:…> / <user@example.com>
    if (char === '<') {
      const close = text.indexOf('>', i + 1)
      if (close > i) {
        const inner = text.slice(i + 1, close)
        if (/^(https?:\/\/|mailto:)[^\s<>]+$/i.test(inner)) {
          const label = inner.replace(/^mailto:/i, '')
          out += anchor(inner, escapeHtml(label))
          i = close + 1
          continue
        }
        if (/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(inner)) {
          out += anchor(`mailto:${inner}`, escapeHtml(inner))
          i = close + 1
          continue
        }
      }
      out += '&lt;'
      i += 1
      continue
    }

    // 裸 URL
    if ((char === 'h' || char === 'H') && /^https?:\/\//i.test(text.slice(i, i + 8))) {
      const prev = i > 0 ? text[i - 1] : ''
      if (!/[A-Za-z0-9@]/.test(prev)) {
        const match = text.slice(i).match(/^https?:\/\/[^\s<>"'`]+/i)
        if (match) {
          let url = match[0]
          while (/[.,;:!?，。；：！？、]$/.test(url)) url = url.slice(0, -1)
          while (url.endsWith(')') && (url.match(/\)/g) ?? []).length > (url.match(/\(/g) ?? []).length) {
            url = url.slice(0, -1)
          }
          if (url.length > 8) {
            out += anchor(url, escapeHtml(url))
            i += url.length
            continue
          }
        }
      }
    }

    // 删除线 ~~text~~
    if (char === '~' && text[i + 1] === '~') {
      const end = text.indexOf('~~', i + 2)
      if (end > i + 2) {
        const inner = text.slice(i + 2, end)
        if (inner.trim()) {
          out += `<del style="${STYLE.del}">${renderInline(inner)}</del>`
          i = end + 2
          continue
        }
      }
    }

    // 强调 * / _
    if (char === '*' || char === '_') {
      let run = 1
      while (text[i + run] === char && run < 4) run += 1
      if (run >= 2) {
        const useThree = run >= 3
        const marker = char.repeat(useThree ? 3 : 2)
        const end = text.indexOf(marker, i + marker.length)
        if (end > i + marker.length) {
          const inner = text.slice(i + marker.length, end)
          if (inner.trim() && !/^\s/.test(inner) && !/\s$/.test(inner)) {
            const rendered = renderInline(inner)
            out += useThree
              ? `<strong style="${STYLE.strong}"><em style="${STYLE.em}">${rendered}</em></strong>`
              : `<strong style="${STYLE.strong}">${rendered}</strong>`
            i = end + marker.length
            continue
          }
        }
      }
      if (run === 1) {
        const nextChar = text[i + 1] ?? ''
        const prevChar = i > 0 ? text[i - 1] : ''
        const insideWord =
          char === '_' && /[A-Za-z0-9]/.test(prevChar) && /[A-Za-z0-9]/.test(nextChar)
        if (nextChar && !/\s/.test(nextChar) && !insideWord) {
          let j = i + 1
          let found = -1
          while (j < text.length) {
            if (text[j] === '\\') {
              j += 2
              continue
            }
            if (text[j] === '`') {
              const end = text.indexOf('`', j + 1)
              if (end > j) {
                j = end + 1
                continue
              }
            }
            if (text[j] === char) {
              if (text[j - 1] === char || text[j + 1] === char) {
                while (text[j + 1] === char) j += 1
                j += 1
                continue
              }
              const before = text[j - 1]
              const after = text[j + 1] ?? ''
              if (!/\s/.test(before) && !(char === '_' && /[A-Za-z0-9]/.test(after))) {
                found = j
                break
              }
            }
            j += 1
          }
          if (found > i + 1) {
            const inner = text.slice(i + 1, found)
            if (inner.trim()) {
              out += `<em style="${STYLE.em}">${renderInline(inner)}</em>`
              i = found + 1
              continue
            }
          }
        }
      }
      out += escapeHtml(char)
      i += 1
      continue
    }

    if (char === '\n') {
      out += '<br>'
      i += 1
      continue
    }

    out += escapeHtml(char)
    i += 1
  }
  return out
}

/** 从文本里粗略去掉内联标记（图片 alt 用）。 */
function stripInlineMarkdown(value) {
  return String(value ?? '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[`*_~]/g, '')
    .trim()
}

/** 解析 `[label](url)`；返回 label/url/结束位置，失败返回 null。 */
function parseLinkAt(text, open) {
  let depth = 0
  let close = -1
  for (let i = open; i < text.length; i += 1) {
    const char = text[i]
    if (char === '\\') {
      i += 1
      continue
    }
    if (char === '[') depth += 1
    else if (char === ']') {
      depth -= 1
      if (depth === 0) {
        close = i
        break
      }
    }
  }
  if (close < 0 || text[close + 1] !== '(') return null
  let i = close + 2
  while (i < text.length && /\s/.test(text[i])) i += 1
  let url = ''
  if (text[i] === '<') {
    const end = text.indexOf('>', i + 1)
    if (end < 0) return null
    url = text.slice(i + 1, end)
    i = end + 1
  } else {
    const start = i
    let parens = 0
    while (i < text.length) {
      const char = text[i]
      if (char === '\\') {
        i += 2
        continue
      }
      if (char === '(') {
        parens += 1
        i += 1
        continue
      }
      if (char === ')') {
        if (parens === 0) break
        parens -= 1
        i += 1
        continue
      }
      if (/\s/.test(char)) break
      i += 1
    }
    url = text.slice(start, i).replace(/\\([\\()])/g, '$1')
  }
  while (i < text.length && /\s/.test(text[i])) i += 1
  if (text[i] === '"' || text[i] === "'") {
    const quote = text[i]
    i += 1
    while (i < text.length && text[i] !== quote) {
      if (text[i] === '\\') i += 1
      i += 1
    }
    if (text[i] === quote) i += 1
    while (i < text.length && /\s/.test(text[i])) i += 1
  } else if (text[i] === '(') {
    let parens = 0
    while (i < text.length) {
      if (text[i] === '(') parens += 1
      else if (text[i] === ')') {
        parens -= 1
        if (parens === 0) {
          i += 1
          break
        }
      }
      i += 1
    }
    while (i < text.length && /\s/.test(text[i])) i += 1
  }
  if (text[i] !== ')') return null
  return { label: text.slice(open + 1, close), url, end: i + 1 }
}

function renderList(lines, start) {
  const first = matchListItem(lines[start])
  const base = first.indent
  const ordered = first.ordered
  const startNumber = ordered ? Number.parseInt(first.marker, 10) || 1 : 1
  const items = []
  let i = start

  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) {
      let j = i + 1
      while (j < lines.length && !lines[j].trim()) j += 1
      if (j >= lines.length) break
      const next = matchListItem(lines[j])
      const nextIsSameList = next && next.indent === base && next.ordered === ordered
      const nextIsNested = countIndent(lines[j]) > base
      if (nextIsSameList || nextIsNested) {
        i = j
        continue
      }
      break
    }

    const item = matchListItem(line)
    const indent = countIndent(line)
    if (item && item.indent === base && item.ordered === ordered) {
      items.push({ lines: [item.content], nested: [] })
      i += 1
      continue
    }
    if (items.length === 0) break

    if (item && item.indent > base) {
      const nestedBase = item.indent
      const nestedLines = []
      while (i < lines.length) {
        const current = lines[i]
        if (!current.trim()) {
          let j = i + 1
          while (j < lines.length && !lines[j].trim()) j += 1
          if (j < lines.length && countIndent(lines[j]) >= nestedBase) {
            nestedLines.push('')
            i += 1
            continue
          }
          break
        }
        const currentIndent = countIndent(current)
        if (currentIndent < nestedBase) break
        nestedLines.push(current.slice(nestedBase))
        i += 1
      }
      items.at(-1).nested.push(renderBlocks(nestedLines))
      continue
    }

    if (!item) {
      // 列表项的续行（lazy continuation）
      items.at(-1).lines.push(line.trim())
      i += 1
      continue
    }
    break
  }

  const tag = ordered ? 'ol' : 'ul'
  const style = ordered ? STYLE.ol : STYLE.ul
  const startAttr = ordered && startNumber !== 1 ? ` start="${startNumber}"` : ''
  let body = ''
  for (const item of items) {
    let content = renderInline(item.lines.join('\n'))
    const task = content.match(/^\[([ xX])\]\s+/)
    if (task) {
      content = content.replace(
        /^\[([ xX])\]\s+/,
        task[1].toLowerCase() === 'x' ? '<span style="color:#1a7f37;">☑</span> ' : '☐ ',
      )
    }
    body += `<li style="${STYLE.li}">${content}${item.nested.join('')}</li>\n`
  }
  return { html: `<${tag} style="${style}"${startAttr}>\n${body}</${tag}>`, next: i }
}

/** 逐行解析块级 Markdown，返回 HTML 片段。 */
function renderBlocks(lines) {
  const out = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) {
      i += 1
      continue
    }

    // 围栏代码块
    const fence = line.match(/^\s{0,3}(`{3,}|~{3,})/)
    if (fence) {
      const char = fence[1][0]
      const size = fence[1].length
      const closing = new RegExp(`^\\s{0,3}${char === '`' ? '`' : '~'}{${size},}\\s*$`)
      const body = []
      let j = i + 1
      while (j < lines.length && !closing.test(lines[j])) {
        body.push(lines[j])
        j += 1
      }
      out.push(
        `<pre style="${STYLE.pre}"><code style="${STYLE.preCode}">${escapeHtml(body.join('\n'))}</code></pre>`,
      )
      i = j < lines.length ? j + 1 : j
      continue
    }

    // 标题
    const heading = line.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/)
    if (heading) {
      const level = heading[1].length
      out.push(`<h${level} style="${STYLE.h[level]}">${renderInline(heading[2])}</h${level}>`)
      i += 1
      continue
    }

    // 分割线
    if (isHrStart(line)) {
      out.push(`<hr style="${STYLE.hr}">`)
      i += 1
      continue
    }

    // 引用块
    if (isQuoteStart(line)) {
      const quoted = []
      while (i < lines.length && isQuoteStart(lines[i])) {
        quoted.push(lines[i].replace(/^\s{0,3}>\s?/, ''))
        i += 1
      }
      out.push(`<blockquote style="${STYLE.blockquote}">\n${renderBlocks(quoted)}\n</blockquote>`)
      continue
    }

    // 表格
    if (isTableStart(lines, i)) {
      const header = splitTableRow(line)
      const aligns = splitTableRow(lines[i + 1]).map(cell => {
        const left = cell.startsWith(':')
        const right = cell.endsWith(':')
        return left && right ? 'center' : right ? 'right' : 'left'
      })
      i += 2
      const rows = []
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(splitTableRow(lines[i]))
        i += 1
      }
      const alignOf = index => `text-align:${aligns[index] ?? 'left'};`
      const headHtml = header
        .map(
          (cell, index) =>
            `<th style="${STYLE.th}${alignOf(index)}">${renderInline(cell)}</th>`,
        )
        .join('')
      const bodyHtml = rows
        .map(
          row =>
            `<tr>${header
              .map(
                (_cell, index) =>
                  `<td style="${STYLE.td}${alignOf(index)}">${renderInline(row[index] ?? '')}</td>`,
              )
              .join('')}</tr>`,
        )
        .join('\n')
      out.push(
        `<table style="${STYLE.table}" cellpadding="0" cellspacing="0">\n<thead><tr>${headHtml}</tr></thead>\n<tbody>${bodyHtml}</tbody>\n</table>`,
      )
      continue
    }

    // 列表
    if (isListStart(line) && matchListItem(line).indent <= 3) {
      const result = renderList(lines, i)
      out.push(result.html)
      i = result.next
      continue
    }

    // 段落：连续非空行直到空行或下一个块级结构
    const paragraph = [line]
    i += 1
    while (i < lines.length && lines[i].trim() && !startsBlock(lines, i)) {
      paragraph.push(lines[i])
      i += 1
    }
    out.push(`<p style="${STYLE.p}">${renderInline(paragraph.join('\n'))}</p>`)
  }
  return out.join('\n')
}

/** Markdown → HTML 片段（不含完整文档外壳，便于测试/复用）。 */
export function renderMarkdownFragment(markdown) {
  const lines = String(markdown ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
  return renderBlocks(lines)
}

/** Markdown → 可直接作为邮件 html 部分的完整 HTML 文档（内联样式，无脚本）。 */
export function renderMarkdownEmail(markdown) {
  const fragment = renderMarkdownFragment(markdown)
  return [
    '<!doctype html>',
    '<html lang="zh-CN">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '</head>',
    `<body style="${STYLE.body}">`,
    `<div style="${STYLE.container}">`,
    fragment,
    '</div>',
    '</body>',
    '</html>',
  ].join('\n')
}
