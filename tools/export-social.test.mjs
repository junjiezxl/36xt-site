import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { exportSocial, listArticles, repoRoot } from './export-social.mjs'

function zipNames(zipPath) {
  const buf = fs.readFileSync(zipPath)
  const names = []
  let offset = 0
  while (offset + 30 <= buf.length && buf.readUInt32LE(offset) === 0x04034b50) {
    const nameLen = buf.readUInt16LE(offset + 26)
    const extraLen = buf.readUInt16LE(offset + 28)
    const compSize = buf.readUInt32LE(offset + 18)
    names.push(buf.subarray(offset + 30, offset + 30 + nameLen).toString('utf8'))
    offset += 30 + nameLen + extraLen + compSize
  }
  return names
}

const CODES = ['CJV889', 'LPJL4ERW']

function readTree(dir) {
  const chunks = []
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const abs = path.join(current, entry.name)
      if (entry.isDirectory()) walk(abs)
      else chunks.push(fs.readFileSync(abs, 'utf8'))
    }
  }
  walk(dir)
  return chunks.join('\n').replace(/http:\/\/www\.w3\.org\/2000\/svg/g, '')
}

test('za-bank 导出是改写稿，不含邀请码、网址和完整步骤', () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'xt-export-'))
  const result = exportSocial('za-bank', { outDir: parent })
  const blob = readTree(result.outDir)
  const xhsTitleLines = fs.readFileSync(path.join(result.outDir, '小红书', '标题.txt'), 'utf8').split(/\r?\n/).filter((line) => line && line !== '备选：')
  const xhsTitle = xhsTitleLines[0]
  const xhsBody = fs.readFileSync(path.join(result.outDir, '小红书', '正文.txt'), 'utf8')
  const images = fs.readdirSync(path.join(result.outDir, '小红书', '图片槽位')).filter((name) => name.endsWith('.svg'))

  for (const code of CODES) assert.equal(blob.includes(code), false, code)
  assert.equal(/36xt\.com/i.test(blob), false)
  assert.equal(/https?:\/\//i.test(blob), false)
  assert.equal(blob.includes('税号即身份证号'), false)
  assert.equal(blob.includes('19.9%'), false)
  for (const line of xhsTitleLines) assert.ok([...line].length <= 20, line)
  assert.ok([...xhsBody].length <= 1000)
  assert.match(xhsBody, /公众号/)
  assert.match(xhsBody, /邀请码/)
  assert.match(blob, /先看结论/)
  assert.ok(images.length >= 2 && images.length <= 9)
  assert.ok(fs.existsSync(result.zipPath))

  const listing = zipNames(result.zipPath).join('\n')
  assert.match(listing, /微信公众号\/正文\.html/)
  assert.match(listing, /小红书\/正文\.txt/)
  assert.match(listing, /小红书\/图片槽位\/01-封面\.svg/)
})

test('多篇教程都能导出，且蚂蚁银行稿不带邀请码', () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'xt-export-'))
  const inputs = [
    'za-bank',
    'ant-bank-macau',
    'ph-dito',
    'uk-giffgaff',
    'ifast-global-bank',
    'docs/broker/ibkr-guide.md',
    'docs/bank/index.md'
  ]
  for (const input of inputs) {
    const result = exportSocial(input, { outDir: parent })
    const blob = readTree(result.outDir)
    assert.equal(/36xt\.com/i.test(blob), false, input)
    assert.equal(/https?:\/\//i.test(blob), false, input)
    for (const code of CODES) assert.equal(blob.includes(code), false, `${input} ${code}`)
    const title = fs.readFileSync(path.join(result.outDir, '小红书', '标题.txt'), 'utf8').split(/\r?\n/)[0]
    const body = fs.readFileSync(path.join(result.outDir, '小红书', '正文.txt'), 'utf8')
    assert.ok([...title].length <= 20, `${input} ${title}`)
    assert.ok([...body].length <= 1000, input)
    assert.match(body, /不提供代开/)
  }
  const dito = exportSocial('ph-dito', { outDir: parent })
  const ditoBody = fs.readFileSync(path.join(dito.outDir, '小红书', '正文.txt'), 'utf8')
  assert.equal(ditoBody.includes('不要立刻关闭页面'), false)
  assert.equal(ditoBody.includes('7989'), false)
  assert.match(ditoBody, /79~89/)
})

test('可选 frontmatter 能覆盖关键词，不写也能导出', () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'xt-export-'))
  const file = path.join(parent, 'custom.md')
  fs.writeFileSync(file, `---
title: 示例银行开户
socialKeyword: 示例银行
socialHook: 这是自定义的一句判断，用来测试钩子。
socialTags: 示例银行, 境外账户
---

# 示例银行开户教程

先看结论，再决定要不要办。

## 一、常见问题

| 问题 | 结论 |
| :--- | :--- |
| 人要到场吗？ | 要。必须本人到场办理。 |

## 二、准备材料

- [x] **护照**：有效期 6 个月以上

## 三、办理步骤

1. 打开官方 App，按页面一路点到提交。这一句不应该出现在平台稿里。
`, 'utf8')
  const result = exportSocial(file, { outDir: path.join(parent, 'out') })
  const body = fs.readFileSync(path.join(result.outDir, '微信公众号', '正文.txt'), 'utf8')
  assert.match(body, /自定义的一句判断/)
  assert.match(body, /示例银行/)
  assert.equal(body.includes('按页面一路点到提交'), false)
  assert.match(fs.readFileSync(path.join(result.outDir, '小红书', '话题标签.txt'), 'utf8'), /#示例银行/)
})

test('并列对比表按列名保留，不把两列当成问答', () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'xt-export-'))
  const result = exportSocial('ccb-asia', { outDir: parent })
  const body = fs.readFileSync(path.join(result.outDir, '小红书', '正文.txt'), 'utf8')
  assert.equal(body.includes('更适合：不太适合'), false)
  assert.match(body, /更适合：近期本来就要去香港/)
  assert.match(body, /不太适合：近期不能出境/)
  assert.equal(body.includes('更适合：近期不能出境'), false)
})

test('--list 能列出众安教程', () => {
  const listed = listArticles(repoRoot).map((file) => path.basename(file))
  assert.ok(listed.includes('za-bank.md'))
  assert.equal(listed.includes('template.md'), false)
})
