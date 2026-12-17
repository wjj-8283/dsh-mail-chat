#!/usr/bin/env node
/**
 * Markdown → HTML 邮件渲染器测试（不发邮件、不联网）。
 *
 * 覆盖：标题/加粗/斜体/行内代码/围栏代码/列表（含嵌套与任务项）/引用/表格/分割线/链接，
 *       原始 HTML 转义、危险协议链接降级、邮件内外壳与内联样式。
 *
 * 用法：node scripts/markdown-test.mjs
 */
import assert from 'node:assert/strict'
import { escapeHtml, renderMarkdownEmail, renderMarkdownFragment } from '../lib/markdown.js'

// 1. 基础块级与行内语法
{
  const md = [
    '# 一级标题',
    '',
    '这是 **加粗** 和 *斜体* 以及 `inline code`。',
    '',
    '```js',
    'const x = "<script>alert(1)</script>"',
    '```',
    '',
    '- 项目一',
    '  - 嵌套项',
    '- [x] 已完成',
    '- [ ] 未完成',
    '',
    '1. 第一步',
    '2. 第二步',
    '',
    '> 引用内容',
    '',
    '| 名称 | 值 |',
    '| --- | :---: |',
    '| a | **b** |',
    '',
    '---',
  ].join('\n')
  const html = renderMarkdownFragment(md)
  assert.ok(html.includes('<h1'), '标题应渲染为 h1')
  assert.ok(html.includes('<strong'), '加粗应渲染')
  assert.ok(html.includes('<em'), '斜体应渲染')
  assert.ok(html.includes('>inline code</code>'), '行内代码应渲染')
  assert.ok(html.includes('<pre'), '围栏代码应渲染为 pre')
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), '代码块里的 HTML 必须转义')
  assert.ok(html.includes('<ul'), '无序列表应渲染')
  assert.ok(html.includes('嵌套项'), '嵌套列表项应保留')
  assert.ok(html.includes('☑'), '已完成任务项应渲染')
  assert.ok(html.includes('☐'), '未完成任务项应渲染')
  assert.ok(html.includes('<ol'), '有序列表应渲染')
  assert.ok(html.includes('<blockquote'), '引用应渲染')
  assert.ok(html.includes('引用内容'))
  assert.ok(html.includes('<table'), '表格应渲染')
  assert.ok(html.includes('<th'), '表头应渲染')
  assert.ok(html.includes('<td'), '表格数据应渲染')
  assert.ok(html.includes('text-align:center'), '表格对齐应保留')
  assert.ok(html.includes('<hr'), '分割线应渲染')
  assert.ok(html.includes('style="'), '邮件 HTML 应用内联样式')
}

// 2. 链接与自动链接
{
  const html = renderMarkdownFragment(
    '[链接](https://example.com/a?b=1&c=2 "标题") 和 <https://auto.example/x> 以及 https://bare.example/y。',
  )
  assert.ok(html.includes('href="https://example.com/a?b=1&amp;c=2"'), '普通链接应转义 &')
  assert.ok(html.includes('>链接</a>'))
  assert.ok(html.includes('href="https://auto.example/x"'), '尖括号自动链接应渲染')
  assert.ok(html.includes('href="https://bare.example/y"'), '裸 URL 应自动链接')
  assert.ok(!html.includes('。.</a>'), '裸 URL 不应吞掉中文标点')
  const mail = renderMarkdownFragment('<owner@example.com>')
  assert.ok(mail.includes('href="mailto:owner@example.com"'), '邮箱自动链接应渲染')
}

// 3. 安全：原始 HTML 与危险协议
{
  const html = renderMarkdownFragment(
    '<script>alert(1)</script> <img src=x onerror=alert(1)> [点我](javascript:alert(1)) [数据](data:text/html,x) [安全](https://ok.example)',
  )
  assert.ok(!html.includes('<script'), '原始 script 标签必须转义')
  assert.ok(!html.includes('<img src=x'), '原始 img 标签必须转义')
  assert.ok(!/href="javascript:/i.test(html), 'javascript: 链接不得进入 href')
  assert.ok(!/href="data:/i.test(html), 'data: 链接不得进入 href')
  assert.ok(html.includes('href="https://ok.example"'), '安全链接保留')
  assert.ok(html.includes('&lt;script&gt;'), '转义后的文本可见')
}

// 4. 特殊字符与转义
{
  assert.equal(escapeHtml(`<a href="x">'&`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;')
  const html = renderMarkdownFragment('a < b & c > d\n第二行')
  assert.ok(html.includes('&lt;'), '< 必须转义')
  assert.ok(html.includes('&amp;'), '& 必须转义')
  assert.ok(html.includes('<br>'), '段内换行应保留为 br')
}

// 5. 完整邮件外壳
{
  const html = renderMarkdownEmail('## 你好\n\n世界')
  assert.ok(html.startsWith('<!doctype html>'), '应为完整 HTML 文档')
  assert.ok(html.includes('<meta charset="utf-8">'), '应声明 UTF-8')
  assert.ok(html.includes('<h2'), '正文应渲染')
  assert.ok(!html.includes('<script'), '邮件 HTML 不应包含脚本')
  assert.ok(html.includes('max-width:760px'), '应包含容器内联样式')
  const codeHtml = renderMarkdownEmail('`x` and\n\n```\ny\n```')
  assert.ok(!/style="[^"]*"[A-Za-z]/.test(codeHtml), 'style 属性内不能嵌套双引号（会截断属性）')
  assert.ok(!codeHtml.includes('"Liberation Mono"'), '字体名应使用单引号')
}

console.log('✓ markdown 渲染测试全部通过')
