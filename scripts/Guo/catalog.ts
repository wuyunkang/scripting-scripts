// 匿名目录。字段与频道对照 MyDouyin/internal/hg 及 openhongguo 37a9047。
import type { AbortSignal } from 'scripting'
import { appGet, appRequest, hongguo } from './hongguo'
import { seriesBatch } from './extras_api'
import { sdkCall, SdkAccessError } from './sdk'
import { list, mergeDramas, numericID, object, parseDrama, parseJSON, string } from './parse'
import type { Row } from './parse'
import type { CatalogCursor, Drama } from './types'

export type PosterItem = Drama & { heatNote?: string; upcoming?: boolean }
export type Actor = { id: string; name: string; avatar?: string; note?: string }
export type Option = { id: string; name: string; selected: boolean }
export type Channel = '推荐' | '真人剧' | '漫剧' | 'AI 剧'
export type Kind = '全部' | '真人剧' | '漫剧'
export type SearchType = keyof typeof searchTypes

type Cursor = {
  offset: number
  session: string
  seen: string[]
  people: string[]
  content?: string
  board?: string
  date?: string
  feed?: Record<string, string>
  fallback?: CatalogCursor
  works?: { tab_type: number; sub_tab_type: number; cursor: string; id: string }
}
export interface Page {
  items: PosterItem[]
  actors: Actor[]
  next: Cursor | null
  warning?: string
  contents?: Option[]
  boards?: Option[]
  dates?: string[]
  date?: string
  profile?: Actor
}

const rows = (value: unknown) => list(value).map(object)
const validID = (id: string) => numericID(id) && id !== '0'
const textOf = (value: unknown) =>
  rows(value)
    .map(row => string(row, 'content', 'text'))
    .filter(Boolean)
const login = { user_is_login: '0' }
const searchParams = { ...login, bookstore_tab: '16', tab_name: 'feed', search_source: '1' }
function compact(n: number) {
  return n >= 10000 ? (n / 10000).toFixed(1).replace(/\.0$/, '') + '万' : String(n)
}

function poster(data: Row, category = '短剧'): PosterItem[] {
  const detail = object(data.video_detail)
  const item = parseDrama({ ...data, ...detail }, category)
  if (!item || !validID(item.sourceId) || item.title === item.sourceId) return []
  const followed = Number(string(detail, 'followed_cnt'))
  const heat =
    string(object(data.rec_text_item), 'RecommendText') ||
    string(data, 'rec_text') ||
    [...textOf(data.rec_tags), ...textOf(data.sub_title_list)].find(s => /[万亿]|热度|人追/.test(s)) ||
    (followed > 0 ? compact(followed) + '人追' : '')
  return [{ ...item, heatNote: heat }]
}

function unique<T extends { id: string }>(values: T[], previous: string[] = []) {
  const seen = new Set(previous)
  return values.filter(item => !seen.has(item.id) && seen.add(item.id))
}

function page(raw: Row, values: PosterItem[], cursor?: Cursor | null, actors: Actor[] = []): Page {
  const items = unique(values, cursor?.seen)
  actors = unique(actors, cursor?.people)
  const offset = Number(string(raw, 'next_offset'))
  const session = string(raw, 'session_id') || cursor?.session || ''
  if (session.length > 4096 || /[\r\n\0]/.test(session)) throw new Error('分页会话无效')
  const next =
    raw.has_more === true && Number.isSafeInteger(offset) && offset > (cursor?.offset || 0) && offset <= 1_000_000
      ? {
          offset,
          session,
          seen: [...(cursor?.seen || []), ...items.map(x => x.id)],
          people: [...(cursor?.people || []), ...actors.map(x => x.id)]
        }
      : null
  return { items, actors, next }
}

function cards(cells: Row[], search = false, depth = 0): PosterItem[] {
  const output: PosterItem[] = []
  for (const cell of cells) {
    const videos = Array.isArray(cell.video_data) ? rows(cell.video_data) : [object(cell.video_data)]
    for (const v of videos) {
      const detail = object(v.video_detail)
      if (!search || string(detail, 'series_title')) output.push(...poster(v))
      output.push(...rows(detail.video_detail_list).flatMap(d => poster(d)))
    }
    output.push(...rows(object(cell.video_detail).video_detail_list).flatMap(d => poster(d)))
    if (depth < 5) output.push(...cards(rows(cell.cell_data), search, depth + 1))
  }
  return output
}

const snapshotKey = (name: string) => 'guo.v1.catalog.' + name
export function snapshot(name: Channel): PosterItem[] {
  const saved = Storage.get<{ items: PosterItem[]; expires: number }>(snapshotKey(name))
  return saved && saved.expires > Date.now() && Array.isArray(saved.items) ? saved.items : []
}

async function continuation(params: Record<string, string>, cursor?: Cursor | null, signal?: AbortSignal) {
  const result = await appGet(
    '/reading/bookapi/bookmall/cell/change/v',
    {
      ...params,
      offset: String(cursor?.offset || 0),
      session_id: cursor?.session || params.session_id
    },
    signal
  )
  const data = object(result.data)
  const out = page(data, cards([object(data.cell_view)]), cursor)
  if (out.next) out.next.feed = params
  return out
}

async function recommendation(name: Channel, signal?: AbortSignal): Promise<Page> {
  const tab = name === '漫剧' ? '36' : name === '真人剧' ? '39' : '16'
  const result = await appGet(
    '/reading/bookapi/bookmall/tab/v',
    {
      tab_type: tab === '16' ? '-1' : tab,
      offset: '0',
      client_req_type: '3',
      bottom_tab_type: '7',
      bottom_tab_type_list: '7,0,1,2,3,4'
    },
    signal
  )
  const selected = rows(object(result.data).tab_item).find(x => string(x, 'tab_type') === tab)
  if (!selected) throw new Error('频道暂不可用')
  const cells = rows(selected.cell_data)
  const first = cards(cells)
  const cell = cells.find(x => list(x.cell_data).length && string(x, 'cell_id_str', 'cell_id'))
  const session = string(selected, 'session_id')
  if (cell && session) {
    const params = {
      cell_id: string(cell, 'cell_id_str', 'cell_id'),
      tab_type: tab,
      show_type: string(cell, 'show_type'),
      session_id: session,
      client_req_type: '2',
      limit: '20',
      change_type: '0',
      client_template: string(selected, 'client_template') || '2'
    }
    try {
      const more = await continuation(params, null, signal)
      more.items = unique([...first, ...more.items])
      if (more.next) more.next.seen = more.items.map(x => x.id)
      if (more.items.length) return more
    } catch (error) {
      if (signal?.aborted || !first.length) throw error
      return {
        items: unique(first),
        actors: [],
        next: { offset: 0, session, seen: first.map(x => x.id), people: [], feed: params }
      }
    }
  }
  if (!first.length) throw new Error('频道没有返回剧集')
  return page({}, first)
}

export async function feed(name: Channel, cursor?: Cursor | null, signal?: AbortSignal): Promise<Page> {
  if (cursor?.feed) return continuation(cursor.feed, cursor, signal)
  const category = hongguo.categories.find(x => x.title === name) || hongguo.categories[0]
  let out: Page
  try {
    if (cursor?.fallback || name === 'AI 剧') return await categoryPage()
    out = await recommendation(name, signal)
  } catch (e) {
    if (signal?.aborted || cursor || name === 'AI 剧') throw e
    out = await categoryPage()
    out.warning = '推荐暂不可用，显示' + category.title + '新剧'
  }
  if (out.items.length && !signal?.aborted) {
    Storage.set(snapshotKey(name), { items: out.items.slice(0, 12), expires: Date.now() + 6 * 3600000 })
  }
  return out

  async function categoryPage(): Promise<Page> {
    const res = await hongguo.catalog(category, cursor?.fallback || null, signal)
    const items = unique(res.items, cursor?.seen)
    const next = res.next && {
      offset: res.next.offset,
      session: res.next.session,
      seen: [...(cursor?.seen || []), ...items.map(x => x.id)],
      people: [],
      fallback: res.next
    }
    return { items, next, actors: [], warning: res.warning }
  }
}

function options(items: unknown): Option[] {
  return rows(items)
    .map(item => ({
      id: string(item, 'selector_item_id'),
      name: string(item, 'show_name'),
      selected: item.is_selected === true
    }))
    .filter(x => x.id && x.name)
}
function actor(row: Row): Actor[] {
  const user = object(row.user_info || row)
  const base = object(user.base_info)
  const id = string(user, 'user_id') || string(base, 'user_id')
  const name = string(base, 'user_name')
  const note =
    string(object(row.rec_text_item), 'RecommendText') || textOf(row.sub_title_list).join(' · ') || string(row, 'intro')
  return validID(id) && name ? [{ id, name, avatar: string(base, 'user_avatar'), note }] : []
}

export async function ranking(
  content: string,
  board: string,
  cursor?: Cursor | null,
  signal?: AbortSignal
): Promise<Page> {
  const selected = cursor?.content || content || 'all'
  const sub = cursor?.board || board
  const result = await appGet(
    '/reading/bookapi/bookmall/cell/change/v1/',
    {
      ...login,
      cell_id: '7470092475068071998',
      tab_type: '26',
      selected_items: selected,
      ...(sub ? { sub_selected_items: sub } : {}),
      offset: String(cursor?.offset || 0),
      limit: '0',
      client_req_type: '2',
      client_template: '2',
      unlimited_selector_change_type: cursor ? '2' : '1',
      session_id: cursor?.session || '',
      ...(cursor && selected !== 'ranklist_celebrity'
        ? {
            filter_ids: cursor.seen
              .map(id => id.split(':')[1])
              .slice(-200)
              .join(',')
          }
        : {})
    },
    signal
  )
  const data = object(result.data)
  const view = object(data.cell_view)
  if (!Array.isArray(view.cell_data)) throw new Error('榜单暂不可用')
  const cells = rows(view.cell_data)
  const out = page(
    data,
    cards(cells),
    cursor,
    cells.flatMap(x => rows(x.ugc_user_data).flatMap(actor))
  )
  const tabs = rows(object(object(view.cell_selector).outer_row).items)
  out.contents = options(tabs)
  const current = tabs.find(x => x.is_selected) || tabs.find(x => string(x, 'selector_item_id') === selected)
  out.boards = options(object(object(current?.sub_cell_selector).outer_row).items)
  if (out.next) {
    out.next.content = string(current || {}, 'selector_item_id') || selected
    out.next.board = out.boards.find(x => x.selected)?.id || sub
  }
  return out
}

const dimensions = [
  'gender',
  'category_dim_theme',
  'category_dim_role',
  'category_dim_epoch',
  'sort',
  'online_time',
  'creation_status'
]
const categoryPath = '/reading/distribution/category/landpage/v1/'
export async function filterPanel(genre: string, signal?: AbortSignal) {
  const result = await appRequest(
    categoryPath,
    {
      req_scene: genre === 'short_play' ? 'default' : genre,
      need_selector_panel: false,
      req_type: 'only_panel'
    },
    signal
  )
  const fields = rows(object(result.data).selector_rows)
    .map(x => ({
      id: string(x, 'type'),
      name: string(x, 'row_name').replace(/^全部/, ''),
      options: options(x.items)
    }))
    .filter(x => dimensions.includes(x.id) && x.options.length)
  if (!fields.length) throw new Error('分类筛选暂不可用')
  return fields
}
export async function filtered(
  genre: string,
  filters: Record<string, string>,
  cursor?: Cursor | null,
  signal?: AbortSignal
) {
  const select_items: Record<string, string[]> = { genre: [genre] }
  for (const id of dimensions) select_items[id] = filters[id] ? [filters[id]] : []
  const result = await appRequest(
    categoryPath,
    {
      select_items,
      req_scene: genre === 'short_play' ? 'default' : genre,
      need_selector_panel: false,
      req_type: 'only_content',
      limit: 18,
      offset: cursor?.offset || 0,
      session_id: cursor?.session || '',
      filter_ids: cursor?.seen.map(id => id.split(':')[1]).join(',') || ''
    },
    signal
  )
  const data = object(result.data)
  if (!Array.isArray(data.video_data)) throw new Error('分类暂不可用')
  return page(
    data,
    rows(data.video_data).flatMap(x => poster(x)),
    cursor
  )
}

function dateValid(value: string) {
  if (!/^20\d{6}$/.test(value)) return false
  const day = new Date(Date.UTC(+value.slice(0, 4), +value.slice(4, 6) - 1, +value.slice(6, 8)))
  return day.toISOString().slice(0, 10).replace(/-/g, '') === value
}
// 与上游上新日历保持一致。首屏不足十二条时最多再拉八页。
const releaseMinVisible = 12
const releaseMaxAutoPages = 8
type ReleaseKind = Exclude<Kind, '全部'>
const resolvedKinds = new Map<string, ReleaseKind | ''>()
function rememberKind(id: string, kind: ReleaseKind | '') {
  if (resolvedKinds.size >= 512) resolvedKinds.delete(resolvedKinds.keys().next().value!)
  resolvedKinds.set(id, kind)
}

function release(row: Row) {
  const video = object(row.subscribe_data)
  const type = [
    string(video, 'content_type'),
    string(row, 'content_type'),
    string(row, 'detail_schema').match(/[?&]video_content_type=(\d+)(?:[&#]|$)/)?.[1] || ''
  ].find(value => /^[1-9]\d*$/.test(value))
  const id = [string(video, 'series_id_str'), string(video, 'series_id'), string(row, 'item_id')].find(validID)
  if (!id) return []
  // 上线后漫剧是 1004，预告 schema 常用 1007；真人剧对应 1 和 1002。
  const label: ReleaseKind | undefined = type ? (type === '1004' || type === '1007' ? '漫剧' : '真人剧') : undefined
  if (label) rememberKind(id, label)
  const upcoming = !row.is_online
  return poster(
    {
      title: string(row, 'name'),
      cover: row.cover,
      video_desc: row.item_desc,
      ...video,
      tags: [...list(row.categories), ...list(video.tags)],
      series_id_str: id
    },
    label || '短剧'
  ).map(item => {
    const comic = [item.category, ...item.tags].some(tag => /漫剧|动态漫|动漫|动画|二次元/.test(tag))
    return {
      kind: label || resolvedKinds.get(id) || (comic ? '漫剧' : undefined),
      item: {
        ...item,
        upcoming,
        heatNote: upcoming ? string(row, 'expected_rec_text', 'sub_info') || '待上线' : textOf(row.rec_tags)[0]
      }
    }
  })
}

async function releaseItems(entries: Row[], kind: Kind, signal?: AbortSignal) {
  const results = entries.flatMap(release)
  if (kind === '全部') return results.map(r => r.item)
  const ids = [
    ...new Set(results.filter(r => !r.kind && !resolvedKinds.has(r.item.sourceId)).map(r => r.item.sourceId))
  ]
  for (let start = 0; start < ids.length; start += 10) {
    if (signal?.aborted) throw Error('请求已取消')
    const batch = ids.slice(start, start + 10)
    try {
      const rows = await seriesBatch(batch, signal)
      if (signal?.aborted) throw Error('请求已取消')
      const formats = new Map(rows.map(row => [row.drama.sourceId, row.extras.format]))
      for (const id of batch) {
        const format = formats.get(id)
        rememberKind(id, format === '漫剧' || format === '真人剧' ? format : '')
      }
    } catch (error) {
      if (signal?.aborted) throw error
      // 临时错误不进入缓存。与原项目一致，无法核实的条目先保留在真人剧。
    }
  }
  return results.filter(r => (r.kind || resolvedKinds.get(r.item.sourceId) || '真人剧') === kind).map(r => r.item)
}
export async function releases(date: string, kind: Kind, cursor?: Cursor | null, signal?: AbortSignal): Promise<Page> {
  let target = cursor?.date || date
  if (target && !dateValid(target)) throw new Error('上新日期无效')
  const items: PosterItem[] = []
  let dates: string[] = []
  let next = cursor
  // 稀疏频道可能连续几页没有匹配。保留后续游标，避免无限请求。
  for (let i = 0; i <= releaseMaxAutoPages; i++) {
    try {
      const result = await appGet(
        '/reading/user/subscribe/list/v1/',
        {
          ...login,
          order_experiment: 'descend',
          offset: String(next?.offset || 0),
          active_panel: '5',
          session_id: next?.session || '',
          version: '0',
          gender_type: '2',
          tab_type: '5',
          filter_type: 'gender',
          subscribe_list_opt: '0',
          tab_style: '2',
          need_calendar_schema: 'true',
          ...(target ? { target_date: target } : {})
        },
        signal
      )
      const data = object(result.data)
      const calendar = object(data.calendar_schema)
      if (!dates.length)
        dates = list(calendar.date_list).filter((x): x is string => typeof x === 'string' && dateValid(x))
      if (!target && dateValid(string(calendar, 'default_date'))) target = string(calendar, 'default_date')
      if (!Array.isArray(data.subscribe_items)) throw new Error('上新日历暂不可用')
      const out = page(data, await releaseItems(rows(data.subscribe_items), kind, signal), next)
      items.push(...out.items)
      next = out.next
      if (next) next.date = target
      if (!next || items.length >= releaseMinVisible || kind === '全部') break
    } catch (error) {
      // 仅补页失败时保留已取得的剧集，用户可点「加载更多」从失败页继续。
      if (signal?.aborted || !items.length || !next) throw error
      break
    }
  }
  return { items, actors: [], next: next || null, dates, date: target }
}
const searchTypes = {
  全部: '',
  真人剧: 'content_type_short_play',
  漫剧: 'content_type_dynamic_comic',
  'AI 剧': 'content_type_ai_dynamic_comic',
  影视剧: 'content_type_long_video',
  演员: ''
}
export const searchTabs = Object.keys(searchTypes) as SearchType[]

function keyword(value: string) {
  const query = value.normalize('NFKC').trim()
  if (!query || Array.from(query).length > 80 || /[\x00-\x1f\x7f]/.test(query))
    throw new Error('请输入 1–80 个字符的搜索词')
  return query
}

async function suggestData(query: string, signal?: AbortSignal) {
  const result = await appGet(
    '/reading/bookapi/search/suggest/v1/',
    {
      ...login,
      q: keyword(query),
      count: '10',
      search_source: '1'
    },
    signal
  )
  return object(result.data)
}

export async function suggestions(query: string, signal?: AbortSignal) {
  try {
    const data = await suggestData(query, signal)
    const words = [
      ...list(data.query_result).filter((x): x is string => typeof x === 'string'),
      ...rows(data.query_result_v2).map(x => string(x, 'name'))
    ]
    if (words.length) return [...new Set(words.filter(Boolean))].slice(0, 10)
  } catch (e) {
    if (signal?.aborted) throw e
  }
  return hongguo.suggestions(query, signal)
}

function matchesType(row: Row, type: SearchType) {
  const ct = Number(string(object(row.video_data), 'content_type'))
  switch (type) {
    case '真人剧':
      return ct === 1 || ct === 7
    case '漫剧':
      return ct === 1004
    case '影视剧':
      return ct === 5 || ct === 6
    // 联想卡未区分 AI 和普通漫剧，不能据此判定 AI 剧。
    case 'AI 剧':
      return ct === 1004 && /AI剧|AI漫剧/.test(string(object(row.video_data), 'category_schema'))
    case '演员':
      return false
    default:
      return true
  }
}

async function fallbackSearch(query: string, type: SearchType, signal?: AbortSignal): Promise<Page> {
  const warning = '综合搜索暂不可用，显示联想结果'
  try {
    const data = await suggestData(query, signal)
    const choices = rows(data.query_result_v2)
    const items = choices.filter(x => matchesType(x, type)).flatMap(x => poster(object(x.video_data)))
    const actors =
      type === '全部' || type === '演员'
        ? choices
            .filter(x => x.word_type_str === 'short_play_actor')
            .map(x => ({ id: '', name: string(x, 'name'), avatar: string(x, 'pic_url') }))
            .filter(x => x.name)
        : []
    if (items.length || actors.length || type !== '全部') return { items: unique(items), actors, next: null, warning }
  } catch (error) {
    if (signal?.aborted || type !== '全部') throw error
  }
  const found = await hongguo.search(query, signal)
  return { ...found, actors: [], next: null }
}

export async function find(
  value: string,
  type: SearchType,
  cursor?: Cursor | null,
  signal?: AbortSignal
): Promise<Page> {
  const query = keyword(value)
  const tab = type === '演员' ? '27' : '11'
  const selected = searchTypes[type]
  try {
    const data = await sdkCall(
      'search',
      [
        query,
        {
          cursor: cursor ? String(cursor.offset) : '',
          pageSize: 20,
          tab: type === '演员' ? '用户' : '综合',
          filters: selected ? [selected] : []
        }
      ],
      signal
    )
    const hits = rows(data.items).filter(x => validID(string(x, 'id')) && string(x, 'title'))
    const actors = type === '演员' ? hits.map(x => ({ id: string(x, 'id'), name: string(x, 'title') })) : []
    const items =
      type === '演员'
        ? []
        : hits.flatMap(x =>
            poster(
              {
                series_id: x.id,
                title: x.title,
                cover: x.cover_url,
                episode_cnt: x.episode_count,
                video_desc: x.description
              },
              type === '全部' ? '短剧' : type
            )
          )
    return page({ ...data, next_offset: data.cursor }, items, cursor, actors)
  } catch (error) {
    if (signal?.aborted || error instanceof SdkAccessError) throw error
  }
  try {
    const result = await appGet(
      '/reading/bookapi/search/tab/v',
      {
        ...searchParams,
        query,
        tab_type: tab,
        offset: String(cursor?.offset || 0),
        count: '20',
        use_correct: 'true',
        bookshelf_search_plan: '4',
        ...(selected ? { selected_items: selected } : {})
      },
      signal
    )
    const data = rows(result.search_tabs).find(x => string(x, 'tab_type') === tab)
    if (!data) throw new Error('搜索结果暂不可用')
    const cells = rows(data.data)
    return page(
      data,
      type === '演员' ? [] : cards(cells, true),
      cursor,
      cells.flatMap(x => rows(x.celebrity_user_list).flatMap(actor))
    )
  } catch (error) {
    if (signal?.aborted || cursor) throw error
    return fallbackSearch(query, type, signal)
  }
}

export type Board = { name: string; items: PosterItem[]; topics: string[] }
export async function hotSearch(signal?: AbortSignal) {
  const result = await appGet(
    '/reading/bookapi/plan/v1/',
    {
      ...searchParams,
      bookstore_tab_type: '16',
      scene: '10',
      limit: '0',
      from: 'search_input_page',
      query_history_removed: 'false',
      offset: '0',
      search_middle_page_version: '4',
      new_search_middle_page: 'true',
      hot_word_exchange: 'false'
    },
    signal
  )
  const boards: Board[] = []
  const guesses: PosterItem[] = []
  for (const row of rows(result.data)) {
    let content = row.lynx_data
    if (typeof content === 'string') {
      try {
        content = parseJSON(content)
      } catch {
        continue
      }
    }
    for (const cell of rows(content)) {
      guesses.push(...cards([cell]))
      for (const data of rows(cell.cell_data)) {
        const items = unique(cards([data]))
        const topics = rows(data.video_topic)
          .map(x => string(x, 'title'))
          .filter(Boolean)
        const name = string(data, 'cell_name')
        if (name && (items.length || topics.length)) boards.push({ name, items, topics })
      }
    }
  }
  if (guesses.length) boards.push({ name: '猜你想搜', items: unique(guesses), topics: [] })
  if (!boards.length) throw new Error('热搜暂不可用')
  return boards
}

async function profile(id: string, signal?: AbortSignal): Promise<Actor | undefined> {
  try {
    const user = await sdkCall('person', [id], signal)
    if (string(user, 'user_id') === id && string(user, 'name')) {
      const followers = Number(string(user, 'followers'))
      const note = [followers > 0 ? compact(followers) + '粉丝' : '', string(user, 'description')]
        .filter(Boolean)
        .join(' · ')
      return { id, name: string(user, 'name'), note, avatar: string(user, 'avatar_url') }
    }
  } catch (error) {
    if (signal?.aborted || error instanceof SdkAccessError) throw error
  }
  const raw = await appGet('/reading/user/profile/get/v1/', { ...login, user_id: id }, signal)
  const user = object(object(raw.data).ugc_user)
  const base = object(user.base_info)
  const name = string(base, 'user_name')
  if (!name || string(user, 'user_id') !== id) return
  const followers = Number(string(object(user.user_relation), 'fans_num'))
  const note = [
    ...textOf(object(user.user_tag).sub_title_list),
    followers > 0 ? compact(followers) + '粉丝' : '',
    string(base, 'description')
  ]
    .filter(Boolean)
    .join(' · ')
  return { id, name, note, avatar: string(base, 'user_avatar') }
}

async function worksTab(path: string, id: string, signal?: AbortSignal) {
  const raw = await appRequest(
    path,
    {
      aid: 8662,
      comment_source: 1506,
      extra_param: { enter_source: '12' },
      locate_album_id: '',
      sort: 'time_desc',
      target_user_id: id
    },
    signal
  )
  const data = object(raw.data)
  const tabs = rows(data.tabs)
  if (!tabs.length && data.hightlight) tabs.push(object(data.hightlight))
  for (const tab of tabs) {
    const subs = rows(tab.sub_tabs)
    const sub =
      subs.find(x => x.name === '剧作') || (tab.name === '剧作' ? subs.find(x => x.name === '全部') || subs[0] : null)
    if (sub) return { id, cursor: '', tab_type: Number(tab.tab_type), sub_tab_type: Number(sub.tab_type) }
  }
}

export async function actorPage(
  userID: string,
  name: string,
  cursor?: Cursor | null,
  signal?: AbortSignal
): Promise<Page> {
  let id = cursor?.works?.id || userID
  if (!id && name) {
    const hits = await find(name, '演员', null, signal)
    id = hits.actors.find(x => x.name === name && validID(x.id))?.id || ''
    if (!id)
      return {
        ...(await find(name, '全部', null, signal)),
        actors: [],
        next: null,
        warning: '暂未找到演员主页，显示同名搜索结果'
      }
  }
  if (!validID(id)) throw new Error('演员 ID 无效')
  const path = '/novel/commentapi/user/profile/' + id + '/v1'
  const [person, tab] = await Promise.all([
    cursor ? undefined : profile(id, signal).catch(() => undefined),
    cursor?.works || worksTab(path, id, signal)
  ])
  const out: Page = { items: [], actors: [], next: null, profile: person || { id, name } }
  if (!tab) return out
  const result = await appRequest(
    path,
    {
      comment_source: 1506,
      count: 18,
      cursor: tab.cursor,
      extra_param: { is_video_tab_comment: '1' },
      locate_post_id: '',
      profile_user_type: 0,
      sort: 'time_desc',
      sub_tab_type: tab.sub_tab_type,
      tab_type: tab.tab_type,
      target_user_id: id
    },
    signal
  )
  const data = object(result.data)
  const info = object(data.common_list_info)
  out.items = unique(
    rows(data.data_list).flatMap(x => {
      const v = object(x.video)
      const common = object(v.common)
      const heat = Number(string(object(v.stat), 'hot'))
      return poster({
        ...common,
        series_id: v.video_id,
        video_desc: common.intro,
        episode_cnt: object(v.expand).episode_cnt,
        rec_text: heat > 0 ? compact(heat) + '热度' : ''
      })
    }),
    cursor?.seen
  )
  const next = string(info, 'cursor')
  if (info.has_more && next && next !== tab.cursor && out.items.length) {
    out.next = {
      session: '',
      offset: 0,
      seen: [...(cursor?.seen || []), ...out.items.map(x => x.id)],
      people: [],
      works: { ...tab, cursor: next }
    }
  }
  return out
}
export function mergePage(first: Page, more: Page): Page {
  return {
    ...more,
    items: mergeDramas(first.items, more.items),
    actors: unique([...first.actors, ...more.actors]),
    profile: first.profile || more.profile,
    dates: more.dates?.length ? more.dates : first.dates,
    boards: more.boards?.length ? more.boards : first.boards,
    contents: more.contents?.length ? more.contents : first.contents,
    warning: more.warning || first.warning
  }
}

export function interleave(left: PosterItem[], right: PosterItem[]) {
  const uniqueRight = unique(
    right,
    left.map(x => x.id)
  )
  const out: PosterItem[] = []
  for (let i = 0; i < Math.max(left.length, uniqueRight.length); i++) {
    if (left[i]) out.push(left[i])
    if (uniqueRight[i]) out.push(uniqueRight[i])
  }
  return out
}
