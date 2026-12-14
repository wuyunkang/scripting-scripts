import { AbortController } from 'scripting'
import type { DramaDetail, Episode } from './types'
import type { Season } from './extras'
import { hongguo } from './hongguo'
import { parseDrama } from './parse'
import { destinationFor, saveEpisode } from './extras_media'
import { prepareMedia } from './prepare_media'

type Job = {
  key: string
  batch?: string
  batchTitle?: string
  batchTotal?: number
  title: string
  series: string
  episode: string
  number: number
  status: 'pending' | 'running' | 'paused' | 'failed'
}
const key = 'guo.downloads.v1'
let rows: Job[] | undefined
let current: { key: string; task: AbortController } | undefined
const listeners = new Set<() => void>()
let worker: Promise<void> | undefined
export function jobs(): Job[] {
  // 退出脚本后保留队列。用户选择继续时重新获取本集媒体。
  return (rows ??= (Storage.get<Job[]>(key) || []).map(j => ({
    ...j,
    status: j.status === 'failed' ? 'failed' : 'paused'
  })))
}
export function watchJobs(fn: () => void) {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}
function commit(next: Job[]) {
  if (!Storage.set(key, next)) throw Error('下载队列保存失败')
  rows = next
  for (const fn of listeners) fn()
}
function mark(id: string, status: Job['status']) {
  commit(jobs().map(row => (row.key === id ? { ...row, status } : row)))
}
export function cancel(id: string) {
  if (current?.key === id) current.task.abort()
  commit(jobs().filter(row => row.key !== id))
}

export function batches(queue: Job[]) {
  const grouped = new Map<string, { id: string; title: string; total: number; remaining: number; tasks: Job[] }>()
  for (const task of queue) {
    const id = task.batch || task.key
    const group = grouped.get(id) || {
      id,
      title: task.batchTitle || task.title,
      total: task.batchTotal || 1,
      remaining: 0,
      tasks: [] as Job[]
    }
    group.tasks.push(task)
    group.remaining++
    grouped.set(id, group)
  }
  return Array.from(grouped.values())
}

export function cancelBatch(id: string) {
  const remaining = jobs().filter(task => (task.batch || task.key) !== id)
  if (current && !remaining.some(job => job.key === current?.key)) current.task.abort()
  commit(remaining)
}
export function pause(id: string) {
  if (current?.key === id) current.task.abort()
  mark(id, 'paused')
}
export function resume(id: string) {
  mark(id, 'pending')
  launch()
}
export function pauseAll() {
  current?.task.abort()
  if (rows?.some(j => j.status === 'running' || j.status === 'pending'))
    commit(rows.map(j => (j.status === 'failed' ? j : { ...j, status: 'paused' })))
}
export async function finished() {
  while (worker) await worker
}
function launch() {
  if (worker) return
  worker = processQueue()
    .catch(e => Dialog.alert(String(e)))
    .finally(() => {
      worker = undefined
    })
}
async function processQueue() {
  for (;;) {
    const job = jobs().find(row => row.status === 'pending')
    if (!job) return
    const task = new AbortController()
    current = { key: job.key, task }
    const { signal } = task
    mark(job.key, 'running')
    try {
      const drama = parseDrama({ series_id: job.series, series_title: job.title })
      if (!drama) throw Error('无效剧集')
      const detail = await hongguo.detail(drama, signal)
      const episode = detail.episodes.find(item => item.id === job.episode)
      if (!episode || !detail.extras?.canDownload) throw Error('暂不支持下载')
      if (signal.aborted) continue
      if (!(await FileManager.exists(destinationFor(detail, episode).destination))) {
        const plan = await hongguo.resolve(detail.drama, episode, signal)
        const media = await prepareMedia(plan, signal, () => {})
        try {
          await saveEpisode(detail, episode, media, signal)
        } finally {
          await media.release()
        }
      }
      if (!signal.aborted) commit(jobs().filter(row => row.key !== job.key))
    } catch {
      if (!signal.aborted) mark(job.key, 'failed')
    } finally {
      current = undefined
    }
  }
}

export async function enqueue(
  detail: DramaDetail,
  scope: 'episode' | 'season' | 'series',
  selected?: Episode,
  seasons: Season[] = []
) {
  if (!detail.extras?.canDownload) throw Error('红果暂未开放本剧下载')
  const batch = [detail]
  let skipped = 0
  if (scope === 'series') {
    for (const { drama } of seasons) {
      if (!drama.episodeCount || batch.some(d => d.drama.id === drama.id)) continue
      const season = await hongguo.detail(drama)
      if (season.extras?.canDownload) batch.push(season)
      else skipped++
    }
  }
  const next = [...jobs()]
  const seen = new Set(next.map(j => j.key))
  let count = 0
  for (const season of batch) {
    for (const ep of season.episodes) {
      if (scope === 'episode' && ep.id !== selected?.id) continue
      const key = season.drama.id + ':' + ep.id
      if (seen.has(key)) continue
      seen.add(key)
      next.push({
        key,
        series: season.drama.sourceId,
        title: season.drama.title,
        episode: ep.id,
        number: ep.number,
        status: 'pending'
      })
      count++
    }
  }
  if (count) {
    const batch = UUID.string()
    for (const task of next.slice(-count)) {
      task.batch = batch
      task.batchTitle = detail.drama.title
      task.batchTotal = count
    }
    commit(next)
    launch()
  }
  await Dialog.alert(
    (count ? '已加入 ' + count + ' 集，可在设置中管理' : '没有新任务') +
      (skipped ? '，跳过 ' + skipped + ' 季未开放下载的剧集' : '')
  )
}
