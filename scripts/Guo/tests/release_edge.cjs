const { test } = require('node:test')
const assert = require('node:assert/strict')
const { runtime } = require('./runtime.cjs')

function setup(handler) {
  const { load } = runtime()
  load('hongguo').appGet = async (_, params) => ({ data: await handler(params) })
  return { api: load('catalog'), extras: load('extras_api') }
}

function drama(id, content_type) {
  return {
    is_online: true,
    subscribe_data: { series_id: String(id), series_title: '新剧' + id, content_type }
  }
}

test('类型为零会继续读取上新预告参数或标签，正式类型优先，空剧集编号回退到预约编号', async () => {
  const { api } = setup(() => ({
    subscribe_items: [
      {
        item_id: '21',
        name: '预告',
        content_type: 0,
        subscribe_data: { series_id: 0 },
        detail_schema: 'sslocal://detail?video_content_type=1007'
      },
      { ...drama(22, 0), categories: ['动态漫'] },
      { ...drama(23, 1), categories: ['动态漫'] },
      { ...drama(24, 0), content_type: 1004 }
    ]
  }))
  const page = await api.releases('20261215', '漫剧')
  assert.equal(page.items.map(i => i.sourceId).join(), '21,22,24')
  assert.equal(page.items[0].upcoming, true)
})

test('未知上新按每批十部查详情，按剧集编号复用已确认类型，未识别的条目仍留在真人剧', async () => {
  const { api, extras } = setup(() => ({ subscribe_items: Array.from({ length: 11 }, (_, i) => drama(i + 1, 0)) }))
  const batches = []
  extras.seriesBatch = async ids => {
    batches.push(ids.length)
    return ids
      .filter(id => id !== '5')
      .map(id => ({
        drama: { sourceId: id },
        extras: { format: id === '11' ? '漫剧' : '真人剧' }
      }))
  }
  assert.equal((await api.releases('20261214', '全部')).items.length, 11)
  assert.equal(batches.length, 0)
  assert.equal((await api.releases('20261214', '漫剧')).items.map(x => x.sourceId).join(), '11')
  const other = await api.releases('20261215', '真人剧')
  assert.equal(other.items.length, 10)
  assert.deepEqual(batches, [10, 1])
})

test('筛选少于十二条时按同一日期最多自动续拉八页，后续仍可手动翻页', async () => {
  const offsets = []
  const { api } = setup(params => {
    const offset = Number(params.offset)
    offsets.push(offset)
    assert.equal(params.target_date, '20261215')
    return {
      subscribe_items: Array.from({ length: offset === 0 ? 8 : 1 }, (_, i) =>
        drama(offset * 10 + i + 1, offset === 0 || offset >= 8 ? 1004 : 1)
      ),
      has_more: offset < 9,
      next_offset: offset + 1
    }
  })
  const first = await api.releases('20261215', '漫剧')
  assert.equal(first.items.length, 9)
  assert.equal(first.next.offset, 9)
  const tail = await api.releases('', '漫剧', first.next)
  assert.equal(tail.items.length, 1)
  assert.equal(tail.next, null)
  assert.deepEqual(offsets, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
})

test('补查类型时切换日期会取消旧查询，不发起下一批或后续页面', async () => {
  const controller = new AbortController()
  let calls = 0
  const { api, extras } = setup(() => ({
    subscribe_items: Array.from({ length: 11 }, (_, i) => drama(i + 1, 0)),
    has_more: true,
    next_offset: 12
  }))
  extras.seriesBatch = async (_, signal) => {
    assert.equal(signal, controller.signal)
    calls++
    controller.abort()
    throw Error('已取消')
  }
  await assert.rejects(api.releases('20261214', '漫剧', null, controller.signal), /取消/)
  assert.equal(calls, 1)
})

test('自动续页失败时保留已筛选结果和正确的重试游标', async () => {
  let attempt = 0
  const { api } = setup(params => {
    if (params.offset === '0')
      return { subscribe_items: [drama(1, 1)], has_more: true, next_offset: 15, session_id: 'first' }
    assert.equal(params.session_id, 'first')
    assert.equal(params.offset, '15')
    assert.equal(params.target_date, '20261216')
    if (attempt++ === 0) throw Error('断网')
    return { subscribe_items: [drama(2, 1)] }
  })
  const first = await api.releases('20261216', '真人剧')
  assert.equal(first.items[0].sourceId, '1')
  assert.equal(first.next.offset, 15)
  const more = await api.releases('', '真人剧', first.next)
  assert.equal(more.items[0].sourceId, '2')
  assert.equal(more.next, null)
})

test('跨日期复用正式类型时优先于冲突标签，标签优先于未知回退', async () => {
  const { api, extras } = setup(params => ({
    subscribe_items:
      params.target_date === '20261215'
        ? [drama(101, 1), drama(102, 0)]
        : [101, 102].map(id => ({ ...drama(id, 0), categories: ['动画'] }))
  }))
  extras.seriesBatch = async () => []
  assert.equal((await api.releases('20261215', '真人剧')).items.length, 2)
  const day = await api.releases('20261216', '漫剧')
  assert.equal(day.items.map(x => x.sourceId).join(), '102')
})
