import { useEffect, useState } from 'scripting'
import type { Drama, Episode, FollowEntry, HistoryEntry, Preferences, WatchStatus } from './types'

export interface LibraryState {
  version: 1
  follows: FollowEntry[]
  history: HistoryEntry[]
  reservations: { drama: Drama; online: boolean; updatedAt: number; itemId?: string }[]
  recentSearches: string[]
  preferences: Preferences
}

const key = 'guo.v1.library'
const listeners = new Set<() => void>()
let snapshot: LibraryState | null = null

export const statusNames: Record<WatchStatus, string> = {
  want: '想看',
  watching: '在看',
  finished: '已看'
}

export function library(): LibraryState {
  if (!snapshot) {
    const saved = Storage.get<LibraryState>(key)
    if (
      saved &&
      (saved.version !== 1 ||
        !Array.isArray(saved.follows) ||
        !Array.isArray(saved.history) ||
        !Array.isArray(saved.recentSearches))
    ) {
      throw new Error('追剧数据格式无法识别，请先保留 Scripting 中的脚本数据')
    }
    snapshot = saved
      ? { ...saved, reservations: Array.isArray(saved.reservations) ? saved.reservations : [] }
      : {
          version: 1,
          follows: [],
          history: [],
          recentSearches: [],
          reservations: [],
          preferences: { rate: 1, autoNext: true }
        }
  }
  return snapshot
}

function write(value: LibraryState) {
  if (!Storage.set(key, value)) throw new Error('保存失败，请检查 Scripting 的存储空间')
  snapshot = value
  listeners.forEach(listener => listener())
}

export function useLibrary(): LibraryState {
  const [value, setValue] = useState(library)
  useEffect(() => {
    const update = () => setValue(library())
    listeners.add(update)
    update()
    return () => {
      listeners.delete(update)
    }
  }, [])
  return value
}

export function setFollow(drama: Drama, status: WatchStatus | null) {
  const state = library()
  const follows = state.follows.filter(item => item.drama.id !== drama.id)
  if (status) follows.unshift({ drama, status, updatedAt: Date.now() })
  write({ ...state, follows })
  if (state.follows.some(x => x.drama.id === drama.id) !== !!status)
    onChange?.({ type: 'follow', drama, enabled: !!status })
}

export function updateMetadata(drama: Drama) {
  const state = library()
  const changed = (item: { drama: Drama }) =>
    item.drama.id === drama.id && JSON.stringify(item.drama) !== JSON.stringify(drama)
  if (state.follows.some(changed) || state.history.some(changed) || state.reservations.some(changed)) {
    write({
      ...state,
      follows: state.follows.map(item => (changed(item) ? { ...item, drama } : item)),
      history: state.history.map(item => (changed(item) ? { ...item, drama } : item)),
      reservations: state.reservations.map(item =>
        changed(item) ? { ...item, drama, online: item.online || drama.episodeCount > 0 } : item
      )
    })
  }
}

export function reserve(drama: Drama, enabled: boolean) {
  const state = library()
  const previous = state.reservations.find(
    item => item.drama.id === drama.id || (!item.drama.sourceId && item.itemId && item.itemId === drama.sourceId)
  )
  const reservations = state.reservations.filter(item => item !== previous)
  if (enabled)
    reservations.unshift({
      ...previous,
      drama,
      online: !!previous?.online || drama.episodeCount > 0,
      updatedAt: Date.now()
    })
  write({ ...state, reservations })
  if (!!previous !== enabled) onChange?.({ type: 'reserve', drama, enabled, previous })
}

export function isFinished(entry: HistoryEntry): boolean {
  return (
    entry.drama.episodeCount > 0 &&
    entry.episodeNumber >= entry.drama.episodeCount &&
    entry.duration > 0 &&
    entry.position >= Math.max(entry.duration * 0.95, entry.duration - 2)
  )
}

export function finishedReservations() {
  const state = library()
  const finished = new Set(state.history.filter(isFinished).map(row => row.drama.id))
  return state.reservations.filter(item => item.online && finished.has(item.drama.id))
}

export function clearFinishedReservations() {
  const state = library()
  const done = new Set(finishedReservations())
  if (done.size) write({ ...state, reservations: state.reservations.filter(item => !done.has(item)) })
}

export function saveProgress(drama: Drama, episode: Episode, position: number, duration: number) {
  if (!Number.isFinite(position) || position <= 0) return
  const state = library()
  const updatedAt = Date.now()
  const entry: HistoryEntry = {
    drama,
    episodeId: episode.id,
    episodeNumber: episode.number,
    position,
    duration: Number.isFinite(duration) && duration > 0 ? duration : 0,
    updatedAt
  }
  const follows = state.follows.map(item =>
    item.drama.id === drama.id
      ? {
          ...item,
          drama,
          status: isFinished(entry)
            ? ('finished' as const)
            : item.status === 'want'
              ? ('watching' as const)
              : item.status,
          updatedAt
        }
      : item
  )
  write({
    ...state,
    follows,
    history: [entry, ...state.history.filter(item => item.drama.id !== drama.id)].slice(0, 100)
  })
  onChange?.({ type: 'history', entry })
}

export type Shelf = Pick<LibraryState, 'follows' | 'history' | 'reservations'>
export type ShelfChange =
  | { type: 'follow'; drama: Drama; enabled: boolean }
  | { type: 'reserve'; drama: Drama; enabled: boolean; previous?: Shelf['reservations'][number] }
  | { type: 'history'; entry: HistoryEntry }
let onChange: ((event: ShelfChange) => void) | undefined
export function observeChanges(listener?: typeof onChange) {
  onChange = listener
}

type Reservation = Shelf['reservations'][number]

function mergeReservations(local: Reservation[], remote: Reservation[]) {
  const rows = new Map<string, Reservation>()
  for (const row of [...local, ...remote]) {
    const old = rows.get(row.drama.id)
    if (!old) {
      rows.set(row.drama.id, row)
      continue
    }
    const preferNew = old.online === row.online ? row.updatedAt >= old.updatedAt : row.online
    rows.set(row.drama.id, {
      drama: preferNew ? row.drama : old.drama,
      online: old.online || row.online,
      itemId: old.online && !row.online ? old.itemId : row.itemId || old.itemId,
      updatedAt: Math.max(old.updatedAt, row.updatedAt)
    })
  }
  // 云端预告可能只有 item_id，上新页也会临时用它占位。上线后改用真实 series_id。
  // 同一 item_id 可能对应多个真实剧集，只折叠占位项，不能按剧名或预约编号合并真实剧集。
  for (const row of rows.values()) {
    const series = row.drama.sourceId
    if (!series) continue
    const item = row.itemId || series
    const teaser = rows.get('reservation:' + item)
    if (teaser && !teaser.drama.sourceId) {
      rows.delete(teaser.drama.id)
      if (!row.itemId) rows.set(row.drama.id, { ...row, itemId: teaser.itemId })
    }
    if (row.online && item !== series) {
      const pending = rows.get('hongguo:' + item)
      if (pending && !pending.online && (!pending.itemId || pending.itemId === item)) rows.delete(pending.drama.id)
    }
  }
  return [...rows.values()].sort((a, b) => b.updatedAt - a.updatedAt)
}

/** 仅用户操作通知云端。拉取不会触发回传，也不会清除匿名期间保留的记录。 */
export function mergeCloud(remote: Shelf) {
  const state = library()
  function merge<T extends { drama: Drama; updatedAt: number }>(local: T[], cloud: T[]) {
    const rows = new Map(local.map(r => [r.drama.id, r]))
    for (const row of cloud) {
      const old = rows.get(row.drama.id)
      if (!old || old.updatedAt < row.updatedAt) rows.set(row.drama.id, row)
    }
    return [...rows.values()].sort((a, b) => b.updatedAt - a.updatedAt)
  }
  const history = merge(state.history, remote.history).slice(0, 100)
  const follows = merge(state.follows, remote.follows).map(f => {
    const h = history.find(entry => entry.drama.id === f.drama.id)
    if (f.status !== 'want' || !h) return f
    return { ...f, status: isFinished(h) ? ('finished' as const) : ('watching' as const) }
  })
  const reservations = mergeReservations(state.reservations, remote.reservations)
  write({ ...state, follows, history, reservations })
}

export function removeHistory(id?: string) {
  const state = library()
  write({ ...state, history: id ? state.history.filter(item => item.drama.id !== id) : [] })
}

export function rememberSearch(query: string) {
  const state = library()
  const value = query.normalize('NFKC').trim()
  if (!value) return
  write({ ...state, recentSearches: [value, ...state.recentSearches.filter(item => item !== value)].slice(0, 20) })
}

export function clearSearches() {
  write({ ...library(), recentSearches: [] })
}

export function setPreferences(preferences: Preferences) {
  if (![0.75, 1, 1.25, 1.5, 2].includes(preferences.rate)) throw new Error('不支持的播放速度')
  write({ ...library(), preferences })
}

export function timeLabel(seconds: number): string {
  const value = Math.max(0, Math.floor(seconds))
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`
}
