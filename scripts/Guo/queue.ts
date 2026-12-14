import type { CatalogCursor, CatalogPage, Drama } from './types'
import { mergeDramas, numericID, parseDrama } from './parse'

export function parseLink(text: string) {
  const url = text.match(/https?:\/\/(?:www\.)?hongguoduanju\.com\/[^\s<>"]+/i)?.[0]
  if (!url) return null
  const path = url.replace(/^https?:\/\/[^/]+/i, '')
  const play = path.match(/^\/player\/(\d+)\/(\d+)(?=[?#/]|$|[。，！])/)
  const series = play?.[1] || (/^\/detail\?/.test(path) && path.match(/[?&]series_id=(\d+)(?=[&#]|$|[。，！])/)?.[1])
  if (!series || !numericID(series) || (play && !numericID(play[2]))) return null
  return { drama: parseDrama({ series_id: series, series_title: '红果短剧' })!, episode: play?.[2] }
}

export type LoadPage = (cursor: CatalogCursor | null) => Promise<CatalogPage>

/** 仅保持当前页队列和游标，不缓存播放器或带时效的媒体地址。 */
export class BingeQueue {
  private items: Drama[]
  private index: number
  private cursor: CatalogCursor | null = null
  private ended = false
  private inflight?: Promise<Drama>
  constructor(items: Drama[], start = 0) {
    const focus = items[start]?.id
    this.items = mergeDramas(items).filter(item => item.episodeCount > 0)
    this.index = this.items.length
      ? Math.max(
          0,
          this.items.findIndex(item => item.id === focus)
        )
      : -1
  }
  get count() {
    return this.items.length
  }
  get current(): Drama | undefined {
    return this.items[this.index]
  }
  get hasPrevious() {
    return this.index > 0
  }
  step(direction: number, load: LoadPage): Promise<Drama> {
    return (this.inflight ??= this.advance(direction, load).finally(() => {
      this.inflight = undefined
    }))
  }
  private async advance(direction: number, load: LoadPage) {
    const index = Math.max(0, this.index + (direction < 0 ? -1 : 1))
    for (let i = 0; !this.ended && index >= this.count && i < 4; i++) {
      const page = await load(this.cursor)
      this.items = mergeDramas(
        this.items,
        page.items.filter(d => d.episodeCount > 0)
      )
      this.cursor = page.next
      this.ended = !page.next
    }
    if (!this.items[index])
      throw new Error(!this.count ? '暂无已上线剧集' : this.ended ? '已经是最后一部' : '没有新剧，请重试')
    this.index = index
    return this.items[index]
  }
}
