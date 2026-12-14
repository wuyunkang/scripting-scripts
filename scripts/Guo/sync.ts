import { authenticated, cooldown, currentAccount } from './account'
import { favorites, reservations, upload, type Call } from './cloud'
import { numericID } from './parse'
import { library, observeChanges, type ShelfChange } from './store'
import type { HistoryEntry } from './types'

async function change(call: Call, event: Exclude<ShelfChange, { type: 'history' }>) {
  const id = event.drama.sourceId
  if (event.type === 'follow') {
    if (!numericID(id)) throw Error('剧集编号无效')
    await call(
      '/reading/bookapi/bookshelf/video/update/v1/',
      {},
      {
        is_cancelled: false,
        update_bookshelf_video_list: [
          {
            book_id: id,
            book_type: 2,
            modify_time: Date.now(),
            video_shelf_operate_type: event.enabled ? 0 : 1,
            ...(!event.enabled ? { group_name: '' } : {})
          }
        ]
      }
    )
    if ((await favorites(call)).some(v => v.drama.sourceId === id) !== event.enabled) throw Error('追剧变更尚未同步')
    return
  }
  const online = !!event.previous?.online
  const item = event.previous?.itemId || id
  if (!numericID(item)) throw Error('预约编号无效')
  if (event.enabled)
    await call(
      '/reading/bookapi/search/uncover_subscribe/v1/',
      {},
      {
        item_id: item,
        item_type: 3,
        op_type: 1,
        subscribe_source: 0
      }
    )
  else
    await call(
      '/reading/user/subscribe/delete/v1/',
      {},
      {
        item_id: [item],
        all_select: false,
        not_del_item_id: [],
        is_online: online,
        tab_type: 13
      }
    )
  if (
    (await reservations(call, online)).some(r => r.itemId === item || (!!id && r.drama.sourceId === id)) !==
    event.enabled
  )
    throw Error('预约变更尚未同步')
}

const pending = new Map<string, HistoryEntry>()
let timer: ReturnType<typeof setTimeout> | undefined
let chain: Promise<void> = Promise.resolve()
let generation = 0
export function syncEnabled() {
  return !!Storage.get<boolean>('guo.cloud.enabled') && !!currentAccount()
}
function report(message: string) {
  Storage.set('guo.cloud.warning', message)
}
export function stopSync() {
  generation++
  observeChanges()
  clearTimeout(timer)
  timer = undefined
  pending.clear()
}
function schedule() {
  timer ??= setTimeout(() => void flush(), Math.max(15000, cooldown - Date.now()))
}
export function startSync() {
  stopSync()
  if (!syncEnabled()) return
  const stamp = generation
  const call = authenticated()
  observeChanges(event => {
    if (event.type === 'history') {
      pending.set(event.entry.drama.id, event.entry)
      schedule()
    } else {
      chain = chain
        .then(async () => {
          if (stamp === generation) await change(call, event)
        })
        .catch(e => {
          if (stamp !== generation) return
          report(String(e.message))
          void Dialog.alert('已保存在本机。' + e.message)
        })
    }
  })
}
export async function flush() {
  clearTimeout(timer)
  timer = undefined
  if (!pending.size || !syncEnabled()) return chain
  const stamp = generation
  const call = authenticated()
  chain = chain.then(async () => {
    for (const [id, entry] of [...pending]) {
      if (stamp !== generation) break
      if (Date.now() < cooldown) {
        schedule()
        break
      }
      if (pending.get(id) !== entry) continue
      pending.delete(id)
      // 合并队列期间，用户可能清除了记录，或手动同步拿到了更靠后的云端断点。
      const latest = library().history.find(row => row.drama.id === id)
      if (
        !latest ||
        latest.updatedAt !== entry.updatedAt ||
        latest.episodeId !== entry.episodeId ||
        latest.position !== entry.position
      )
        continue
      try {
        await upload(call, entry)
      } catch (e) {
        if (stamp !== generation) return
        report(e instanceof Error ? e.message : '进度暂未同步')
        if (cooldown > Date.now() && !pending.has(id)) {
          pending.set(id, entry)
          schedule()
        }
      }
    }
  })
  return chain
}
