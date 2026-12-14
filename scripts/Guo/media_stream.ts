import { fetch, AbortController } from 'scripting'
import type { AbortSignal } from 'scripting'
import { Buffer } from 'buffer'
import type { MediaVariant } from './types'
import { progressiveMP4 } from './media_boxes'

const blockSize = 512 * 1024
const cacheBlocks = 8

export function range(header: string, size: number): [number, number] | null {
  const parts = /^bytes=(\d*)-(\d*)$/i.exec(header.trim())
  if (!parts || (!parts[1] && !parts[2])) return null
  const start = parts[1] ? Number(parts[1]) : Math.max(0, size - Number(parts[2]))
  const end = parts[1] && parts[2] ? Math.min(size - 1, Number(parts[2])) : size - 1
  return start <= end && start < size ? [start, end] : null
}

async function block(media: MediaVariant, start: number, total: number, signal: AbortSignal) {
  const last = Math.min(start + blockSize, total || Infinity) - 1
  const res = await fetch(media.url, {
    headers: { ...media.headers, Range: 'bytes=' + start + '-' + last },
    signal,
    timeout: 10
  })
  const bytes = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(res.headers.get('content-range') || '')
  const size = Number(bytes?.[3])
  if (
    res.status !== 206 ||
    !bytes ||
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    Number(bytes[1]) !== start ||
    Number(bytes[2]) !== Math.min(last, size - 1) ||
    (total && total !== size)
  )
    throw new Error('分段读取不可用')
  const body = Buffer.from(await res.arrayBuffer())
  if (body.length !== Number(bytes[2]) - start + 1) throw new Error('分段读取不完整')
  return { body, size }
}

/** 使用本机回环服务向 AVPlayer 提供按需解码的 MP4 分段，下载仍使用原始 CDN。 */
export async function openStream(media: MediaVariant, signal: AbortSignal) {
  const { size, body } = await block(media, 0, 0, signal)
  if (signal.aborted) throw new Error('请求已取消')
  const decode = progressiveMP4(body, size, media.decryptionKey!)
  const head = decode(0, body)
  const cache = new Map<number, Promise<Buffer>>()
  const controller = new AbortController()
  const server = new HttpServer()
  const path = '/guo-' + UUID.string() + '.mp4'
  server.listenAddressIPv4 = '127.0.0.1'

  function read(index: number) {
    if (index === 0) return Promise.resolve(head)
    const old = cache.get(index)
    if (old) return old
    const offset = index * blockSize
    const part = block(media, offset, size, controller.signal)
      .then(value => decode(offset, value.body))
      .catch(error => {
        cache.delete(index)
        throw error
      })
    if (cache.size >= cacheBlocks) cache.delete(cache.keys().next().value!)
    cache.set(index, part)
    return part
  }

  const common = { 'Accept-Ranges': 'bytes', 'Content-Type': 'video/mp4', 'Cache-Control': 'no-store' }
  server.registerAsyncHandler(path, async req => {
    if (controller.signal.aborted) return HttpResponse.notFound()
    if (req.method === 'HEAD') {
      return HttpResponse.raw(200, 'OK', { headers: { ...common, 'Content-Length': String(size) } })
    }
    if (req.method !== 'GET') return HttpResponse.notFound()
    const header = req.headers.range || req.headers.Range
    const slot = range(header || 'bytes=0-', size)
    if (!slot)
      return HttpResponse.raw(416, 'Range Not Satisfiable', { headers: { 'Content-Range': 'bytes */' + size } })
    const [start, last] = slot
    // AVPlayer 常先探测两个字节，再请求到文件末尾。限制单次分配，拖动不会下载整部剧。
    const end = Math.min(last, start + 2 * blockSize - 1)
    const partial = !!header || end + 1 < size
    try {
      const data = new Uint8Array(end - start + 1)
      for (let offset = start; offset <= end;) {
        const buf = await read(Math.floor(offset / blockSize))
        if (controller.signal.aborted) return HttpResponse.notFound()
        const from = offset % blockSize
        const to = Math.min(buf.length, from + end - offset + 1)
        data.set(buf.subarray(from, to), offset - start)
        offset += to - from
      }
      const body = Data.fromUint8Array(data)
      if (!body) return HttpResponse.internalServerError()
      return HttpResponse.raw(partial ? 206 : 200, partial ? 'Partial Content' : 'OK', {
        headers: {
          ...common,
          'Content-Length': String(data.length),
          ...(partial ? { 'Content-Range': 'bytes ' + start + '-' + end + '/' + size } : {})
        },
        body
      })
    } catch {
      return HttpResponse.internalServerError()
    }
  })
  const close = () => {
    signal.removeEventListener('abort', close)
    if (controller.signal.aborted) return
    controller.abort()
    server.stop()
    cache.clear()
  }
  try {
    const error = server.start({ port: 0, forceIPv4: true, maxRequestBodySize: 1024 })
    if (error || !server.port || signal.aborted) throw new Error('本地媒体服务未启动')
    signal.addEventListener('abort', close)
    return { url: 'http://127.0.0.1:' + server.port + path, headers: {}, release: async () => close() }
  } catch (error) {
    close()
    throw error
  }
}
