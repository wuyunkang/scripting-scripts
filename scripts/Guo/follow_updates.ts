// 按 MyDouyin/internal/app/hg_updates.go 的轮换顺序检查追剧，只读公开详情。
import { AbortController, useEffect, useState, type AbortSignal } from 'scripting'
import { currentAccount } from './account'
import { seasonsFor, seriesBatch } from './extras_api'
import { invalidateDetail } from './hongguo'
import { numericID } from './parse'
import { library, updateMetadata, useLibrary } from './store'
import type { Drama } from './types'

const key = 'guo.followUpdates.v1'
const interval = 15 * 60_000
const finishedDelay = 6 * 60 * 60_000
type Snapshot = {
  seen: number
  latest: number
  checked: number
  finished?: boolean
  newSeason?: Drama
  seenSeason?: string
}
type Shelf = { checked: number; rows: Record<string, Snapshot> }
type Update = { badge: string; newSeason?: Drama }
type Summary = Awaited<ReturnType<typeof seriesBatch>>[number]
const listeners = new Set<() => void>()
let snapshot: Shelf | undefined
let active: { controller: AbortController; task: Promise<number | null>; opened: Set<string> } | undefined

function read() {
  if (!snapshot) {
    const saved = Storage.get<Shelf>(key)
    snapshot = saved?.rows && typeof saved.rows === 'object' ? saved : { checked: 0, rows: {} }
  }
  return snapshot
}

function write(value: Shelf) {
  if (!Storage.set(key, value)) throw Error('追剧更新记录保存失败')
  snapshot = value
  for (const notify of listeners) notify()
}

function knownTitles() {
  const { follows, history } = library()
  return new Set([
    ...follows.map(row => row.drama.id),
    ...history.filter(row => row.episodeNumber > 0).map(row => row.drama.id)
  ])
}

export function followUpdates() {
  const { rows } = read()
  const known = knownTitles()
  const byId: Record<string, Update> = {}
  for (const { drama } of library().follows) {
    const row = rows[drama.id]
    if (!row) continue
    const season = row.newSeason
    if (season && season.id !== row.seenSeason && !known.has(season.id))
      byId[drama.id] = { badge: '有新季', newSeason: season }
    else if (row.seen > 0 && row.latest > row.seen) byId[drama.id] = { badge: '更新至' + row.latest + '集' }
  }
  return { byId, unread: Object.keys(byId).length }
}

export function useFollowUpdates() {
  useLibrary()
  const [, update] = useState(0)
  useEffect(() => {
    const notify = () => update(n => n + 1)
    listeners.add(notify)
    return () => {
      listeners.delete(notify)
    }
  }, [])
  return followUpdates()
}

export function markFollowSeen(drama: Drama) {
  active?.opened.add(drama.id)
  const state = read()
  const rows = { ...state.rows }
  let changed = false
  for (const [id, row] of Object.entries(rows)) {
    if (id === drama.id) {
      const latest = Math.max(row.latest, drama.episodeCount)
      if (row.seen === latest && row.seenSeason === row.newSeason?.id) continue
      rows[id] = { ...row, latest, seen: latest, seenSeason: row.newSeason?.id }
    } else if (row.newSeason?.id === drama.id && row.seenSeason !== drama.id) {
      rows[id] = { ...row, seenSeason: drama.id }
    } else continue
    changed = true
  }
  if (changed) write({ ...state, rows })
}

async function laterSeasons(series: Summary[], signal: AbortSignal) {
  const latest = new Map<string, Drama>()
  // 与原项目一致，最多两个查询同时进行。仅信任含当前剧集的季序列表。
  async function worker(start: number) {
    for (let i = start; i < series.length && !signal.aborted; i += 2) {
      const { drama, extras } = series[i]
      if (!extras.multiSeason && (!extras.album || extras.album === '0')) continue
      const seasons = await seasonsFor({ drama, extras, episodes: [] }, signal).catch(() => [])
      const current = seasons.find(s => s.drama.id === drama.id)
      if (!current) continue
      const next = seasons
        .filter(s => s.index > current.index && s.drama.episodeCount > 0 && s.drama.id !== drama.id)
        .sort((a, b) => b.index - a.index)[0]
      if (next) latest.set(drama.id, next.drama)
    }
  }
  await Promise.all([worker(0), worker(1)])
  return latest
}

async function inspect(manual: boolean, signal: AbortSignal, opened: Set<string>): Promise<number | null> {
  const now = Date.now()
  const previous = read()
  if (!manual && now >= previous.checked && now - previous.checked < interval) return 0
  const priority = (drama: Drama) => {
    const row = previous.rows[drama.id]
    return row ? row.checked + (row.finished ? finishedDelay : 0) : 0
  }
  const batch = library()
    .follows.map(item => item.drama)
    .filter(drama => numericID(drama.sourceId) && drama.sourceId !== '0')
    .sort((a, b) => priority(a) - priority(b))
    .slice(0, 10)
  if (!batch.length) return 0
  const account = currentAccount()?.id
  const ids = batch.map(item => item.sourceId)
  const series = await seriesBatch(ids, signal).catch(() => [])
  if (signal.aborted || currentAccount()?.id !== account) return 0
  const latest = await laterSeasons(series, signal)
  if (signal.aborted || currentAccount()?.id !== account) return 0

  // 请求期间用户可能打开详情、取消追剧或加入新季。只合并仍在追的剧，保留最新已读位置。
  const current = new Map(library().follows.map(row => [row.drama.id, row.drama]))
  const known = knownTitles()
  const rows: Shelf['rows'] = {}
  for (const [id, row] of Object.entries(read().rows)) if (current.has(id)) rows[id] = row
  const metadata: Drama[] = []
  for (const entry of batch) {
    const drama = current.get(entry.id)
    if (!drama) continue
    const old = rows[entry.id]
    const seen = old?.seen ?? drama.episodeCount
    // 即使剧已下架或接口失败也推进检查时间，避免前十部占住全部名额。
    const row: Snapshot = old ? { ...old, checked: now } : { seen, latest: seen, checked: now }
    rows[entry.id] = row
    const result = series.find(item => item.drama.id === entry.id)
    if (!result) continue
    const count = result.drama.episodeCount
    row.finished = !!result.extras.finished
    if (!row.seen) row.seen = count
    row.latest = Math.max(row.latest, count)
    const next = latest.get(entry.id)
    if (next) row.newSeason = next
    if (opened.has(entry.id)) row.seen = row.latest
    if (row.newSeason && (!seen || known.has(row.newSeason.id) || opened.has(entry.id) || opened.has(row.newSeason.id)))
      row.seenSeason = row.newSeason.id
    if (row.latest > (old?.latest ?? drama.episodeCount) || (next && next.id !== old?.newSeason?.id))
      invalidateDetail(drama)
    if (count > drama.episodeCount)
      metadata.push({ ...drama, episodeCount: count, remark: result.drama.remark || '共 ' + count + ' 集' })
  }
  write({ rows, checked: now })
  for (const drama of metadata) updateMetadata(drama)
  return series.length || null
}

export async function checkFollowUpdates(manual = false) {
  if (!active) {
    const controller = new AbortController()
    const opened = new Set<string>()
    const task = inspect(manual, controller.signal, opened).finally(() => {
      if (active?.controller === controller) active = undefined
    })
    active = { controller, task, opened }
  }
  const count = await active.task
  if (count === null && manual) throw Error('追剧更新检查失败，请稍后重试')
  return count || 0
}

export function startFollowUpdates() {
  const check = () => void checkFollowUpdates().catch(() => {})
  check()
  const timer = setInterval(check, interval)
  return () => {
    clearInterval(timer)
    active?.controller.abort()
    active = undefined
  }
}
