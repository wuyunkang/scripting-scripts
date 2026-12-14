const { test } = require('node:test')
const assert = require('node:assert/strict')
const { runtime } = require('./runtime.cjs')

function setup() {
  const { load } = runtime()
  const store = load('store')
  const list = () => store.library().reservations
  const local = load('parse').parseDrama({ series_id: '123', series_title: '清晨' })
  async function pull(online, ...rows) {
    const reservations = await load('cloud').reservations(async () => ({ subscribe_items: rows }), online)
    store.mergeCloud({ reservations, history: [], follows: [] })
  }
  return { store, local, list, pull }
}
const teaser = { item_id: '123', name: '清晨', schedule_publish_time: 2000000000 }
const released = { item_id: '123', subscribe_data: { series_id: '789', title: '清晨', episode_cnt: 16 } }

test('云端预告只有预约编号时不能当剧集播放，上线后换用真实剧集编号并保留取消预约所需的编号', async () => {
  const { store, list, pull } = setup()
  await pull(false, teaser)
  assert.equal(list()[0].drama.sourceId, '')
  await pull(true, released)
  await pull(false, teaser)
  assert.equal(list().length, 1)
  assert.equal(list()[0].drama.sourceId, '789')
  assert.equal(list()[0].online, true)
  let change
  store.observeChanges(event => {
    change = event
  })
  store.reserve(list()[0].drama, false)
  assert.equal(change.previous.itemId, '123')
  assert.equal(list().length, 0)
})

test('上新页本地预约与同编号云端预告合并，保留已知剧集编号并能切换到已上线记录', async () => {
  const { store, local, list, pull } = setup()
  store.reserve(local, true)
  await pull(false, teaser)
  assert.equal(list().length, 1)
  assert.equal(list()[0].drama.sourceId, '123')
  assert.equal(list()[0].itemId, '123')
  await pull(true, released)
  assert.equal(list().length, 1)
  assert.equal(list()[0].drama.sourceId, '789')
  assert.equal(list()[0].drama.episodeCount, 16)
})

test('不同预约编号的同名预告独立，真实剧集编号相同而预约编号变化时更新删除凭据', async () => {
  const { list, pull } = setup()
  await pull(false, teaser, { ...teaser, item_id: '456' })
  assert.equal(list().length, 2)
  await pull(true, released)
  await pull(true, { ...released, item_id: '999' })
  assert.equal(list().length, 2)
  assert.equal(list().find(r => r.online).itemId, '999')
  assert.equal(list().find(r => !r.online).itemId, '456')
})

test('先拉取云预告再在上新页预约不会重复推送，复用同一预约编号的不同真实剧集不能互相覆盖', async () => {
  const { store, local, list, pull } = setup()
  const changes = []
  store.observeChanges(event => changes.push(event))
  await pull(false, teaser)
  store.reserve(local, true)
  assert.equal(list().length, 1)
  assert.equal(list()[0].drama.sourceId, '123')
  await pull(true, released, { ...released, subscribe_data: { ...released.subscribe_data, series_id: '790' } })
  assert.equal(list().length, 2)
  assert.ok(list().every(row => row.online))
  assert.equal(changes.length, 0)
})
