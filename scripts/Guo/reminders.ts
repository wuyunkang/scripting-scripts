import { Notification } from 'scripting'
import { seriesBatch } from './extras_api'
import { library, updateMetadata } from './store'
import { numericID } from './parse'

/** 在启动与回到前台时检查已预约剧集，通知只对应一次由待上线到已上线的状态变化。 */
export async function refreshReservations() {
  const ids = library()
    .reservations.filter(r => !r.online && numericID(r.drama.sourceId))
    .map(r => r.drama.sourceId)
  const released = []
  for (let start = 0; start < ids.length; start += 10) {
    const batch = await seriesBatch(ids.slice(start, start + 10))
    for (const { drama } of batch) {
      if (!drama.episodeCount || !library().reservations.some(r => !r.online && r.drama.id === drama.id)) continue
      updateMetadata(drama)
      released.push(drama)
    }
  }
  if (!released.length) return
  const single = released.length === 1
  return Notification.schedule({
    title: single ? '《' + released[0].title + '》已上线' : released.length + ' 部预约已上线',
    body: single
      ? released[0].remark
      : released
          .slice(0, 3)
          .map(d => d.title)
          .join('、'),
    threadIdentifier: 'Guo.releases',
    userInfo: single ? { series: released[0].sourceId } : { library: true }
  })
}
