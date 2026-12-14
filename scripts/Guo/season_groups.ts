// 参照 MyDouyin/internal/app/hg_track_group.go，保持输入条目和各栏的优先顺序。
import type { Drama } from './types'

type Entry = { drama: Drama }
type Marker = { number: number; unit: string }
type Part = {
  title: string
  name: string
  album: string
  label: string
  number: number
  unit: string
  bare?: { title: string; name: string; number: number }
}

const chineseDigits = '零一二三四五六七八九'

function numeral(value: string) {
  if (/^\d+$/.test(value)) return Number.isSafeInteger(Number(value)) ? Number(value) : 0
  let total = 0
  let digit = 0
  for (const ch of value.replace(/两/g, '二').replace(/〇/g, '零')) {
    if (ch === '十' || ch === '百') {
      total += (digit || 1) * (ch === '十' ? 10 : 100)
      digit = 0
    } else {
      digit = chineseDigits.indexOf(ch)
      if (digit < 0) return 0
    }
  }
  return total + digit
}

function marker(text: string): Marker | undefined {
  const cn = /^第\s*([零〇一二两三四五六七八九十百0-9]+)\s*([季部期辑])$/.exec(text)
  const en = /^(?:season\s*|s)(\d{1,3})$/i.exec(text)
  const number = cn ? numeral(cn[1]) : Number(en?.[1])
  if (number > 0) return { number, unit: cn?.[2] || '季' }
}

function clean(text: string) {
  return text.replace(/^[\s《》"'“”‘’·:：—_/-]+|[\s《》"'“”‘’·:：—_/-]+$/g, '')
}

function normalize(text: string) {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '')
}

function extract(text: string) {
  const brackets = [...text.matchAll(/[(（\[【]\s*([^()（）【】\[\]]+?)\s*[)）\]】]/g)]
  for (const match of brackets.reverse()) {
    const season = marker(match[1])
    const title = clean(text.slice(0, match.index) + ' ' + text.slice(match.index + match[0].length))
    if (season && title) return { title, season }
  }
  const tail = /(第\s*[零〇一二两三四五六七八九十百0-9]+\s*[季部期辑]|season\s*\d{1,3}|s\d{1,2})$/i.exec(text)
  if (tail && tail.index > 0) {
    const before = text.slice(0, tail.index)
    const separated = /[\s·:：—_/-]$/.test(before)
    const attached = /^s\d/i.test(tail[1]) && /[^\x00-\x7f]$/.test(before)
    const season = marker(tail[1])
    if (season && (tail[1].startsWith('第') || separated || attached)) return { title: clean(before), season }
  }
  return { title: text }
}

function parse({ drama }: Entry): Part {
  const raw = clean(drama.title).replace(/[０-９]/g, digit => digit.normalize('NFKC'))
  const { title, season } = extract(raw)
  const label = drama.seasonLabel?.trim() || ''
  const hint = season || marker(label.normalize('NFKC'))
  const index = drama.season || 0
  const album = drama.albumID?.trim() || ''
  const part: Part = {
    title,
    name: normalize(title),
    label,
    album: album === '0' ? '' : album,
    number: hint?.number || (Number.isSafeInteger(index) && index > 0 ? index : 0),
    unit: hint?.unit || ''
  }
  if (season) return part
  const suffix = /\d+$/.exec(title)
  if (!suffix || !suffix.index || suffix[0].length > 2) return part
  const base = clean(title.slice(0, suffix.index))
  const name = normalize(base)
  const number = Number(suffix[0])
  if (!name || !number) return part
  if (part.number === number) {
    part.title = base
    part.name = name
  } else if (!part.number && !label) part.bare = { title: base, name, number }
  return part
}

function resolveParts(rows: Entry[]) {
  const parts = rows.map(parse)
  const explicit = new Set<string>()
  const originals = new Set<string>()
  const albums = new Set<string>()
  const numbered = new Set<string>()
  for (const part of parts) {
    if (part.number || part.label) explicit.add(part.name)
    else if (part.bare && part.bare.number > 1) numbered.add(part.bare.name + ':' + part.bare.number)
    else if (!/\d$/.test(part.name)) {
      originals.add(part.name)
      if (part.album) albums.add(part.name + ':' + part.album)
    }
  }
  // 尾号本身不说明是第几季。需要明确季标、同一专辑，或原名和相邻编号提供依据。
  const confirmed = new Set(explicit)
  for (const part of parts) {
    if (!part.bare || explicit.has(part.name)) continue
    const { name, number, title } = part.bare
    const pair =
      number > 1 &&
      originals.has(name) &&
      (number === 2 || numbered.has(name + ':' + (number - 1)) || numbered.has(name + ':' + (number + 1)))
    if (!pair && !explicit.has(name) && !albums.has(name + ':' + part.album)) continue
    part.title = title
    part.name = name
    part.number = number
    confirmed.add(name)
  }
  return { parts, confirmed }
}

function assignFirst(parts: Part[]) {
  if (!parts.some(part => part.number === 1)) {
    const original = parts.find(part => !part.number)
    if (original) original.number = 1
  }
}

export function seasonLabels(members: Entry[]): string[] {
  const { parts } = resolveParts(members)
  assignFirst(parts)
  const unit = parts.find(part => part.unit && part.unit !== '季')?.unit || '季'
  return parts.map(part => {
    if (part.label && !marker(part.label.normalize('NFKC'))) return part.label
    return part.number ? '第' + part.number + (part.unit || unit) : ''
  })
}

export function groupSeasons<T extends Entry>(rows: T[]): { key: string; title: string; primary: T; members: T[] }[] {
  const { parts, confirmed } = resolveParts(rows)
  // 同名剧如有多个专辑，缺少专辑号的记录不能用来串联合并。
  const albumFor = new Map<string, string>()
  for (const { name, album } of parts) {
    if (!name || !album) continue
    const old = albumFor.get(name)
    albumFor.set(name, old === undefined || old === album ? album : '')
  }
  const groups = new Map<string, number[]>()
  parts.forEach(({ name, album }, i) => {
    const qualified = name && confirmed.has(name)
    const known = qualified ? albumFor.get(name) : undefined
    const id = album || known
    const key = id ? 'album:' + id : qualified && known !== '' ? 'title:' + name : 'item:' + i
    const group = groups.get(key)
    if (group) group.push(i)
    else groups.set(key, [i])
  })
  return Array.from(groups, ([key, indexes]) => {
    const first = indexes[0]
    const primary = rows[first]
    let title = parts[first].title
    if (indexes.length === 1) key = primary.drama.id || key
    else {
      const seasons = indexes.map(i => parts[i])
      assignFirst(seasons)
      for (const part of seasons) {
        if (part.title && (!title || (part.unit && part.title.length < title.length))) title = part.title
      }
      indexes.sort((a, b) => (parts[a].number || Infinity) - (parts[b].number || Infinity))
    }
    return { key, title: title || '未命名剧集', primary, members: indexes.map(i => rows[i]) }
  })
}
