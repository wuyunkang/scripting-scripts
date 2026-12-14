/** 红果云端字段与翻页协议改编自 MyDouyin/internal/hg/account.go。 */
import type { Shelf } from './store'
import type { HistoryEntry } from './types'
import { list, mergeDramas, numericID, object, parseDrama, string, type Row } from './parse'

export type Call = (path: string, params?: Record<string, string>, payload?: Row) => Promise<Row>
const limit = 20
const shelfPath = '/reading/bookapi/bookshelf/video/info/v1/'
const reservePath = '/reading/user/subscribe/list/v0/'
const historyPath = '/reading/bookapi/read_history/list/v'
function millis(value: string) {
  const n = Number(value) || 0
  return n < 1e11 ? n * 1000 : n
}
function metadata(row: Row, reservation = false) {
  const v = object(row.subscribe_data || row.video_data || row)
  const id = string(v, 'series_id_str', 'series_id') || string(row, 'series_id', 'book_id_str', 'book_id')
  const title = string(row, 'series_title', 'book_name', 'name') || string(v, 'series_title', 'title', 'book_name')
  const item = string(row, 'item_id')
  const waiting = reservation && !id && title && numericID(item) && item !== '0'
  const drama = parseDrama({
    series_id: waiting ? item : id,
    series_title: title,
    related_album_id: string(v, 'related_album_id', 'album_id') || string(row, 'related_album_id', 'album_id'),
    season_index: string(v, 'season_index') || string(row, 'season_index'),
    season_label: string(v, 'season_label') || string(row, 'season_label'),
    category_name: string(v, 'category'),
    series_intro: string(row, 'series_intro', 'abstract', 'item_desc') || string(v, 'video_desc'),
    series_cover: string(row, 'series_cover_url', 'thumb_url') || string(v, 'cover', 'cover_url', 'thumb_url'),
    episode_cnt: string(v, 'episode_cnt', 'episode_count') || string(row, 'episode_cnt'),
    episode_right_text: string(row, 'expected_rec_text')
  })
  if (waiting && drama) return { ...drama, id: 'reservation:' + item, sourceId: '', episodeCount: 0 }
  return drama
}

async function pages(read: (offset: number, session: string) => Promise<Row>, field: string, max: number) {
  const rows: Row[] = []
  const seen = new Set<string>()
  let offset = 0,
    session = ''
  for (let index = 0; index < max; index++) {
    const data = await read(offset, session)
    if (!(field in data) || (data[field] != null && !Array.isArray(data[field]))) throw Error('红果账号列表格式已变化')
    const values = list(data[field])
    if (field === 'data_list') {
      // 部分版本不返回总数，会忽略 limit 或反复给出同一页。
      const signature = JSON.stringify(
        values.map(value => {
          const r = object(value)
          return [
            string(r, 'book_id_str', 'book_id', 'series_id'),
            r.vid_index,
            r.chapter_index,
            r.current_play_position,
            r.read_timestamp_ms
          ]
        })
      )
      if (seen.has(signature)) break
      seen.add(signature)
    }
    rows.push(...values.map(object))
    if (field === 'data_list' && rows.length >= 2000) return rows.slice(0, 2000)
    let next = Number(data.next_offset ?? offset + values.length)
    if (field === 'data_list' && next <= offset) next = offset + values.length
    const more = data.has_more ?? (field === 'data_list' && (!Number(data.total) || next < Number(data.total)))
    if (!more || !values.length || !Number.isSafeInteger(next) || next <= offset) break
    offset = next
    session = string(data, 'session_id') || session
  }
  return rows
}

export async function favorites(call: Call) {
  const result: Shelf['follows'] = []
  let rows: Row[]
  try {
    rows = await pages(
      offset => call(shelfPath, offset ? { offset: String(offset), count: '100' } : {}),
      'video_shelf_info',
      20
    )
  } catch {
    rows = await pages(() => call('/reading/bookapi/bookshelf/video/list/v'), 'video_shelf_info', 1)
  }
  for (const row of rows) {
    const drama = metadata(row)
    if (drama) result.push({ drama, status: 'want', updatedAt: millis(string(row, 'collect_time', 'modify_time')) })
  }
  if (rows.length && !result.length) throw Error('追剧数据格式已变化')
  return result
}
export async function reservations(call: Call, online: boolean) {
  const rows = await pages(
    (offset, session) =>
      call(reservePath, {
        offset: String(offset),
        limit: String(limit),
        is_online: String(online),
        tab_type: '13',
        subscribe_order_type: '0',
        swipe_type: '0',
        need_calendar_schema: 'false',
        subscribe_offset: '0',
        ...(session ? { session_id: session } : {})
      }),
    'subscribe_items',
    50
  )
  const result: Shelf['reservations'] = []
  for (const row of rows) {
    if (typeof row.is_online === 'boolean' && row.is_online !== online) continue
    const drama = metadata(row, !online)
    if (!drama) continue
    const raw = string(row, 'item_id')
    result.push({
      drama,
      itemId: numericID(raw) && raw !== '0' ? raw : drama.sourceId,
      online,
      updatedAt: millis(string(row, 'subscribe_time', 'create_time', 'schedule_publish_time'))
    })
  }
  return result
}
type CloudEntry = HistoryEntry
function positive(row: Row, ...fields: string[]) {
  return fields.map(key => string(row, key)).find(value => numericID(value) && !/^0+$/.test(value)) || ''
}

export async function history(call: Call, type: number) {
  const rows = await pages(
    offset =>
      call(historyPath, {
        book_type: String(type),
        offset: String(offset),
        limit: '100',
        query_soft_deleted: 'false',
        is_first_load: String(offset === 0),
        last_min_read_timestamp_ms: '0',
        full_field: 'false'
      }),
    'data_list',
    2000
  )
  const result: CloudEntry[] = []
  for (const row of rows) {
    const id = positive(row, 'book_id_str', 'book_id', 'series_id')
    if (!id) continue
    const drama = metadata({ ...row, series_id_str: id })
    const bookType = Number(positive(row, 'book_type')) || type
    const episodeNumber = Number(positive(row, 'vid_index', 'chapter_index')) || (bookType === 4 ? 1 : 0)
    if (!drama || !Number.isSafeInteger(episodeNumber) || !episodeNumber) continue
    if (bookType === 4 && !drama.episodeCount) drama.episodeCount = 1
    result.push({
      drama,
      bookType,
      episodeId: positive(row, 'vid', 'item_id_str', 'item_id'),
      episodeNumber,
      position: Math.max(0, Number(row.current_play_position) || 0) / 1000,
      duration: Math.max(0, Number(row.duration) || 0) / 1000,
      updatedAt: millis(
        positive(
          row,
          'read_timestamp_ms',
          'update_timestamp_ms',
          'read_timestamp',
          'read_time',
          'last_read_time',
          'update_time',
          'modify_time'
        )
      )
    })
  }
  return result
}

function fillHistory(best: CloudEntry, other: CloudEntry): CloudEntry {
  const same =
    best.episodeNumber === other.episodeNumber &&
    (!best.episodeId || !other.episodeId || best.episodeId === other.episodeId)
  return {
    ...best,
    drama: mergeDramas([other.drama], [best.drama])[0],
    episodeId: best.episodeId || (same ? other.episodeId : ''),
    duration: best.duration || (same ? other.duration : 0)
  }
}

/** 短剧、专辑、单视频可能重复。相同时间优先较靠后的集数及位置，不挪用另一集的 ID。 */
export function mergedHistory(remote: CloudEntry[], local: HistoryEntry[]) {
  const grouped = new Map<string, CloudEntry>()
  const saved = new Map(local.map(entry => [entry.drama.id, entry]))
  for (const entry of remote) {
    const id = entry.drama.id
    const prior = grouped.get(id)
    if (!prior) {
      grouped.set(id, entry)
      continue
    }
    const order =
      entry.updatedAt - prior.updatedAt || entry.episodeNumber - prior.episodeNumber || entry.position - prior.position
    const [best, other] = order > 0 ? [entry, prior] : [prior, entry]
    grouped.set(id, fillHistory(best, other))
  }
  // 另一台设备稍晚提交的低进度不覆盖当前断点。超过两分钟视作有意重看。
  return [...grouped.values()].map(entry => {
    const prior = saved.get(entry.drama.id)
    if (!prior) return entry
    const delta = entry.updatedAt - prior.updatedAt
    const ahead = entry.episodeNumber - prior.episodeNumber || entry.position - prior.position
    if (!entry.updatedAt && ahead > 0)
      return fillHistory({ ...entry, updatedAt: Math.max(Date.now(), prior.updatedAt) }, prior)
    if (delta <= 0 || (delta < 120000 && ahead < 0)) return prior
    return fillHistory(entry, prior)
  })
}

export async function upload(call: Call, entry: CloudEntry) {
  const { drama, episodeNumber: vid_index, episodeId } = entry
  if (
    !numericID(drama.sourceId) ||
    !numericID(episodeId) ||
    episodeId === '0' ||
    drama.sourceId === '0' ||
    !(vid_index > 0)
  )
    throw Error('无效的云端剧集')
  const pos = Math.round(entry.position * 1000),
    total = Math.round(entry.duration * 1000)
  const common = {
    book_id: drama.sourceId,
    book_type: entry.bookType || 2,
    vid_index,
    read_timestamp_ms: entry.updatedAt,
    is_listen_mode: false,
    effective_consumption_status: 1
  }
  const result = await call(
    '/reading/bookapi/read_history/update/v',
    {},
    {
      update_datas: [
        {
          ...common,
          book_id_str: drama.sourceId,
          book_name: drama.title,
          thumb_url: drama.cover,
          vid: episodeId,
          chapter_index: vid_index,
          current_play_position: pos,
          duration: total,
          episode_cnt: drama.episodeCount,
          player_accumulate_total_time: pos,
          is_delete: false,
          use_soft_delete: false,
          genre_type: 2150,
          update_timestamp_ms: 0
        }
      ]
    }
  )
  if (list(result.update_fail_datas).length) throw Error('红果未接收本次记录')
  await call(
    '/reading/bookapi/read_progress/upload/v1/',
    {},
    {
      write_mode: 1,
      books: [
        {
          ...common,
          item_id: episodeId,
          current_play_time: pos,
          current_total_time: total,
          episode_count: drama.episodeCount,
          progress_rate: total > 0 ? Math.min(1, pos / total).toFixed(4) : '0',
          player_cumulative_total_duration: pos
        }
      ]
    }
  )
}
