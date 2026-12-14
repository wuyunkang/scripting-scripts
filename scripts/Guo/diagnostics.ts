import { AbortController } from 'scripting'
import { hongguo, resolveSDKMedia } from './hongguo'
import { prepareMedia } from './prepare_media'
import type { PreparedMedia } from './prepare_media'

// 只验证匿名红果线路。单独创建静音播放器，不接入追剧历史和账号同步。
export async function verifyOnline(): Promise<string> {
  const controller = new AbortController()
  const { signal } = controller
  let stage = '红果目录'
  let timeout: number | undefined
  let poll: number | undefined
  let player: AVPlayer | undefined
  let media: PreparedMedia | undefined
  const deadline = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => {
      controller.abort()
      reject(new Error())
    }, 60000)
  })
  function bounded<T>(task: Promise<T>) {
    return Promise.race([task, deadline])
  }
  try {
    const page = await bounded(hongguo.catalog(hongguo.categories[0], null, signal))
    const drama = page.items.find(item => item.episodeCount > 0) || page.items[0]
    if (!drama) throw new Error()
    stage = '分集列表'
    const detail = await bounded(hongguo.detail(drama, signal))
    const episode = detail.episodes[0]
    if (!episode) throw new Error()
    stage = '红果 SDK 取流'
    const plan = await bounded(resolveSDKMedia(episode.id, signal))
    stage = '媒体准备'
    const source = await bounded(
      prepareMedia(plan, signal, () => {}).then(async result => {
        // 某些本地操作不能立刻取消，超时后仍须回收临时文件。
        if (signal.aborted) {
          await result.release()
          throw new Error()
        }
        media = result
        return result
      })
    )
    stage = '原生播放器'
    const native = new AVPlayer()
    player = native
    native.volume = 0
    await bounded(
      new Promise<void>((resolve, reject) => {
        native.onError = () => reject(new Error())
        native.onReadyToPlay = () => {
          if (signal.aborted || poll !== undefined) return
          const start = native.currentTime
          if (!native.play(1)) return reject(new Error())
          poll = setInterval(() => {
            if (native.currentTime - start >= 1) resolve()
          }, 150)
        }
        if (!native.setSource(source.url, { headers: source.headers })) reject(new Error())
      })
    )
    const quality = plan.quality ? ' ' + plan.quality + 'P' : ''
    return '红果在线播放检查通过，原生播放器已静音播放' + quality + ' 视频 1 秒。'
  } catch {
    throw new Error(stage + (signal.aborted ? '超时' : '检查失败'))
  } finally {
    clearTimeout(timeout)
    clearInterval(poll)
    if (player) {
      player.onReadyToPlay = undefined
      player.onError = undefined
      player.pause()
      player.dispose()
    }
    controller.abort()
    await media?.release().catch(() => {})
  }
}
