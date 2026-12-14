const { test } = require('node:test')
const assert = require('node:assert/strict')
const { runtime } = require('./runtime.cjs')

const e1 = { id: '1001', number: 1 },
  e2 = { id: '1002', number: 2 }
const makeDrama = (load, id = '999') =>
  load('parse').parseDrama({ series_id: id, series_title: '续播验证', episode_cnt: 2 })
function pull(store, ...history) {
  store.mergeCloud({ history, follows: [], reservations: [] })
}
function restart(state) {
  const env = runtime()
  for (const [k, v] of state.storage) env.state.storage.set(k, v)
  return env.load('store')
}
test('切换剧集摘要、播放和云同步时保留已有专辑与季号', () => {
  const { load } = runtime(),
    store = load('store'),
    drama = makeDrama(load)
  const rich = { ...drama, albumID: '1234', season: 2 }
  store.setFollow(rich, 'watching')
  store.saveProgress(rich, e1, 12, 100)
  store.updateMetadata(drama)
  store.saveProgress(drama, e2, 5, 100)
  const remote = { ...store.library().history[0], drama, updatedAt: Date.now() + 500 }
  store.mergeCloud({
    history: [remote],
    follows: [{ drama, status: 'watching', updatedAt: remote.updatedAt }],
    reservations: []
  })
  for (const entry of [store.library().history[0], store.library().follows[0]]) {
    assert.equal(entry.drama.albumID, '1234')
    assert.equal(entry.drama.season, 2)
  }
})
test('删除历史仅在本机隐藏旧云记录，重启或重新拉取后保持，后续新观看可恢复', () => {
  const { state, load } = runtime()
  const store = load('store'),
    drama = makeDrama(load)
  store.setFollow(drama, 'want')
  store.saveProgress(drama, e1, 42, 100)
  const old = store.library().history[0]
  store.removeHistory(drama.id)
  const after = restart(state)
  pull(after, old)
  assert.equal(after.library().history.length, 0)
  assert.equal(after.library().follows.length, 1)
  pull(after, { ...old, updatedAt: Date.now() + 10000, position: 53 })
  assert.equal(after.library().history[0].position, 53)
})

test('清空本机历史不让旧进度回流，手动重看恢复为新进度，写入失败仍保留原记录', () => {
  const { state, load } = runtime(),
    store = load('store')
  const first = makeDrama(load),
    other = makeDrama(load, '888')
  for (const drama of [first, other]) store.saveProgress(drama, e1, 42, 100)
  const old = store.library().history
  state.failWrite = true
  assert.throws(() => store.removeHistory())
  assert.equal(store.library().history.length, 2)
  state.failWrite = false
  store.removeHistory()
  pull(store, ...old)
  assert.equal(store.library().history.length, 0)
  store.saveProgress(first, e2, 7, 100)
  assert.equal(store.library().history.length, 1)
  assert.equal(store.library().history[0].position, 7)
  assert.equal(store.library().history[0].positions?.[e1.id], undefined)
})

test('分集断点独立，云端切至其他集后本机未看完的一集仍可续播，到片尾重看从零开始', async t => {
  const { state, load } = runtime(),
    store = load('store'),
    drama = makeDrama(load)
  store.saveProgress(drama, e1, 38, 100)
  const old = store.library().history[0]
  pull(store, {
    ...old,
    episodeId: e2.id,
    episodeNumber: 2,
    position: 24,
    updatedAt: Date.now() + 1,
    positions: undefined,
    bookType: 3
  })
  load('hongguo').hongguo.resolve = async () => ({ url: 'https://example.com/1', headers: {} })
  load('views/Player').PlayerView({ detail: { drama, episodes: [e1, e2] }, episode: e1, onNext() {}, onClose() {} })
  t.after(state.effects.shift()())
  await new Promise(resolve => setImmediate(resolve))
  const player = state.players[0]
  player.duration = 100
  player.onReadyToPlay()
  assert.equal(player.currentTime, 38)
  player.currentTime = 100
  player.onEnded()
  const finished = store.library().history[0]
  assert.equal(finished.positions[e1.id], 0)
  assert.equal(finished.positions[e2.id], 24)
  assert.equal(finished.bookType, 3)
  assert.equal(load('extras').startingEpisode([e1, e2], finished).id, e2.id)
})
