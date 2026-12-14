import { dramas, list, numericID, object, parseDrama, string } from './parse'
import type { Row } from './parse'
import type { Drama, DramaExtras, Episode, HistoryEntry } from './types'

export function matchesHistory(episode: Episode, history: HistoryEntry) {
  return history.episodeId ? episode.id === history.episodeId : episode.number === history.episodeNumber
}

export function startingEpisode(episodes: Episode[], history?: HistoryEntry, specified?: string): Episode | undefined {
  if (specified) return episodes.find(item => item.id === specified)
  const last = history ? episodes.find(item => matchesHistory(item, history)) : undefined
  if (!last || !history) return episodes[0]
  if (history.duration > 0 && history.position >= Math.max(history.duration * 0.95, history.duration - 2)) {
    return episodes.find(item => item.number === last.number + 1) || last
  }
  return last
}

const validId = (id: string) => (numericID(id) && id !== '0' ? id : '')
const count = (s: string) => (Number.isSafeInteger(Number(s)) ? Math.max(0, Number(s)) : 0)

export function parseExtras(raw: Row, expected: string): DramaExtras | undefined {
  const data = object(raw.data)
  const row = object(data.video_data)
  if (string(row, 'series_id_str', 'series_id') !== expected) return
  const actors: DramaExtras['actors'] = []
  const names = new Set<string>()
  for (const person of list(row.celebrities).map(object)) {
    const name = string(person, 'nickname')
    if (!name || names.has(name)) continue
    const id = validId(
      string(person, 'user_id', 'uid') || string(person, 'schema').match(/[?&]uid=(\d+)(?:&|$)/)?.[1] || ''
    )
    actors.push({ id, name, role: string(person, 'role_name') })
    names.add(name)
  }
  let score = ''
  for (const item of list(row.secondary_infos).map(object)) {
    const text = string(item, 'content')
    if (item.data_type === 4) score = text
    if (item.data_type === 33) {
      for (const name of text.replace(/^(主演|演员)[·:：]/, '').split(/[\s、/,，·|]+/)) {
        if (name && !names.has(name)) {
          names.add(name)
          actors.push({ id: '', name, role: '' })
        }
      }
    }
  }
  const book = object(object(data.video_relate_book).book_info)
  const id = validId(string(book, 'book_id')) || validId(string(row, 'related_novel_book_id'))
  const durations: Record<string, number> = {}
  for (const episode of list(row.video_list).map(object)) {
    const vid = validId(string(episode, 'vid'))
    if (vid) durations[vid] = count(string(episode, 'duration'))
  }
  const content = Number(row.content_type)
  const format =
    content === 1004
      ? '漫剧'
      : content === 1 || content === 7
        ? '真人剧'
        : content === 5 || content === 6
          ? '影视剧'
          : ''
  return {
    actors,
    score,
    durations,
    format,
    heat: count(string(row, 'hot_score')),
    follows: count(string(row, 'followed_cnt')),
    novel: id ? { id, title: string(book, 'book_name', 'book_short_name') } : undefined,
    album: validId(string(row, 'related_album_id')),
    season: count(string(row, 'season_index')),
    multiSeason: row.is_multi_season === true,
    finished: Number(row.series_status) === 1,
    canDownload: object(row.download_config).can_download === true
  }
}

export interface Season {
  drama: Drama
  index: number
}

export function parseSeasons(raw: Row, series: string): Season[] {
  const seasons = new Map<string, Season>()
  for (const cell of list(raw.data).map(object)) {
    if (Number(cell.show_type) !== 547) continue
    for (const value of list(cell.video_data)) {
      const drama = parseDrama(value)
      const index = count(string(object(value), 'season_index'))
      if (drama && index) seasons.set(drama.sourceId, { drama, index })
    }
  }
  return seasons.has(series) ? Array.from(seasons.values()).sort((a, b) => a.index - b.index) : []
}

// 同系列列表已按季序排序，季编号可能不连续。自动连播遇到待上线季就停止。
export function nextSeason(seasons: Season[], currentId: string): Drama | undefined {
  const current = seasons.findIndex(item => item.drama.sourceId === currentId)
  if (current < 0) return
  const next = seasons[current + 1]?.drama
  if (next && next.episodeCount > 0) return next
}

// 手动选季允许跳过预告，并从末季回到首个已上线季。
export function cycleSeason(seasons: Season[], currentId: string): Drama | undefined {
  const current = seasons.findIndex(item => item.drama.sourceId === currentId)
  if (current < 0) return
  for (let offset = 1; offset < seasons.length; offset++) {
    const { drama } = seasons[(current + offset) % seasons.length]
    if (drama.sourceId !== currentId && drama.episodeCount > 0) return drama
  }
}

export function parseRelated(raw: Row, exclude: Drama[]): Drama[] {
  const cells = list(raw.data)
    .map(object)
    .filter(cell => Number(cell.show_type) !== 547)
  const keep = (drama: Drama) => !exclude.some(item => item.id === drama.id)
  for (const cell of cells.sort((a, b) => Number(b.show_type === 160) - Number(a.show_type === 160))) {
    const items = dramas([...list(cell.video_data), ...list(cell.cell_data)]).filter(keep)
    if (items.length) return items
  }
  return []
}

// 去掉书名号、季序和版本标记，保留作品本身的题名和有意义的数字。
export function coreTitle(title: string): string {
  let text = title.normalize('NFKC').trim()
  const version =
    /(?:短剧版|漫剧版|动态漫版|动漫版|真人版|新版|旧版|完整版|精编版|特别篇|番外篇?|第\s*[0-9一二三四五六七八九十百]+\s*[季部期])$/u
  for (;;) {
    const stripped = text
      .replace(/^[《"'“‘\s]+|[》"'”’\s:·—-]+$/gu, '')
      .replace(/[([【]([^)\]】]{1,20})[)\]】]$/u, (full, tag: string) => (version.test(tag.trim()) ? '' : full))
      .replace(version, '')
      .trim()
    if (!stripped || stripped === text) return text
    text = stripped
  }
}

export function titleKey(title: string) {
  return coreTitle(title)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '')
}

export interface CommentTarget {
  series: string
  episode?: string
  parent?: string
  danmaku?: boolean
  duration?: number
}

export interface Comment {
  id: string
  author: string
  replyTo?: string
  createdAt?: number
  text: string
  at?: number
  likes: number
  replies: number
  score: string
}

export interface CommentPage {
  items: Comment[]
  cursor: string
  nextMs: number
  total: number
}

function pageIndex(cursor: string): number {
  if (!cursor || cursor.length > 8192) return 0
  if (numericID(cursor)) return count(cursor)
  try {
    return count(string(object(JSON.parse(cursor)), 'offset'))
  } catch {
    return 0
  }
}

export function parseComments(raw: Row, target: CommentTarget, cursor = '', startMs = 0): CommentPage {
  const data = object(raw.data)
  const info = object(data.common_list_info ?? data.comment_list_info)
  const extra = object(data.extra)
  const group = target.episode || target.series
  const matches = (item: Row) => {
    const series = string(object(item.expand), 'book_id')
    const owner = string(object(item.common), 'group_id')
    // 红果部分弹幕仅回传分集 ID，book_id 为 0。分集不一致的行不得显示。
    return (!series || series === target.series || (series === '0' && owner === group)) && (!owner || owner === group)
  }
  if (target.parent && !matches(object(data.comment))) throw new Error('回复与剧集不匹配')
  let mismatch = false
  const items: Comment[] = []
  const seen = new Set<string>()
  for (const row of list(target.parent ? data.reply_list : data.data_list)
    .slice(0, 100)
    .map(object)) {
    const item = target.parent ? row : object(row.comment)
    const common = object(item.Common ?? item.common)
    const expand = object(item.expand)
    const stat = object(item.stat ?? row.stat)
    const id = string(item, 'reply_id', 'comment_id')
    const author = string(object(object(common.user_info).base_info), 'user_name').slice(0, 200) || '红果用户'
    const text = string(object(common.content), 'text')
    const status = string(common, 'status')
    if (!id || id.length > 120 || !text || seen.has(id) || (status && status !== '1')) continue
    if (!target.parent && !matches(item)) {
      mismatch = true
      continue
    }
    const at = target.danmaku && expand.offset_time != null ? Number(expand.offset_time) : undefined
    if (target.danmaku && (at == null || !Number.isSafeInteger(at) || at < 0)) continue
    const to = target.parent && validId(string(item, 'reply_to_reply_id'))
    const replyTo = to ? string(object(object(item.reply_to_user_info).base_info), 'user_name').slice(0, 200) : ''
    const created = count(string(common, 'create_timestamp'))
    const createdAt = created < 1e11 ? created * 1000 : created
    seen.add(id)
    items.push({
      id,
      author,
      replyTo: replyTo || undefined,
      createdAt: createdAt > 0 && createdAt <= Date.now() + 60000 ? createdAt : undefined,
      text: text.slice(0, 20000),
      at,
      likes: count(string(stat, 'digg_count') || string(common, 'digg_count')),
      replies: count(string(stat, 'reply_count')),
      score: string(expand, 'score')
    })
  }
  if (!items.length && mismatch) throw new Error('评论与剧集不匹配')
  const next = string(info, 'cursor')
  const nextMs = count(string(extra, 'next_query_danmaku_list_time'))
  const more = info.has_more === true && next.length <= 8192
  if (target.danmaku) items.sort((a, b) => a.at! - b.at!)
  return {
    items,
    total: count(string(info, 'total')),
    cursor: more && (target.danmaku || pageIndex(next) > pageIndex(cursor)) ? next : '',
    nextMs: more && nextMs > startMs && nextMs < (target.duration || 3600) * 1000 ? nextMs : 0
  }
}

type Timed = Comment & { lane: number; at: number }
export const travelMs = 5000

export function planDanmaku(rows: Comment[]): Timed[] {
  const until = [0, 0, 0]
  const result: Timed[] = []
  for (const row of rows) {
    const at = row.at
    if (at == null) continue
    const lane = until.findIndex(end => end <= at)
    if (lane < 0) continue
    until[lane] = at + travelMs
    result.push({ ...row, at, lane })
  }
  return result
}

export function visibleDanmaku(plan: Timed[], now: number) {
  let lo = 0
  let hi = plan.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (plan[mid].at <= now - travelMs) lo = mid + 1
    else hi = mid
  }
  return plan.slice(lo, lo + 3).filter(row => row.at <= now)
}
