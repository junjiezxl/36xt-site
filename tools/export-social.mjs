/**
 * 从 docs/ 下的一篇教程，生成本地的微信公众号稿和小红书图文包。
 * 只写文件夹和 zip，不调用微信草稿接口，也不调用小红书接口。
 *
 * 用法：node tools/export-social.mjs <路径或短名>
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { crc32, deflateRawSync } from 'node:zlib'

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const WECHAT_DIR = '微信公众号'
const XHS_DIR = '小红书'
const IMG_DIR = '图片槽位'
const XHS_TITLE_MAX = 20
const XHS_BODY_MAX = 1000
const WECHAT_BODY_MAX = 1600
const IMAGE_MAX = 9

const BRIDGE = '下面是压缩后的判断和避坑，方便你决定要不要继续了解。完整步骤和邀请码不在这篇里。'
const COMPLIANCE = '仅供合法留学、商旅、海淘和个人合规跨境学习参考。不提供代开、租号或账户买卖，不涉及非法换汇。收费、额度和活动以机构官方当时页面为准。'

const SECTION_TAGS = {
  bank: ['香港银行卡', '境外账户'],
  sim: ['海外手机卡', '保号卡'],
  roadmap: ['出海指南', '数字游民'],
  broker: ['港美股', '券商']
}

const DEFAULT_CONFIG = {
  brandName: '36星途',
  brandSlogan: '探索世界，连接未来',
  wechatAccountName: '36星途',
  outputDir: 'export'
}

export function loadConfig(root = repoRoot) {
  const file = path.join(root, 'tools', 'export.config.json')
  const config = { ...DEFAULT_CONFIG }
  if (fs.existsSync(file)) {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    for (const key of Object.keys(DEFAULT_CONFIG)) {
      if (typeof parsed[key] === 'string' && parsed[key].trim()) config[key] = parsed[key].trim()
    }
  }
  if (/36xt\.com|https?:/i.test(config.wechatAccountName)) {
    throw new Error('公众号名称不能写成网址。请修改 tools/export.config.json 里的 wechatAccountName。')
  }
  return config
}

function chars(value) {
  return [...String(value ?? '')]
}

function charLen(value) {
  return chars(value).length
}

export function clip(value, max) {
  const all = chars(String(value ?? '').replace(/\s+/g, ' ').trim())
  if (all.length <= max) return all.join('')
  let joined = all.slice(0, max).join('')
  const stop = Math.max(joined.lastIndexOf('。'), joined.lastIndexOf('！'), joined.lastIndexOf('？'))
  if (stop >= Math.floor(max * 0.4)) return joined.slice(0, stop + 1)
  const soft = Math.max(joined.lastIndexOf('，'), joined.lastIndexOf('；'), joined.lastIndexOf('、'))
  if (soft >= Math.floor(max * 0.6)) joined = joined.slice(0, soft)
  return `${joined.replace(/[，、；：:\s]+$/g, '')}…`
}

function xmlEscape(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&apos;'
  })[ch])
}

function stripEmoji(value) {
  return String(value ?? '')
    .replace(/\p{Extended_Pictographic}/gu, '')
    .replace(/[\uFE0E\uFE0F\u200D\u20E3]/g, '')
    .trim()
}

function stripInline(value) {
  return String(value ?? '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<\/?[^>]+>/g, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/(?<![\w])\*([^*\n]+)\*(?![\w])/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

export function collectSecretCodes(raw) {
  const codes = new Set()
  const stop = new Set(['SWIFT', 'VISA', 'MASTERCARD', 'GOOGLE', 'APPLE', 'WECHAT', 'PAYPAL', 'GITHUB', 'PDF', 'FPS'])
  const add = (code) => {
    if (!code || !/^[A-Za-z0-9]{4,16}$/.test(code)) return
    if (!/\d/.test(code) && !(code.length >= 6 && code === code.toUpperCase())) return
    if (stop.has(code.toUpperCase())) return
    codes.add(code)
  }
  for (const match of raw.matchAll(/code\s*=\s*["']([A-Za-z0-9]+)["']/g)) add(match[1])
  for (const match of raw.matchAll(/(?:邀请码|推荐码|优惠码)[^A-Za-z0-9]{0,16}([A-Z][A-Z0-9]{3,15})/g)) add(match[1])
  for (const match of raw.matchAll(/邀请码|推荐码|优惠码/g)) {
    const window = raw.slice(match.index, match.index + 80)
    for (const coded of window.matchAll(/`([A-Za-z0-9]{4,16})`/g)) add(coded[1])
  }
  return codes
}

export function scrub(text, codes = new Set()) {
  let output = stripInline(text)
  output = output.replace(/https?:\/\/\S+/gi, '')
  output = output.replace(/\b36xt\.com\b/gi, '')
  output = output.replace(/(?:邀请码|推荐码|优惠码)\s*[：:为是]?\s*[A-Za-z0-9]{4,16}/g, '邀请码见完整版')
  for (const code of codes) {
    if (code.length >= 4) output = output.split(code).join('')
  }
  output = output.replace(/（\s*）/g, '').replace(/\(\s*\)/g, '')
  output = output.replace(/\s{2,}/g, ' ').trim()
  return output
}

function isMetaNote(text) {
  return /核实日期|最后更新|更新日期|本文核实|政策会调整|不放置任何邀请码|待验证/.test(text)
}

function isRiskyHowTo(text) {
  const risky = /代开|租号|买卖账户|出售账户|收购账户|非法换汇|地下钱庄|对敲|洗钱|伪造|篡改/
  const negation = /不要|勿|严禁|别|不是|不可|不能|拒绝|风险|违法|触犯|官方途径|冻结|后果/
  return risky.test(text) && !negation.test(text)
}

function parseFrontmatter(raw) {
  if (!raw.startsWith('---')) return { data: {}, body: raw }
  const end = raw.indexOf('\n---', 3)
  if (end < 0) return { data: {}, body: raw }
  const data = {}
  for (const line of raw.slice(3, end).split(/\r?\n/)) {
    if (!line || /^\s/.test(line) || line.trim().startsWith('-')) continue
    const match = line.match(/^([A-Za-z0-9_]+):\s*(.*)$/)
    if (!match) continue
    let value = match[2].trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    data[match[1]] = value
  }
  return { data, body: raw.slice(end + 4).replace(/^\r?\n/, '') }
}

function parseTableRow(line) {
  const trimmed = line.trim()
  const parts = trimmed.split('|')
  if (trimmed.startsWith('|')) parts.shift()
  if (trimmed.endsWith('|')) parts.pop()
  return parts.map((cell) => cell.trim())
}

function isAlignRow(row) {
  return row.length > 0 && row.every((cell) => /^:?-{3,}:?$/.test(cell.replace(/\s/g, '')))
}

function isHeaderRow(row) {
  const head = (row[0] || '').replace(/\s/g, '')
  if (!head || /[。！？]/.test(head)) return false
  return /^(问题|项目|对比|维度|材料|方式|特点|说明|结论|费用|渠道|卡种|步骤)/.test(head)
}

function isParallelComparisonHeader(row) {
  if (!row || row.length < 2 || isHeaderRow(row)) return false
  const heads = row.map((cell) => cell.replace(/\s/g, ''))
  if (heads.some((head) => !head || charLen(head) > 8 || /[。！？]/.test(head))) return false
  return heads.filter((head) => /适合|优点|缺点|优势|劣势/.test(head)).length >= 2
}

function comparisonPairs(header, dataRows) {
  const pairs = []
  for (const row of dataRows) {
    for (let index = 0; index < header.length; index += 1) {
      if (!header[index] || !row[index]) continue
      pairs.push([header[index], row[index]])
    }
  }
  return pairs
}

function itemLabel(item) {
  const before = stripEmoji(item).split(/[：:]/)[0].replace(/[（(].*$/, '').replace(/\s+/g, '').trim()
  if (charLen(before) < 2 || charLen(before) > 14) return ''
  return before
}

function sectionOf(sourcePath) {
  const parts = sourcePath.split(/[/\\]/)
  const index = parts.lastIndexOf('docs')
  if (index >= 0 && parts[index + 1] && !parts[index + 1].endsWith('.md')) return parts[index + 1]
  return ''
}

function slugOf(sourcePath) {
  const base = path.basename(sourcePath, '.md')
  if (base.toLowerCase() === 'index') return path.basename(path.dirname(sourcePath))
  return base
}

export function extractArticle(raw, sourcePath) {
  const codes = collectSecretCodes(raw)
  const { data, body } = parseFrontmatter(raw)
  const lines = body.split(/\r?\n/)
  let h1 = ''
  const headings = []
  let firstParagraph = ''
  let conclusionRows = null
  const materialLabels = []
  const admonitions = []
  const riskItems = []

  let inFence = false
  let inComponent = false
  let admon = null
  let paragraph = []
  let tableLines = []
  let inTable = false
  let skipSection = false
  let collectingMaterials = false
  let collectingRisks = false

  const flushParagraph = () => {
    if (!paragraph.length) return
    const text = scrub(paragraph.join(' '), codes)
    paragraph = []
    if (!text || isMetaNote(text) || isRiskyHowTo(text)) return
    if (!firstParagraph) firstParagraph = text
  }

  const flushTable = () => {
    if (!tableLines.length) return
    const rows = tableLines.map(parseTableRow).filter((row) => row.length >= 2 && !isAlignRow(row))
    tableLines = []
    inTable = false
    if (!rows.length || skipSection) return
    if (isParallelComparisonHeader(rows[0])) {
      if (!conclusionRows) {
        conclusionRows = comparisonPairs(rows[0], rows.slice(1)).map((row) => row.map((cell) => scrub(cell, codes)))
      }
      return
    }
    const header = isHeaderRow(rows[0]) ? rows[0][0] : ''
    const dataRows = isHeaderRow(rows[0]) ? rows.slice(1) : rows
    if (/材料/.test(header) && materialLabels.length === 0) {
      for (const row of dataRows) {
        const label = itemLabel(scrub(row[0], codes))
        if (label && !materialLabels.includes(label)) materialLabels.push(label)
        if (materialLabels.length >= 4) break
      }
      return
    }
    if (!conclusionRows) conclusionRows = dataRows.map((row) => row.map((cell) => scrub(cell, codes)))
  }

  for (const rawLine of lines) {
    const line = rawLine.replace(/\s+$/, '')
    const trim = line.trim()

    if (trim.startsWith('```')) {
      flushParagraph()
      inFence = !inFence
      continue
    }
    if (inFence) continue

    if (!inComponent && /^<[A-Z][\w.]*/.test(trim)) inComponent = true
    if (inComponent) {
      flushParagraph()
      if (trim.endsWith('/>') || /^<\/[A-Z]/.test(trim)) inComponent = false
      continue
    }

    if (trim.startsWith('<!--') || /^<\/?[a-zA-Z!]/.test(trim)) {
      flushParagraph()
      continue
    }

    if (trim.startsWith(':::')) {
      flushParagraph()
      flushTable()
      if (admon) {
        if (!admon.ignored) admonitions.push(admon)
        admon = null
      } else {
        const match = trim.match(/^:::+\s*(\w+)?\s*(.*)$/)
        admon = {
          type: (match?.[1] || 'note').toLowerCase(),
          title: scrub(match?.[2] || '', codes),
          lines: [],
          ignored: skipSection
        }
      }
      continue
    }
    if (admon) {
      if (trim) admon.lines.push(scrub(trim.replace(/^>\s?/, '').replace(/^[-*]\s+/, '').replace(/^\d+\.\s+/, ''), codes))
      continue
    }

    if (trim.startsWith('|')) {
      flushParagraph()
      inTable = true
      tableLines.push(trim)
      continue
    }
    if (inTable) flushTable()

    const heading = trim.match(/^(#{1,3})\s+(.+)$/)
    if (heading) {
      flushParagraph()
      flushTable()
      const level = heading[1].length
      const text = stripEmoji(scrub(heading[2], codes))
      if (level === 1 && !h1) h1 = text
      else headings.push({ level, text })
      if (level === 2) {
        skipSection = /奖励|优惠|羊毛|步骤|流程|入金/.test(text)
        collectingMaterials = /准备|材料|清单/.test(text) && !skipSection
        collectingRisks = /风控|避坑|红线/.test(text) && !skipSection
      }
      continue
    }

    if (!trim || trim === '---' || /^!\[[^\]]*\]\(/.test(trim)) {
      flushParagraph()
      continue
    }

    if (trim.startsWith('>')) {
      flushParagraph()
      const quote = scrub(trim.replace(/^>\s?/, ''), codes)
      if (quote && !firstParagraph && !isMetaNote(quote) && !isRiskyHowTo(quote)) firstParagraph = quote
      continue
    }

    const list = trim.match(/^(?:[-*]|\d+\.)\s+(.*)$/)
    if (list) {
      flushParagraph()
      const item = scrub(list[1].replace(/^\[[ xX]\]\s*/, ''), codes)
      if (!item || isRiskyHowTo(item)) continue
      if (collectingMaterials && materialLabels.length < 4 && !/^\s/.test(line)) {
        const label = itemLabel(item)
        if (label && !materialLabels.includes(label)) materialLabels.push(label)
      } else if (collectingRisks && riskItems.length < 4) {
        const label = itemLabel(item)
        if (label) riskItems.push(label)
      }
      continue
    }

    paragraph.push(trim)
  }
  flushParagraph()
  flushTable()
  if (admon) admonitions.push(admon)

  return {
    sourcePath,
    slug: slugOf(sourcePath),
    section: sectionOf(sourcePath),
    frontmatter: data,
    h1: h1 || data.title || data.description || slugOf(sourcePath),
    firstParagraph,
    headings,
    conclusionRows,
    materials: materialLabels.slice(0, 4),
    admonitions,
    riskItems,
    codes
  }
}

export function shortName(h1) {
  const place = String(h1).match(/（([\u4e00-\u9fff]{2,4})）/)
  let text = String(h1).replace(/（[^）]*）|\([^)]*\)/g, '')
  text = text.replace(/(?:邀请码|推荐码|优惠码)[^，。；\n]*/g, '')
  text = text.split(/[：:+|｜]/)[0]
  text = text.replace(/(远程)?(开户)?(图文)?(教程|指南|攻略|全流程|实操|保姆级)/g, '')
  text = stripEmoji(text).replace(/\s+/g, ' ').trim().replace(/(开户|申请|办理)$/g, '').trim()
  const bank = text.match(/[\u4e00-\u9fff]{2,8}银行/)
  if (bank) {
    if (place && /澳门|香港|英国|菲律宾/.test(place[1])) {
      const withPlace = `${bank[0]}（${place[1]}）`
      if (charLen(withPlace) <= 12) return withPlace
    }
    return bank[0]
  }
  if (charLen(text) <= 12) return text || '这篇教程'
  const chinese = text.match(/[\u4e00-\u9fff]{2,8}/)
  const brand = text.match(/[A-Za-z][A-Za-z0-9]{1,12}/)
  if (chinese && brand && charLen(chinese[0] + brand[0]) <= 12) return chinese[0] + brand[0]
  if (!chinese && brand) {
    let acc = ''
    for (const token of text.split(' ').filter(Boolean)) {
      const next = acc ? `${acc} ${token}` : token
      if (charLen(next) > 12) break
      acc = next
    }
    if (acc) return acc
  }
  if (chinese) return chinese[0]
  return chars(text).slice(0, 12).join('')
}

function tidyFact(text, max) {
  const parts = String(text ?? '').split(/(?<=[。！？])/).map((part) => part.trim()).filter(Boolean)
  const expanded = parts.length >= 2 && charLen(parts[0]) <= 8 ? `${parts[0]}${parts[1]}` : String(text ?? '')
  return clip(expanded, max)
}

function tidyLabel(text, max) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (charLen(value) <= max) return value
  const beforeParen = value.split(/[（(]/)[0].trim()
  if (charLen(beforeParen) >= 2 && charLen(beforeParen) <= max) return beforeParen
  const parts = value.split(/\s*\/\s*/).map((part) => part.trim()).filter(Boolean)
  let acc = ''
  for (const part of parts) {
    const next = acc ? `${acc} / ${part}` : part
    if (charLen(next) > max) break
    acc = next
  }
  if (acc) return acc
  return clip(value, max).replace(/…$/, '')
}

function conclusionsFrom(rows) {
  if (!rows) return []
  const list = []
  for (const row of rows) {
    const question = tidyLabel(row[0] || '', 18)
    const answer = tidyFact(row[1] || '', 40)
    if (charLen(question) < 2 || charLen(answer) < 1) continue
    if (/邀请码|推荐码|优惠码/.test(`${question}${answer}`)) continue
    if (isRiskyHowTo(`${question}${answer}`)) continue
    list.push({ q: question, a: answer })
    if (list.length >= 3) break
  }
  return list
}

function focusWarning(title) {
  const text = stripEmoji(title)
  const parts = text.split(/[：:]/)
  if (parts.length >= 2 && /警示|注意|提醒|红线|避坑/.test(parts[0])) {
    const rest = parts.slice(1).join('：').trim()
    if (charLen(rest) >= 4) return rest
  }
  return text
}

function pitfallsFrom(article) {
  const list = []
  const push = (title, detail = '') => {
    const cleanTitle = clip(focusWarning(title), 40).replace(/[；;]$/g, '')
    if (charLen(cleanTitle) < 2) return
    if (/待验证|邀请码|推荐码/.test(cleanTitle)) return
    if (isRiskyHowTo(`${cleanTitle}${detail}`)) return
    if (list.some((item) => item.title === cleanTitle)) return
    list.push({ title: cleanTitle, detail: clip(detail, 42) })
  }
  for (const admon of article.admonitions) {
    if (admon.type !== 'warning' && admon.type !== 'danger') continue
    const lines = admon.lines.filter((line) => line && !isMetaNote(line) && !isRiskyHowTo(line))
    const genericTitle = /^(关于|注意|提醒|说明|请注意)/.test(admon.title || '')
    const titleIsLabel = charLen(stripEmoji(admon.title || '')) <= 16 && !/[。！？]/.test(admon.title || '')
    if (genericTitle && lines[0]) {
      push(lines[0])
    } else if (titleIsLabel && lines.length >= 2) {
      for (const line of lines) {
        push(line)
        if (list.length >= 3) return list
      }
      continue
    } else {
      push(admon.title || lines[0] || '', admon.title && !genericTitle ? (lines[0] || '') : '')
    }
    if (list.length >= 3) return list
  }
  for (const item of article.riskItems) {
    push(item)
    if (list.length >= 3) break
  }
  return list
}

function outlineFrom(headings) {
  const names = []
  for (const heading of headings) {
    if (heading.level !== 2) continue
    let name = heading.text.replace(/^[一二三四五六七八九十0-9]+[、.．]\s*/, '')
    name = name.split(/[（(：:]/)[0].replace(/\s+/g, '').replace(/[？?。！!]+$/g, '').trim()
    if (!name || /更新|目录|奖励|优惠|羊毛|邀请/.test(name) || names.includes(name)) continue
    names.push(clip(name, 16).replace(/…$/, ''))
    if (names.length >= 6) break
  }
  return names
}

function keywordOf(article, name, codes) {
  const custom = article.frontmatter.socialKeyword
  const value = custom ? scrub(custom, codes) : name
  return clip(value, 12).replace(/…$/, '') || name
}

function tagsOf(article, name, config) {
  const tags = []
  const add = (value) => {
    const tag = stripEmoji(String(value ?? '')).replace(/^#/, '').replace(/\s+/g, '').replace(/[^\u4e00-\u9fffA-Za-z0-9]/g, '')
    if (!tag || charLen(tag) > 12 || charLen(tag) < 2) return
    if (/邀请码|换汇|代开|租号|羊毛/.test(tag)) return
    if (!tags.includes(tag)) tags.push(tag)
  }
  for (const tag of String(article.frontmatter.socialTags || '').split(/[,，]/)) add(tag)
  add(name.replace(/（[^）]*）/g, '').split(' ')[0])
  const remoteBank = ['ifast-global-bank', 'ph-maya', 'remote-accounts'].includes(article.slug)
  if (remoteBank) {
    add('境外银行')
    add('境外账户')
  } else if (article.section === 'bank' && /澳门/.test(article.h1)) {
    add('澳门银行')
    add('境外账户')
  } else {
    for (const tag of SECTION_TAGS[article.section] || []) add(tag)
  }
  add('数字游民')
  add(config.brandName)
  return tags.slice(0, 8)
}

function buildHook(article, name, conclusions, pitfalls) {
  if (article.frontmatter.socialHook) return clip(scrub(article.frontmatter.socialHook, article.codes), 80)
  if (conclusions[0]) {
    const question = conclusions[0].q.replace(/[？?]$/g, '')
    return `${name}不必先收藏整篇教程。${question}：${tidyFact(conclusions[0].a, 32)}`
  }
  if (pitfalls[0]) return `${name}先别急着办。最需要先避开的是：${pitfalls[0].title}。`
  if (article.firstParagraph) return clip(article.firstParagraph, 70)
  return `${name}的操作细节比较多。这篇只帮你判断值不值得继续了解，不写点击步骤。`
}

function fitTitle(text, max) {
  let title = text.replace(/\s+/g, ' ').trim().replace(/[：:，,、]+$/g, '')
  if (charLen(title) <= max) return title
  return clip(title, max).replace(/…$/g, '').replace(/[：:，,、\s]+$/g, '')
}

function alternatives(name, conclusions, pitfalls, max) {
  const seeds = []
  if (pitfalls[0]) seeds.push(`办${name}先看避坑`)
  if (conclusions[0]) {
    const question = conclusions[0].q.split(/\s*\/\s*/)[0].replace(/吗[？?]?$/, '').replace(/[？?]/g, '')
    seeds.push(`${name}：${question}`)
  }
  seeds.push(`${name}值不值得办`)
  const list = []
  for (const seed of seeds) {
    const title = fitTitle(seed, max)
    if (title && !list.includes(title)) list.push(title)
  }
  return list.slice(0, 2)
}

function blockConclusions(list) {
  if (!list.length) return ''
  return ['先看结论：', ...list.map((item, index) => `${index + 1}. ${item.q.replace(/[？?]$/g, '')}：${item.a}`)].join('\n')
}

function blockPitfalls(list, withDetail) {
  if (!list.length) return ''
  const lines = ['先避开：']
  for (const item of list) {
    lines.push(withDetail && item.detail && item.detail !== item.title ? `· ${item.title}：${item.detail}` : `· ${item.title}`)
  }
  return lines.join('\n')
}

function assemble({ max, head, middle, tail }) {
  const tailText = tail.filter(Boolean).join('\n\n')
  let headText = head.filter(Boolean).join('\n\n')
  const used = []
  for (const block of middle) {
    if (!block) continue
    const candidate = [headText, ...used, block, tailText].filter(Boolean).join('\n\n')
    if (charLen(candidate) <= max) used.push(block)
  }
  let text = [headText, ...used, tailText].filter(Boolean).join('\n\n')
  if (charLen(text) > max) {
    headText = clip(head.filter(Boolean)[0] || '', Math.max(24, max - charLen(tailText) - 4))
    text = [headText, ...used, tailText].filter(Boolean).join('\n\n')
  }
  if (charLen(text) > max) text = clip(text, max)
  return text.trim()
}

function buildCards(pack) {
  const cards = [
    {
      kind: 'cover',
      role: '封面',
      kicker: pack.brand,
      title: pack.shortName,
      lines: ['先看结论，再决定要不要办', '不是逐步教程'],
      footer: pack.slogan
    },
    {
      kind: 'hook',
      role: '钩子',
      kicker: '先看这一句',
      title: '用一句话判断',
      lines: [pack.hook],
      footer: '完整步骤不在这里'
    }
  ]
  pack.conclusions.forEach((item, index) => {
    cards.push({
      kind: 'point',
      role: `结论${index + 1}`,
      kicker: `结论 ${index + 1}`,
      title: item.q,
      lines: [item.a],
      footer: pack.brand
    })
  })
  if (pack.pitfalls.length) {
    cards.push({
      kind: 'warn',
      role: '避坑',
      kicker: '先避开',
      title: '这几件事别碰',
      lines: pack.pitfalls.map((item) => item.title),
      footer: '合规办理，拒绝代开和租号'
    })
  }
  if (pack.materials.length) {
    cards.push({
      kind: 'prep',
      role: '准备',
      kicker: '大致要准备',
      title: '材料只列名字',
      lines: pack.materials,
      footer: `回复「${pack.keyword}」看细则`
    })
  }
  cards.push({
    kind: 'cta',
    role: '引导',
    kicker: '继续看完整版',
    title: '微信搜公众号',
    lines: [`「${pack.account}」`, `回复「${pack.keyword}」`, '不放网址，不放邀请码'],
    footer: pack.slogan
  })
  return cards.slice(0, IMAGE_MAX).map((card, index, all) => ({
    ...card,
    index: index + 1,
    total: all.length
  }))
}

export function buildPack(article, config) {
  const name = shortName(article.h1)
  const conclusions = conclusionsFrom(article.conclusionRows)
  const pitfalls = pitfallsFrom(article)
  const outline = outlineFrom(article.headings)
  const count = conclusions.length
  const keyword = keywordOf(article, name, article.codes)
  const hook = buildHook(article, name, conclusions, pitfalls)
  const cta = `想要材料清单、完整步骤，以及和官方页面核对过的当期规则，请微信搜索公众号「${config.wechatAccountName}」，回复「${keyword}」。这里不放网址，也不放邀请码。`
  const pack = {
    slug: article.slug,
    source: article.sourcePath,
    brand: config.brandName,
    slogan: config.brandSlogan,
    account: config.wechatAccountName,
    shortName: name,
    keyword,
    hook,
    bridge: BRIDGE,
    cta,
    compliance: COMPLIANCE,
    conclusions,
    pitfalls,
    materials: article.materials,
    outline,
    tags: tagsOf(article, name, config),
    wechatTitle: fitTitle(count ? `${name}：先看这${count}个结论` : `${name}：先看避坑再动手`, 36),
    xhsTitle: fitTitle(count ? `${name}先看这${count}点` : `${name}先看避坑`, XHS_TITLE_MAX),
    redactedCodeCount: article.codes.size
  }
  pack.wechatAlts = alternatives(name, conclusions, pitfalls, 36).filter((title) => title !== pack.wechatTitle)
  pack.xhsAlts = alternatives(name, conclusions, pitfalls, XHS_TITLE_MAX).filter((title) => title !== pack.xhsTitle)
  pack.xhsBody = assemble({
    max: XHS_BODY_MAX,
    head: [pack.hook, pack.bridge],
    middle: [
      blockConclusions(conclusions),
      blockPitfalls(pitfalls, false),
      pack.materials.length ? `大致会用到：${pack.materials.join('、')}。具体要求不在这篇展开。` : '',
      outline.length ? `完整版还写了：${outline.join('、')}。` : ''
    ],
    tail: [pack.cta, pack.compliance]
  })
  pack.wechatBody = assemble({
    max: WECHAT_BODY_MAX,
    head: [pack.hook, pack.bridge],
    middle: [
      blockConclusions(conclusions),
      blockPitfalls(pitfalls, true),
      pack.materials.length ? `大致会用到：${pack.materials.join('、')}。具体要求不在这篇展开。` : '',
      outline.length ? `完整版还写了：${outline.join('、')}。` : ''
    ],
    tail: [pack.cta, pack.compliance]
  })
  pack.cards = buildCards(pack)
  assertPublishable(pack)
  return pack
}

function assertPublishable(pack) {
  const blob = [
    pack.wechatTitle,
    pack.xhsTitle,
    pack.hook,
    pack.xhsBody,
    pack.wechatBody,
    pack.cta,
    ...pack.wechatAlts,
    ...pack.xhsAlts,
    ...pack.tags,
    ...pack.cards.flatMap((card) => [card.title, card.footer, ...(card.lines || [])])
  ].join('\n')
  if (/https?:\/\//i.test(blob) || /36xt\.com/i.test(blob)) {
    throw new Error('导出结果含有网址或域名，已中止。平台稿不能放未备案域名。')
  }
  for (const code of collectSecretCodes(blob)) {
    if (blob.includes(code)) throw new Error('导出结果仍像邀请码，已中止。')
  }
}

function wrap(value, perLine) {
  const all = chars(String(value ?? '').trim())
  if (!all.length) return []
  const lines = []
  for (let index = 0; index < all.length; index += perLine) lines.push(all.slice(index, index + perLine).join(''))
  return lines
}

function renderSvg(card, width, height) {
  const accent = card.kind === 'warn' ? '#d97706' : '#0284c7'
  const band = card.kind === 'warn' ? '#fffbeb' : '#f0f9ff'
  const pad = Math.round(width * (width < 1000 ? 0.07 : 0.08))
  const titleSize = height < 500 ? 34 : height < 1200 ? 46 : 58
  const bodySize = height < 500 ? 20 : 32
  const titleLines = wrap(card.title, Math.max(6, Math.floor((width - pad * 2) / titleSize))).slice(0, 3)
  const bodyLines = (card.lines || []).flatMap((line) => wrap(line, Math.max(8, Math.floor((width - pad * 2) / bodySize)))).slice(0, height < 500 ? 3 : 8)
  let y = Math.round(height * (height < 500 ? 0.28 : 0.16))
  const texts = []
  texts.push(`<text x="${pad}" y="${y}" font-size="${height < 500 ? 18 : 26}" font-weight="700" fill="${accent}">${xmlEscape(card.kicker || '')}</text>`)
  if (card.total) {
    texts.push(`<text x="${width - pad}" y="${y}" text-anchor="end" font-size="${height < 500 ? 16 : 24}" fill="#64748b">${card.index} / ${card.total}</text>`)
  }
  y += Math.round(titleSize * 1.45)
  for (const line of titleLines) {
    texts.push(`<text x="${pad}" y="${y}" font-size="${titleSize}" font-weight="700" fill="#0f172a">${xmlEscape(line)}</text>`)
    y += Math.round(titleSize * 1.25)
  }
  y += 8
  texts.push(`<line x1="${pad}" y1="${y}" x2="${width - pad}" y2="${y}" stroke="#e2e8f0" stroke-width="3"/>`)
  y += Math.round(bodySize * 1.7)
  for (const line of bodyLines) {
    texts.push(`<text x="${pad}" y="${y}" font-size="${bodySize}" fill="#1f2937">${xmlEscape(line)}</text>`)
    y += Math.round(bodySize * 1.5)
  }
  const bandHeight = Math.max(64, Math.round(height * 0.12))
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect width="100%" height="100%" fill="#f8fafc"/>
  <rect width="100%" height="16" fill="${accent}"/>
  <rect width="16" height="100%" fill="${accent}"/>
  <g font-family="PingFang SC, Microsoft YaHei, Noto Sans SC, sans-serif">
    ${texts.join('\n    ')}
  </g>
  <rect y="${height - bandHeight}" width="100%" height="${bandHeight}" fill="${band}"/>
  <text x="${pad}" y="${height - Math.round(bandHeight * 0.38)}" font-family="PingFang SC, Microsoft YaHei, Noto Sans SC, sans-serif" font-size="${Math.max(16, Math.round(bodySize * 0.85))}" fill="${accent}">${xmlEscape(card.footer || '')}</text>
</svg>
`
}

function titleFile(title, alts) {
  const lines = [title, '', '备选：']
  for (const alt of alts) lines.push(alt)
  return `${lines.join('\n')}\n`
}

function wechatHtml(pack) {
  const style = 'font-family:\'PingFang SC\',\'Microsoft YaHei\',sans-serif;color:#1f2937;font-size:16px;line-height:1.75;'
  const h2 = 'font-size:18px;line-height:1.4;margin:28px 0 10px;color:#0f172a;'
  const paragraphs = (block) => block.split('\n').map((line) => `<p style="margin:0 0 8px;">${xmlEscape(line)}</p>`).join('\n')
  const section = (title, block) => {
    if (!block) return ''
    return `<h2 style="${h2}">${xmlEscape(title)}</h2>\n${paragraphs(block)}`
  }
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <title>${xmlEscape(pack.wechatTitle)}</title>
</head>
<body>
  <article style="max-width:677px;margin:0 auto;padding:20px 16px 40px;${style}">
    <p style="margin:0 0 8px;color:#0284c7;font-size:13px;font-weight:700;">${xmlEscape(pack.brand)} · ${xmlEscape(pack.slogan)}</p>
    <h1 style="font-size:22px;line-height:1.45;margin:0 0 16px;color:#0f172a;">${xmlEscape(pack.wechatTitle)}</h1>
    <p style="margin:0 0 12px;font-size:17px;">${xmlEscape(pack.hook)}</p>
    <p style="margin:0 0 12px;color:#475569;">${xmlEscape(pack.bridge)}</p>
    ${section('先看结论', blockConclusions(pack.conclusions).replace(/^先看结论：\n?/, ''))}
    ${section('先避开', blockPitfalls(pack.pitfalls, true).replace(/^先避开：\n?/, ''))}
    ${pack.materials.length ? `<h2 style="${h2}">大致会用到</h2><p style="margin:0 0 8px;">${xmlEscape(pack.materials.join('、'))}。具体要求不在这篇展开。</p>` : ''}
    ${pack.outline.length ? `<p style="margin:16px 0;color:#475569;">${xmlEscape(`完整版还写了：${pack.outline.join('、')}。`)}</p>` : ''}
    <section style="margin-top:24px;padding:14px 16px;background:#f0f9ff;border-left:4px solid #0284c7;">
      <p style="margin:0;">${xmlEscape(pack.cta)}</p>
    </section>
    <p style="margin:24px 0 0;color:#64748b;font-size:13px;">${xmlEscape(pack.compliance)}</p>
  </article>
</body>
</html>
`
}

function coverNotes(pack) {
  return `微信公众号封面说明

建议标题大字：${pack.shortName}
建议副标题：先看结论，再决定要不要办

尺寸
- 头条封面 2.35:1，建议 900×383 像素。同目录「封面-头条.svg」是这个比例的文字模板。
- 次条小图 1:1。同目录「封面-方图.svg」是方图模板。
- 公众号后台不能直接上传 SVG。请用浏览器打开模板，截图或另存为 JPG/PNG 后再上传。

不要放
- 不要放网址，不要放未备案域名。
- 不要放邀请码、推荐码或具体优惠数字。
- 不要把完整开户步骤铺在封面上。

封面只负责让人点进来。判断、避坑和公众号回复关键词写在正文里。
`
}

function usageNotes(pack, sourceRel, when) {
  return `36星途 · 平台稿使用说明
来源教程：${sourceRel}
生成时间：${when}

这份文件夹只供你自己检查后手动上传。
工具没有调用微信公众号接口，也没有调用小红书接口，不会自动发布。

【微信公众号】
1. 打开「微信公众号/标题.txt」，第一行是建议标题，后面两行是备选。
2. 封面按「封面说明.txt」制作 JPG。不要放网址，不要放邀请码。
3. 用浏览器打开「正文.html」，全选复制，粘贴到公众号编辑器。样式如果丢失，改用「正文.txt」。
4. 发布前再看一遍：没有完整点击步骤，没有邀请码，没有网址。

【小红书】
1. 「标题.txt」第一行不超过 20 个字。
2. 「正文.txt」可以直接粘贴，字数已控制在 1000 以内。
3. 话题写在「话题标签.txt」，填到小红书的话题位置。
4. 「图片槽位」是 1080×1440（3:4）的竖图模板，按文件名顺序使用，最多 9 张。
   01 是封面，后面是长图卡片，最后一张是关注引导。
   小红书不能直接传 SVG。请用浏览器打开 SVG 或「图片预览.html」，另存为 JPG/PNG 后再上传。

【合规】
稿件只适合合法留学、商旅、海淘和个人合规学习。
不要改写成代开、租号、买卖账户、非法换汇或灰色招商。

【和网站版的分工】
邀请码、完整步骤和截图细节留在网站教程里。
微信和小红书这篇只做判断、避坑，并引导读者添加公众号。
公众号名称：${pack.account}
建议回复关键词：${pack.keyword}
如果公众号名称不是这个，改 tools/export.config.json 的 wechatAccountName 后重新导出。
以后如果要做公众号草稿箱接口，需要另做服务和 IP 白名单，不要把密钥写进这个仓库。
`
}

function slotNotes(cards) {
  const lines = [
    '小红书图片槽位说明',
    '',
    '比例：1080×1440（3:4）。按文件名顺序上传，最多 9 张。',
    '01 作封面，其余作长图卡片。最后一张是关注引导。',
    '上传前请把 SVG 转成 JPG 或 PNG。可以直接改 SVG 里的文字。',
    ''
  ]
  for (const card of cards) {
    const file = `${String(card.index).padStart(2, '0')}-${card.role}.svg`
    lines.push(`${file}  ${card.role}：${card.title}`)
  }
  return `${lines.join('\n')}\n`
}

function previewHtml(cards, svgs) {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <title>小红书图片预览</title>
  <style>
    body { margin: 0; background: #e2e8f0; font-family: "PingFang SC", "Microsoft YaHei", sans-serif; color: #0f172a; }
    .note { margin: 0; padding: 16px 24px; background: #fff; line-height: 1.6; }
    .grid { display: flex; flex-wrap: wrap; gap: 16px; padding: 16px; }
    .grid svg { width: 270px; height: auto; background: #fff; box-shadow: 0 8px 24px rgba(15, 23, 42, 0.08); }
  </style>
</head>
<body>
  <p class="note">本地预览，共 ${cards.length} 张，不超过 9 张。小红书请按顺序上传 JPG/PNG。这些是可改字的版式模板，不是自动发布。</p>
  <div class="grid">
    ${svgs.join('\n')}
  </div>
</body>
</html>
`
}

function writeText(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content.endsWith('\n') ? content : `${content}\n`, 'utf8')
}

function u16(value) {
  const buffer = Buffer.alloc(2)
  buffer.writeUInt16LE(value & 0xffff)
  return buffer
}

function u32(value) {
  const buffer = Buffer.alloc(4)
  buffer.writeUInt32LE(value >>> 0)
  return buffer
}

function dosDateTime(date) {
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2)
  const day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()
  return { time, day }
}

function listFiles(dir, prefix = '') {
  const files = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    const abs = path.join(dir, entry.name)
    if (entry.isDirectory()) files.push(...listFiles(abs, rel))
    else files.push({ abs, rel: rel.replace(/\\/g, '/') })
  }
  return files
}

export function writeZip(zipPath, rootDir) {
  const stamp = dosDateTime(new Date())
  const locals = []
  const centrals = []
  let offset = 0
  for (const file of listFiles(rootDir)) {
    const data = fs.readFileSync(file.abs)
    const name = Buffer.from(file.rel, 'utf8')
    const compressed = deflateRawSync(data)
    const crc = crc32(data) >>> 0
    const local = Buffer.concat([
      u32(0x04034b50),
      u16(20),
      u16(0x0800),
      u16(8),
      u16(stamp.time),
      u16(stamp.day),
      u32(crc),
      u32(compressed.length),
      u32(data.length),
      u16(name.length),
      u16(0),
      name,
      compressed
    ])
    const central = Buffer.concat([
      u32(0x02014b50),
      u16(20),
      u16(20),
      u16(0x0800),
      u16(8),
      u16(stamp.time),
      u16(stamp.day),
      u32(crc),
      u32(compressed.length),
      u32(data.length),
      u16(name.length),
      u16(0),
      u16(0),
      u16(0),
      u16(0),
      u32(0),
      u32(offset),
      name
    ])
    locals.push(local)
    centrals.push(central)
    offset += local.length
  }
  const centralDir = Buffer.concat(centrals)
  const end = Buffer.concat([
    u32(0x06054b50),
    u16(0),
    u16(0),
    u16(centrals.length),
    u16(centrals.length),
    u32(centralDir.length),
    u32(offset),
    u16(0)
  ])
  fs.mkdirSync(path.dirname(zipPath), { recursive: true })
  fs.writeFileSync(zipPath, Buffer.concat([...locals, centralDir, end]))
}

function assertSafeDir(dir, root) {
  const resolved = path.resolve(dir)
  const repo = path.resolve(root)
  if (resolved === repo || resolved === path.parse(resolved).root) throw new Error('拒绝把导出写到仓库根目录。')
  const rel = path.relative(repo, resolved)
  const inside = rel && !rel.startsWith('..') && !path.isAbsolute(rel)
  if (inside) {
    const [top] = rel.split(path.sep)
    if (top === 'docs' || top === '.git' || top === 'node_modules') throw new Error(`拒绝写入 ${top}。`)
  }
}

function writePack(outDir, pack, sourceRel, when) {
  const wechat = path.join(outDir, WECHAT_DIR)
  const xhs = path.join(outDir, XHS_DIR)
  const images = path.join(xhs, IMG_DIR)
  fs.mkdirSync(images, { recursive: true })
  writeText(path.join(outDir, '使用说明.txt'), usageNotes(pack, sourceRel, when))
  writeText(path.join(wechat, '标题.txt'), titleFile(pack.wechatTitle, pack.wechatAlts))
  writeText(path.join(wechat, '封面说明.txt'), coverNotes(pack))
  writeText(path.join(wechat, '封面-头条.svg'), renderSvg({ ...pack.cards[0], total: 0, kicker: pack.brand, title: pack.shortName, lines: ['先看结论，再决定要不要办'], footer: pack.slogan }, 900, 383))
  writeText(path.join(wechat, '封面-方图.svg'), renderSvg({ ...pack.cards[0], total: 0 }, 1080, 1080))
  writeText(path.join(wechat, '正文.html'), wechatHtml(pack))
  writeText(path.join(wechat, '正文.txt'), `${pack.wechatTitle}\n\n${pack.wechatBody}\n`)
  writeText(path.join(xhs, '标题.txt'), titleFile(pack.xhsTitle, pack.xhsAlts))
  writeText(path.join(xhs, '正文.txt'), `${pack.xhsBody}\n`)
  writeText(path.join(xhs, '话题标签.txt'), `${pack.tags.map((tag) => `#${tag}`).join('\n')}\n`)
  const svgs = []
  for (const card of pack.cards) {
    const file = `${String(card.index).padStart(2, '0')}-${card.role}.svg`
    const svg = renderSvg(card, 1080, 1440)
    writeText(path.join(images, file), svg)
    svgs.push(svg)
  }
  writeText(path.join(images, '槽位说明.txt'), slotNotes(pack.cards))
  writeText(path.join(xhs, '图片预览.html'), previewHtml(pack.cards, svgs))
  writeText(path.join(outDir, 'meta.json'), `${JSON.stringify({
    source: sourceRel,
    slug: pack.slug,
    generatedAt: new Date().toISOString(),
    wechatTitle: pack.wechatTitle,
    xiaohongshuTitle: pack.xhsTitle,
    keyword: pack.keyword,
    imageCount: pack.cards.length,
    redactedCodeCount: pack.redactedCodeCount,
    notes: [
      '本地导出，未调用微信草稿接口',
      '未调用小红书接口，不会自动发布',
      '邀请码和完整步骤留在网站版，稿件里已省略'
    ]
  }, null, 2)}\n`)
}

export function listArticles(root = repoRoot) {
  const docs = path.join(root, 'docs')
  const files = []
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue
      const abs = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(abs)
      else if (entry.name.endsWith('.md') && entry.name !== 'template.md') files.push(abs)
    }
  }
  if (fs.existsSync(docs)) walk(docs)
  return files.sort()
}

export function resolveArticle(root, input) {
  const raw = String(input ?? '').trim().replace(/^["']|["']$/g, '')
  if (!raw) throw new Error('请提供教程路径或短名，例如 za-bank。')
  const candidates = [path.resolve(raw), path.resolve(root, raw)]
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate
  }
  const rel = raw.replace(/\\/g, '/').replace(/^\.?\//, '').replace(/^docs\//, '').replace(/\.md$/i, '')
  const docs = path.join(root, 'docs')
  for (const candidate of [path.join(docs, `${rel}.md`), path.join(docs, rel, 'index.md')]) {
    if (fs.existsSync(candidate)) return candidate
  }
  const base = path.basename(rel)
  const hits = listArticles(root).filter((file) => path.basename(file, '.md') === base)
  if (hits.length === 1) return hits[0]
  if (hits.length > 1) {
    throw new Error(`短名匹配到多篇教程：\n${hits.map((file) => path.relative(root, file)).join('\n')}`)
  }
  throw new Error(`找不到教程「${raw}」。可先运行：node tools/export-social.mjs --list`)
}

export function exportSocial(input, options = {}) {
  const root = options.repoRoot || repoRoot
  const config = options.config || loadConfig(root)
  const source = resolveArticle(root, input)
  const article = extractArticle(fs.readFileSync(source, 'utf8'), source)
  const pack = buildPack(article, config)
  const parent = options.outDir
    ? (path.isAbsolute(options.outDir) ? options.outDir : path.join(root, options.outDir))
    : path.join(root, config.outputDir || 'export')
  const outDir = path.join(parent, pack.slug)
  const zipPath = path.join(parent, `${pack.slug}.zip`)
  assertSafeDir(outDir, root)
  fs.rmSync(outDir, { recursive: true, force: true })
  const sourceRel = path.relative(root, source).split(path.sep).join('/')
  const when = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).format(new Date())
  writePack(outDir, { ...pack, source: sourceRel }, sourceRel, when)
  writeZip(zipPath, outDir)
  return { outDir, zipPath, pack: { ...pack, source: sourceRel }, source: sourceRel }
}

function parseArgs(argv) {
  const args = { positionals: [], out: '', list: false, help: false }
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (token === '--list') args.list = true
    else if (token === '--help' || token === '-h') args.help = true
    else if (token === '--out') args.out = argv[++index] || ''
    else if (token.startsWith('--out=')) args.out = token.slice(6)
    else if (token.startsWith('-')) throw new Error(`无法识别参数 ${token}`)
    else args.positionals.push(token)
  }
  return args
}

function printHelp() {
  console.log(`36星途 · 本地导出微信公众号 / 小红书稿

用法
  npm run export:social -- <教程路径或短名>
  npm run export:social -- za-bank
  npm run export:social -- docs/bank/za-bank.md
  node tools/export-social.mjs --list

说明
  只在本地生成文件夹和 zip，不上传，不调用微信草稿接口，也不调用小红书接口。
  稿件是改写后的短文：有开头判断和关注引导，不含完整步骤、邀请码和网址。
  公众号名称在 tools/export.config.json 的 wechatAccountName。

Windows
  双击「一键导出平台稿.bat」，或把教程 md 文件拖到这个 bat 上。
  直接回车会导出示例：众安银行 za-bank。
`)
}

function isDirectRun() {
  const entry = process.argv[1]
  if (!entry) return false
  return import.meta.url === pathToFileURL(entry).href
}

export function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv)
  if (args.help) {
    printHelp()
    return 0
  }
  if (args.list) {
    for (const file of listArticles()) console.log(path.relative(repoRoot, file).split(path.sep).join('/'))
    return 0
  }
  if (!args.positionals.length) {
    printHelp()
    return 1
  }
  const result = exportSocial(args.positionals[0], { outDir: args.out || undefined })
  const rel = (file) => {
    const relative = path.relative(repoRoot, file)
    return relative.startsWith('..') ? file : relative.split(path.sep).join('/')
  }
  console.log(`已导出：${rel(result.outDir)}`)
  console.log(`压缩包：${rel(result.zipPath)}`)
  console.log(`微信标题：${result.pack.wechatTitle}`)
  console.log(`小红书标题：${result.pack.xhsTitle}`)
  console.log(`图片槽位：${result.pack.cards.length} 张（最多 9 张）`)
  if (result.pack.redactedCodeCount) console.log(`已从稿件中省略邀请码 ${result.pack.redactedCodeCount} 个（不显示具体值）`)
  console.log('未调用任何平台接口。请在本地检查后，再自行上传。')
  return 0
}

if (isDirectRun()) {
  try {
    process.exitCode = main()
  } catch (error) {
    console.error(error.message || error)
    process.exitCode = 1
  }
}
