// 参考 MyDouyin/internal/media/cenc.go 的渐进式 MP4 路径，改写为按块处理。
// 只接受 moov 前置、单一采样描述、逐样本 IV 的 cenc。其他结构使用原来的 FFmpeg 准备流程。
import { Buffer } from 'buffer'
import { createDecipheriv } from 'crypto'

type Box = { offset: number; end: number; name: string }
type Span = { start: number; end: number; iv: Buffer; consumed: number }

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('本集需要完整缓冲')
}

/** 仅改变首块内的盒类型，保持索引里的绝对字节偏移不变。 */
export function progressiveMP4(head: Buffer, total: number, key: string) {
  const secret = Uint8Array.from(Buffer.from(key, 'hex'))
  const spans: Span[] = []
  const u32 = (p: number) => head.readUInt32BE(p)
  const tag = (p: number) => head.toString('ascii', p, p + 4)
  const hide = (box: Box) => head.write('free', box.offset + 4, 4, 'ascii')
  function boxes(start: number, end: number, until = '') {
    const data: Box[] = []
    while (start < end) {
      check(start + 8 <= end)
      const size = u32(start)
      const box = { name: tag(start + 4), offset: start, end: start + size }
      check(size >= 8 && box.end <= end)
      data.push(box)
      if (box.name === until) break
      start = box.end
    }
    return data
  }
  function find(items: Box[], name: string): Box {
    const found = items.find(item => item.name === name)
    check(found)
    return found
  }
  const children = (box: Box) => boxes(box.offset + 8, box.end)
  const child = (box: Box, name: string) => find(children(box), name)
  const root = boxes(0, head.length, 'moov')
  const moov = find(root, 'moov')
  check(!children(moov).some(box => box.name === 'mvex'))
  for (const track of children(moov)) {
    if (track.name === 'pssh') hide(track)
    if (track.name !== 'trak') continue
    const table = children(child(child(child(track, 'mdia'), 'minf'), 'stbl'))
    const stsd = find(table, 'stsd')
    const entries = boxes(stsd.offset + 16, stsd.end)
    check(entries.length === 1)
    const entry = entries[0]
    if (entry.name !== 'encv' && entry.name !== 'enca') continue
    const fields = boxes(entry.offset + 8 + (entry.name === 'encv' ? 78 : 28), entry.end)
    const info = find(fields, 'sinf')
    const format = tag(child(info, 'frma').offset + 8)
    check(['hvc1', 'hev1', 'avc1', 'mp4a'].includes(format))
    check(tag(child(info, 'schm').offset + 12) === 'cenc')
    const tenc = child(child(info, 'schi'), 'tenc')
    const ivSize = head[tenc.offset + 15]
    check(head[tenc.offset + 14] === 1 && (ivSize === 8 || ivSize === 16))
    head.write(format, entry.offset + 4, 4, 'ascii')
    hide(info)
    for (const box of table) if (['saiz', 'saio', 'senc'].includes(box.name)) hide(box)

    const sizes = find(table, 'stsz')
    const chunks = find(table, 'stco')
    const map = find(table, 'stsc')
    const encryption = find(table, 'senc')
    const count = u32(sizes.offset + 16)
    const uniform = u32(sizes.offset + 12)
    const groups = u32(map.offset + 12)
    const chunkCount = u32(chunks.offset + 12)
    check(count > 0 && count <= 100000 && u32(encryption.offset + 12) === count)
    check(uniform || sizes.offset + 20 + count * 4 <= sizes.end)
    check(chunkCount <= count && chunks.offset + 16 + chunkCount * 4 <= chunks.end)
    check(groups > 0 && map.offset + 16 + 12 * groups <= map.end && u32(map.offset + 16) === 1)
    const flags = u32(encryption.offset + 8)
    check(flags === 0 || flags === 2)
    let cursor = encryption.offset + 16
    let sample = 0
    let group = 0
    for (let chunk = 0; chunk < chunkCount; chunk++) {
      if (group + 1 < groups && u32(map.offset + 16 + 12 * (group + 1)) === chunk + 1) group++
      const amount = u32(map.offset + 20 + 12 * group)
      let start = u32(chunks.offset + 16 + chunk * 4)
      check(start >= moov.end && amount > 0 && sample + amount <= count)
      for (let i = 0; i < amount; i++, sample++) {
        const end = start + (uniform || u32(sizes.offset + 20 + sample * 4))
        check(end <= total && cursor + ivSize <= encryption.end)
        const iv = head.subarray(cursor, cursor + ivSize)
        cursor += ivSize
        let segments = 0
        if (flags === 2) {
          segments = head.readUInt16BE(cursor)
          cursor += 2
          check(cursor + segments * 6 <= encryption.end)
        }
        if (segments === 0) spans.push({ start, end, iv, consumed: 0 })
        let consumed = 0
        for (let j = 0; j < segments; j++, cursor += 6) {
          start += head.readUInt16BE(cursor)
          const length = u32(cursor + 2)
          check(start + length <= end)
          if (length > 0) spans.push({ start, end: start + length, iv, consumed })
          consumed += length
          start += length
        }
        start = end
      }
    }
    check(sample === count && cursor === encryption.end)
  }
  check(spans.length > 0)
  spans.sort((left, right) => left.start - right.start)
  for (let i = 1; i < spans.length; i++) check(spans[i].start >= spans[i - 1].end)

  // 支持从任意字节继续。一个样本中的明文片段不消耗 CTR 计数器。
  return (offset: number, buffer: Buffer) => {
    for (const span of spans) {
      if (span.end <= offset) continue
      if (span.start >= offset + buffer.length) break
      const begin = Math.max(offset, span.start)
      const end = Math.min(offset + buffer.length, span.end)
      const skip = span.consumed + begin - span.start
      const iv = new Uint8Array(16)
      iv.set(span.iv)
      let carry = Math.floor(skip / 16)
      for (let i = 15; i >= 0 && carry; i--) {
        carry += iv[i]
        iv[i] = carry % 256
        carry = Math.floor(carry / 256)
      }
      const cipher = createDecipheriv('aes-128-ctr', secret, iv)
      const data = new Uint8Array((skip % 16) + end - begin)
      data.set(buffer.subarray(begin - offset, end - offset), skip % 16)
      const result = Buffer.concat([cipher.update(data), cipher.final()])
      check(result.length === data.length)
      buffer.set(result.subarray(skip % 16), begin - offset)
    }
    return buffer
  }
}
