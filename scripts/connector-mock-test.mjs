#!/usr/bin/env node
/**
 * MailConnector 的 mock 测试：不连真实邮箱。
 *
 * 覆盖：Provider 加载（内置/外部模块）、轮询 → onMail、自愈过滤（自己/自动回复）、
 * dedupe + 游标跨实例持久化、send/downloadAttachment/status/testConnection 转发。
 *
 * 用法：node scripts/connector-mock-test.mjs
 */
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MailConnector } from '../lib/connector.js'
import ImapSmtpProvider from '../providers/imap-smtp/index.js'
import { resolveProviderSpec } from '../lib/providers.js'
import { setLogFile } from '../lib/log.js'

const here = fileURLToPath(new URL('.', import.meta.url))
const mockModule = resolve(here, 'fixtures/mock-provider.mjs')
const workspace = await mkdtemp(join(tmpdir(), 'dsh-mail-connector-test-'))
const stateFile = join(workspace, '_state', 'mail-state.json')
setLogFile(join(workspace, '_logs', 'plugin.log'))

const messages = [
  { uid: 10, from: 'owner@example.com', subject: '第一封', text: 'hello one', messageId: '<c1@x>' },
  { uid: 11, from: 'owner@example.com', subject: '第二封', text: 'hello two', messageId: '<c2@x>' },
  { uid: 12, from: 'mock@example.com', subject: '自己发的', text: 'self', messageId: '<c3@x>' },
  { uid: 13, from: 'owner@example.com', subject: '自动回复', text: 'auto', messageId: '<c4@x>', autoSubmitted: true },
]

function makeConnector(configPatch, delivered) {
  const config = {
    provider: { id: 'mock', module: mockModule, config: { messages: configPatch.messages ?? messages } },
    stateFile,
    pollSeconds: 999,
    maxAttachmentMB: 10,
    ...configPatch,
  }
  return new MailConnector({
    config,
    ctx: { logger: {} },
    onMail: async mail => {
      delivered.push(mail)
    },
  })
}

// 1. Provider 规格解析：旧配置兼容 + 新配置
assert.deepEqual(resolveProviderSpec({}).id, 'imap-smtp')
assert.deepEqual(resolveProviderSpec({ provider: { id: 'mock', module: '/tmp/x.mjs' } }).module, '/tmp/x.mjs')
assert.equal(resolveProviderSpec({ provider: { id: 'mock', config: { a: 1 } } }).config.a, 1)

// 2. 首轮轮询：只投递白名单外的过滤由桥负责，这里验证 self / auto-submitted 被 connector 过滤
{
  const delivered = []
  const connector = makeConnector({}, delivered)
  await connector.start()
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(delivered.length, 2, '只应投递两封正常邮件')
  assert.deepEqual(delivered.map(mail => mail.subject), ['第一封', '第二封'])
  assert.equal(delivered[0].text, 'hello one')
  assert.equal(connector.status().processed, 4, '被过滤的邮件也应记为已处理')
  assert.equal(connector.status().lastUid, 13)
  assert.equal(connector.status().providerId, 'mock')
  assert.equal(connector.status().user, 'mock@example.com')

  // 新增一封后继续轮询：只投递新的
  connector.provider.messages.push({ uid: 14, from: 'owner@example.com', subject: '第三封', text: 'three', messageId: '<c5@x>' })
  await connector.poll()
  assert.equal(delivered.length, 3)
  assert.equal(delivered[2].subject, '第三封')

  // 3. 发送 / 附件 / 状态转发
  const sent = await connector.send({ to: 'owner@example.com', subject: 'Re: x', text: 'reply' })
  assert.equal(sent.ref, 'sent-1')
  const downloaded = await connector.downloadAttachment({ uid: 10, name: 'a.txt', destDir: join(workspace, '_attachments') })
  assert.equal(downloaded.name, 'a.txt')
  assert.equal(await readFile(downloaded.path, 'utf8'), 'abc')
  const tested = await connector.testConnection()
  assert.equal(tested.messages, 5)

  await connector.stop()
  assert.equal(connector.provider, undefined)
}

// 4. 跨实例：游标 + dedupe 持久化，重启后不重复投递
{
  const delivered = []
  const restarted = makeConnector({ messages: [...messages, { uid: 15, from: 'owner@example.com', subject: '重启后新信', text: 'new', messageId: '<c6@x>' }] }, delivered)
  await restarted.start()
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(delivered.length, 1, '重启后只应投递重启期间的新邮件')
  assert.equal(delivered[0].subject, '重启后新信')
  await restarted.stop()
}

// 5. 未知内置 Provider 报错
{
  const broken = new MailConnector({
    config: { provider: { id: 'does-not-exist' }, stateFile: join(workspace, 'unused.json') },
    ctx: { logger: {} },
    onMail: async () => {},
  })
  await assert.rejects(() => broken.start(), /未知 Provider/)
}

// 6. Provider 自定义账号解析（不联网）：凭据来自 Host，mailcli 作为回退
{
  const provider = new ImapSmtpProvider()
  const custom = provider.resolveMailConfig({
    user: 'me@example.com',
    password: 'secret',
    from: '',
    imap: { host: 'imap.example.com', port: 993, secure: true, mailbox: 'INBOX/DSH' },
    smtp: { host: 'smtp.example.com', port: 465, secure: true },
  })
  assert.equal(custom.user, 'me@example.com')
  assert.equal(custom.from, 'me@example.com')
  assert.equal(custom.imap.mailbox, 'INBOX/DSH')
  assert.equal(custom.smtp.auth.pass, 'secret')
  assert.equal(provider.resolveMailConfig({ mailcliConfig: '~/.mailcli.json' }), undefined, '没有账号字段时应回退 mailcli')
}

console.log('connector mock test OK')
console.log('  轮询/过滤/去重/持久化/转发 全部通过')
