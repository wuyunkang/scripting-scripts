import { AbortController } from 'scripting'
import type { AbortSignal } from 'scripting'
import { providerFor } from './hongguo'
import { prepareMedia } from './prepare_media'
import type { PreparedMedia } from './prepare_media'
import type { Drama, DramaDetail, Episode, MediaSource } from './types'

interface Ready {
  plan: MediaSource
  prepared: PreparedMedia
}

interface Job {
  key: string
  controller: AbortController
  result: Promise<Ready | null>
  expiry: ReturnType<typeof setTimeout>
}

// 预热只属于一个详情页。take 成功后临时文件归下一集播放器管理。
export class Preloader {
  private job?: Job

  clear() {
    const job = this.job
    if (!job) return
    this.job = undefined
    clearTimeout(job.expiry)
    job.controller.abort()
    void job.result.then(item => item?.prepared.release()).catch(() => {})
  }

  warm(drama: Drama, episode: Episode) {
    const key = drama.id + ':' + episode.id
    if (this.job?.key === key) return
    this.clear()
    const controller = new AbortController()
    const { signal } = controller
    const result = providerFor(drama)
      .resolve(drama, episode, signal)
      .then(async plan => {
        if (signal.aborted) return null
        const prepared = await prepareMedia(plan, signal, () => {})
        return { plan, prepared }
      })
      .catch(() => null)
    this.job = { key, controller, result, expiry: setTimeout(() => this.clear(), 180000) }
  }

  async take(drama: Drama, episode: Episode, signal: AbortSignal): Promise<Ready | null> {
    const job = this.job
    if (!job || job.key !== drama.id + ':' + episode.id || signal.aborted) {
      this.clear()
      return null
    }
    this.job = undefined
    clearTimeout(job.expiry)
    const abort = () => job.controller.abort()
    signal.addEventListener('abort', abort)
    try {
      const item = await job.result
      if (!signal.aborted) return item
      await item?.prepared.release()
      return null
    } finally {
      signal.removeEventListener('abort', abort)
    }
  }
}

export function destinationFor(detail: DramaDetail, episode: Episode) {
  const title = Array.from(detail.drama.title.replace(/[\x00-\x1f.\\/:*?"<>|]/g, '').trim())
    .slice(0, 52)
    .join('')
  const folder =
    FileManager.documentsDirectory + '/红果/' + (title || '短剧') + '-' + detail.drama.sourceId.replace(/\D/g, '')
  const destination = folder + '/第' + String(episode.number).padStart(3, '0') + '集.mp4'
  return { folder, destination }
}

export async function saveEpisode(
  detail: DramaDetail,
  episode: Episode,
  media: PreparedMedia,
  signal: AbortSignal
): Promise<string> {
  if (!detail.extras?.canDownload) throw new Error('本剧暂不支持下载')
  const check = () => {
    if (signal.aborted) throw new Error('下载已取消')
  }
  check()
  const { folder, destination } = destinationFor(detail, episode)
  if (await FileManager.exists(destination)) throw new Error('本集已存在，请在「文件」中查看')
  await FileManager.createDirectory(folder, true)
  check()
  if (media.materialize) {
    const local = await media.materialize(signal)
    try {
      check()
      await FileManager.copyFile(local.url, destination)
      return destination
    } finally {
      await local.release()
    }
  }
  if (media.url.startsWith(FileManager.temporaryDirectory + '/guo-playback-')) {
    await FileManager.copyFile(media.url, destination)
    return destination
  }
  if (!/^https?:\/\//.test(media.url)) throw new Error('不支持下载此媒体')
  const queue = await DownloadManager.open({ identifier: 'guo-save-v1', mode: 'foreground', maxConcurrentTasks: 1 })
  let task: DownloadManager.Task | undefined
  const abort = () => {
    void task?.cancel().catch(() => {})
  }
  signal.addEventListener('abort', abort)
  try {
    check()
    const temp = FileManager.temporaryDirectory + '/guo-save-' + UUID.string() + '.mp4'
    task = await queue.download({ url: media.url, headers: media.headers, destination: temp })
    if (signal.aborted) {
      await task.cancel()
      check()
    }
    await task.waitUntilFinished()
    check()
    await FileManager.copyFile(temp, destination)
    return destination
  } finally {
    signal.removeEventListener('abort', abort)
    await task?.remove({ deleteFile: true }).catch(() => {})
    queue.dispose()
  }
}
