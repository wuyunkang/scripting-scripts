import type { AbortSignal } from 'scripting'
import { appGet, appRequest, hongguo } from './hongguo'
import { find } from './catalog'
import { mergeDramas, numericID, object, parseDrama } from './parse'
import { coreTitle, parseComments, parseExtras, parseRelated, parseSeasons, titleKey } from './extras'
import type { Comment, CommentTarget, Season } from './extras'
import type { Drama, DramaDetail, DramaExtras, HistoryEntry } from './types'

export async function resolveHistory(entry: HistoryEntry) {
  if (entry.episodeId) return entry
  const detail = await hongguo.detail(entry.drama)
  const episode = detail.episodes.find(item => item.number === entry.episodeNumber)
  if (!episode) throw new Error('未能匹配历史中的分集')
  return { ...entry, drama: detail.drama, episodeId: episode.id }
}

function requireId(id: string) {
  if (!numericID(id) || id === '0') throw new Error('无效红果编号')
  return id
}

interface Summary {
  drama: Drama
  extras: DramaExtras
}

export async function seriesBatch(series: string[], signal?: AbortSignal): Promise<Summary[]> {
  if (!series.length) return []
  if (series.length > 10) throw new Error('一次最多查询 10 部短剧')
  const raw = await appRequest(
    '/novel/player/multi_video_detail/player/v1',
    {
      series_id: series.map(requireId).join(','),
      dr_scene: 'player',
      biz_param: {
        detail_page_version: 0,
        need_all_video_definition: false,
        need_mp4_align: false,
        source: 7,
        use_os_player: false,
        use_server_dns: false
      }
    },
    signal
  )
  const data = object(raw.data)
  const result: Summary[] = []
  for (const id of series) {
    const item = object(data[id])
    const drama = parseDrama(item.video_data)
    const extras = parseExtras({ data: item }, id)
    if (drama && extras) result.push({ drama, extras })
  }
  return result
}

function plan(id: string, seasons: boolean, signal?: AbortSignal) {
  return appGet(
    '/reading/bookapi/plan/v1/',
    {
      book_id: requireId(id),
      scene: '10',
      user_is_login: '0',
      session_uuid: UUID.string(),
      ...(seasons ? { from: 'single_col_same_ip_series', filter_ids: id } : { from: 'select_panel_recommend' })
    },
    signal
  )
}

export async function seasonsFor(detail: DramaDetail, signal?: AbortSignal): Promise<Season[]> {
  const { drama, extras } = detail
  try {
    const result = parseSeasons(await plan(drama.sourceId, true, signal), drama.sourceId)
    if (result.length) return result
  } catch (error) {
    if (signal?.aborted || (extras?.season && !extras?.album)) throw error
  }
  if (!extras?.album) return []
  const query = drama.title.replace(/第\s*[0-9一二三四五六七八九十百]+\s*[季部期]$/, '').slice(0, 10)
  const { items } = await hongguo.search(query, signal)
  const batch = await seriesBatch(
    items.slice(0, 10).map(item => item.sourceId),
    signal
  )
  const rows = batch
    .filter(item => item.extras.album === extras.album && item.extras.season && item.drama.id !== drama.id)
    .map(item => ({ drama: item.drama, index: item.extras.season }))
  if (extras.season) rows.push({ drama, index: extras.season })
  return rows.sort((a, b) => a.index - b.index)
}

export async function relatedFor(detail: DramaDetail, seasons: Season[], signal?: AbortSignal) {
  const { drama, extras } = detail
  const exclude = [drama, ...seasons.map(row => row.drama)]
  const query = coreTitle(extras?.novel?.title || drama.title) || drama.title
  const comic = (row: Drama) => /漫剧|动漫|动画|漫画/.test([row.title, row.category, ...row.tags].join(' '))
  const preferComics = extras?.format === '漫剧' || comic(drama)
  const keep = (item: Drama) => !exclude.some(row => row.id === item.id)
  const result = await Promise.allSettled([
    plan(drama.sourceId, false, signal).then(data => parseRelated(data, exclude)),
    hongguo.search(query.slice(0, 50), signal).then(({ items }) => items.filter(keep)),
    preferComics
      ? find(drama.category, '漫剧', null, signal).then(page => page.items.filter(keep))
      : Promise.resolve([])
  ])
  if (signal?.aborted) throw new Error('请求已取消')
  const [recommended, search, comics] = result
  const more = comics.status === 'fulfilled' ? comics.value : []
  const candidates = search.status === 'fulfilled' ? search.value : []
  // 已知原著或其他季时保留改名作品；否则只对同名版本补查一次，避免逐条请求。
  const siblings = seasons.map(row => row.drama).filter(item => item.id !== drama.id && item.episodeCount > 0)
  const key = titleKey(drama.title)
  const sameTitle = (row: Drama) => key.length >= 2 && titleKey(row.title) === key
  const versions = extras?.novel || siblings.length ? candidates : candidates.filter(sameTitle).slice(0, 8)
  const ids = mergeDramas(siblings, versions).map(item => item.sourceId)
  const hydrated: Summary[] = []
  for (let i = 0; i < ids.length; i += 10) {
    if (signal?.aborted) throw new Error('请求已取消')
    const batch = await seriesBatch(ids.slice(i, i + 10), signal).catch(() => [])
    hydrated.push(...batch)
  }
  if (signal?.aborted) throw new Error('请求已取消')
  const siblingIds = new Set(siblings.map(row => row.id))
  const confirmed =
    extras?.novel || hydrated.find(item => siblingIds.has(item.drama.id) && item.extras.novel)?.extras.novel
  const matches = new Map<string, NonNullable<DramaExtras['novel']>>()
  if (!confirmed) {
    for (const item of hydrated) {
      const book = item.extras.novel
      if (book && sameTitle(item.drama) && (!matches.has(book.id) || book.title)) matches.set(book.id, book)
    }
  }
  // 多本原著同名时仅列同名版本，不能任选一本作为当前作品的原著。
  const novel = confirmed || (matches.size === 1 ? matches.values().next().value : undefined)
  const adaptations = hydrated.filter(
    row => siblingIds.has(row.drama.id) || (confirmed ? row.extras.novel?.id === confirmed.id : sameTitle(row.drama))
  )
  if (!adaptations.length && !more.length && recommended.status === 'rejected' && search.status === 'rejected')
    throw recommended.reason
  const items = mergeDramas(more, candidates, recommended.status === 'fulfilled' ? recommended.value : []).filter(
    row => !adaptations.some(item => item.drama.id === row.id)
  )
  if (preferComics) items.sort((a, b) => Number(comic(b)) - Number(comic(a)))
  return { adaptations, items, novel, inferredNovel: !!novel && !confirmed }
}

export async function comments(target: CommentTarget, cursor = '', startMs = 0, signal?: AbortSignal) {
  const { series, episode, parent, danmaku, duration } = target
  const group = episode ? requireId(episode) : requireId(series)
  const path = parent ? 'reply/list/' + requireId(parent) : 'comment/list/' + group
  const payload = {
    group_id: group,
    group_type: episode ? 30 : 1,
    count: danmaku ? 90 : episode && !parent ? 20 : 10,
    comment_source: danmaku ? 601 : episode ? (parent ? 504 : 4) : parent ? 501 : 1,
    comment_type: danmaku ? 20 : episode ? 4 : 2,
    server_channel: danmaku ? 1000 : episode ? 18 : 34,
    ...(episode ? { aid: 8662, compliance_status: 0 } : {}),
    ...(episode || cursor ? { cursor } : {}),
    ...(parent ? { comment_id: parent } : { sort: 1 }),
    ...(episode && !parent && !danmaku ? { need_count: true } : {}),
    business_param: {
      book_id: requireId(series),
      ...(!episode ? { real_level: 2, need_count: !cursor || !parent } : {}),
      ...(danmaku
        ? {
            start_offset_time: startMs,
            playlet_item_duration: Math.round((duration || 3600) * 1000),
            need_danmaku_guide_type: [1, 3, 4, 2]
          }
        : !parent
          ? { req_type: 0 }
          : episode
            ? { need_count: false }
            : {})
    }
  }
  const raw = await appRequest('/novel/commentapi/' + path + '/v1/', payload, signal)
  return parseComments(raw, target, cursor, startMs)
}

export async function loadTimeline(target: CommentTarget, onUpdate: (rows: Comment[]) => void, signal?: AbortSignal) {
  const unique = new Map<string, Comment>()
  let start = 0
  let cursor = ''
  for (let i = 0; i < 120 && !signal?.aborted; i++) {
    const page = await comments({ ...target, danmaku: true }, cursor, start, signal)
    if (signal?.aborted) return
    for (const item of page.items) unique.set(item.id, item)
    if (page.items.length) onUpdate(Array.from(unique.values()).sort((a, b) => a.at! - b.at!))
    if (!page.nextMs) return
    start = page.nextMs
    cursor = page.cursor
  }
}
