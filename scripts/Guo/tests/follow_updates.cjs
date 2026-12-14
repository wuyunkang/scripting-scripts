const { test } = require('node:test')
const assert = require('node:assert/strict')
const { runtime, liveFetch } = require('./runtime.cjs')

function setup(saved) {
  const { load, state, context } = runtime()
  if (saved) for (const [key, value] of saved) state.storage.set(key, value)
  let now = Date.UTC(2026, 11, 15)
  context.Date = class extends Date {
    static now() {
      return now
    }
  }
  const advance = minutes => {
    now += minutes * 60_000
  }
  const drama = (id, n = 5) =>
    load('parse').parseDrama({ series_id: String(id), series_title: '剧' + id, episode_cnt: n })
  const row = (id, n, extras = {}) => ({ drama: drama(id, n), extras })
  const invalid = []
  load('hongguo').invalidateDetail = drama => invalid.push(drama.id)
  const api = load('extras_api')
  const store = load('store')
  const updates = load('follow_updates')
  return { updates, state, context, api, store, row, drama, advance, invalid, load }
}

test('每 15 分钟只检查一批，更新剧集失效详情缓存，首次未知集数不误报或同步', async () => {
  const { store, updates, drama, api, row, state, advance, invalid } = setup()
  const first = drama(10, 40)
  store.setFollow(first, 'watching')
  store.setFollow(drama(11, 0), 'want')
  let calls = 0
  api.seriesBatch = async () => [row(10, ++calls === 1 ? 40 : 45), row(11, 80, { finished: true })]
  assert.equal(await updates.checkFollowUpdates(), 2)
  assert.equal(updates.followUpdates().unread, 0)
  advance(14)
  assert.equal(await updates.checkFollowUpdates(), 0)
  assert.equal(calls, 1)
  advance(1)
  assert.equal(await updates.checkFollowUpdates(), 2)
  const view = updates.followUpdates()
  assert.equal(view.unread, 1)
  assert.equal(view.byId[first.id].badge, '更新至45集')
  assert.equal(invalid.at(-1), first.id)
  assert.equal(store.library().follows.find(x => x.drama.id === first.id).drama.episodeCount, 45)
  const reload = setup(state.storage)
  assert.equal(reload.updates.followUpdates().unread, 1)
  reload.updates.markFollowSeen(first)
  assert.equal(setup(reload.state.storage).updates.followUpdates().unread, 0)
  assert.equal(state.calls.length, 0)
})

test('只提示已上线的新季，按季序跳至最新一季，打开任一关联详情后持久消除提示', async () => {
  const { store, updates, drama, api, row } = setup()
  const first = drama(101)
  store.setFollow(first, 'watching')
  api.seriesBatch = async () => [row(101, 5, { multiSeason: true })]
  let later = []
  api.seasonsFor = async () => [first, ...later, drama(104, 0)].map((drama, index) => ({ index: index + 1, drama }))
  await updates.checkFollowUpdates()
  assert.equal(updates.followUpdates().unread, 0)
  later = [drama(102), drama(103)]
  await updates.checkFollowUpdates(true)
  const update = updates.followUpdates().byId[first.id]
  assert.equal(update.badge, '有新季')
  assert.equal(update.newSeason.id, drama(103).id)
  updates.markFollowSeen(drama(103))
  await updates.checkFollowUpdates(true)
  assert.equal(updates.followUpdates().unread, 0)
  later.push(drama(105))
  await updates.checkFollowUpdates(true)
  assert.equal(updates.followUpdates().unread, 1)
  updates.markFollowSeen(first)
  assert.equal(updates.followUpdates().unread, 0)
})

test('跳过已追、已播放的新季及无当前季的同名作品，新季优先于集数提示', async () => {
  const { store, updates, drama, api, row } = setup()
  for (const id of [201, 202, 301, 401, 501]) store.setFollow(drama(id), 'want')
  store.saveProgress(drama(302), { id: '3021', number: 1 }, 3, 40)
  api.seriesBatch = async ids => ids.map(id => row(id, id === '501' ? 7 : 5, { album: '100' }))
  api.seasonsFor = async ({ drama: current }) => {
    const base = Number(current.sourceId)
    const ids = base === 401 ? [422, 423] : base === 202 ? [202] : [base, base + 1]
    return ids.map((id, index) => ({ index: index + 1, drama: drama(id) }))
  }
  await updates.checkFollowUpdates()
  assert.equal(updates.followUpdates().unread, 1)
  assert.equal(updates.followUpdates().byId[drama(501).id].newSeason.id, drama(502).id)
  store.setFollow(drama(502), 'watching')
  assert.equal(updates.followUpdates().byId[drama(501).id].badge, '更新至7集')
  store.setFollow(drama(501), null)
  assert.equal(updates.followUpdates().unread, 0)
})

test('失效剧集和失败批次也轮换，手动刷新不受 15 分钟限制且能重试', async () => {
  const { store, updates, drama, api, row, advance } = setup()
  const batches = []
  for (let id = 1; id <= 11; id++) store.setFollow(drama(id), 'want')
  api.seriesBatch = async ids => {
    batches.push([...ids])
    if (batches.length === 1) return []
    if (batches.length === 2) throw Error('服务端异常')
    return ids.map(id => row(id, 6))
  }
  await updates.checkFollowUpdates()
  advance(16)
  await assert.rejects(updates.checkFollowUpdates(true), /检查失败/)
  assert.equal(batches[0].length, 10)
  assert.equal(batches[1][0], '1')
  assert.equal(await updates.checkFollowUpdates(true), 10)
  assert.equal(batches[2][0], '2')
  assert.equal(updates.followUpdates().unread, 10)
})

test('已完结剧轮换降低优先级，不会因用户手动标记已看而降低在更剧优先级', async () => {
  const { store, updates, drama, api, row, advance } = setup()
  store.setFollow(drama(1), 'finished')
  store.setFollow(drama(2), 'watching')
  store.setFollow(drama(3), 'watching')
  const batches = []
  api.seriesBatch = async ids => {
    batches.push([...ids])
    return ids.map(id => row(id, 5, { finished: id !== '1' }))
  }
  await updates.checkFollowUpdates()
  advance(16)
  await updates.checkFollowUpdates()
  assert.deepEqual(batches, [
    ['3', '2', '1'],
    ['1', '3', '2']
  ])
})

test('启动立即检查、重复检查共用请求，停止时取消定时和在途请求', async () => {
  const { store, updates, drama, api, row, context } = setup()
  store.setFollow(drama(1), 'want')
  let timer,
    calls = 0,
    signal,
    finish
  context.setInterval = (callback, ms) => {
    timer = { callback, ms }
    return 42
  }
  context.clearInterval = id => {
    assert.equal(id, 42)
    timer = undefined
  }
  api.seriesBatch = (ids, s) =>
    new Promise(resolve => {
      signal = s
      calls++
      finish = resolve
    })
  const stop = updates.startFollowUpdates()
  const pending = updates.checkFollowUpdates(true)
  assert.equal(calls, 1)
  assert.equal(timer.ms, 900000)
  stop()
  assert.ok(signal.aborted)
  assert.equal(timer, undefined)
  finish([row(1, 7)])
  await pending
  assert.equal(updates.followUpdates().unread, 0)
})

test('删除追剧或切换账号后忽略旧请求结果，季查询失败仍能报告新集', async () => {
  const { store, updates, drama, api, row, load } = setup()
  const user = load('account')
  let id = '1'
  user.currentAccount = () => ({ id })
  for (const n of [1, 2]) store.setFollow(drama(n), 'watching')
  api.seriesBatch = async () => [row(1, 8, { multiSeason: true }), row(2, 9, { multiSeason: true })]
  api.seasonsFor = async () => {
    id = '2'
    throw Error('超时')
  }
  await updates.checkFollowUpdates()
  assert.equal(updates.followUpdates().unread, 0)
  api.seasonsFor = async () => {
    store.setFollow(drama(2), null)
    throw Error('超时')
  }
  await updates.checkFollowUpdates(true)
  assert.equal(updates.followUpdates().unread, 1)
  assert.equal(updates.followUpdates().byId[drama(1).id].badge, '更新至8集')
  store.setFollow(drama(2), 'want')
  assert.equal(updates.followUpdates().unread, 1)
})

test('检查期间已经打开当前剧或相应新季，不会在详情返回后再次出现未读标记', async () => {
  const { store, updates, drama, api, row } = setup()
  store.setFollow(drama(1), 'watching')
  store.setFollow(drama(3), 'watching')
  let finish
  api.seriesBatch = () =>
    new Promise(resolve => {
      finish = resolve
    })
  api.seasonsFor = async ({ drama: current }) => [
    { index: 1, drama: current },
    { index: 2, drama: drama(Number(current.sourceId) + 1) }
  ]
  const check = updates.checkFollowUpdates()
  updates.markFollowSeen(drama(1, 7))
  updates.markFollowSeen(drama(4))
  finish([row(1, 7, { multiSeason: true }), row(3, 5, { multiSeason: true })])
  await check
  assert.equal(updates.followUpdates().unread, 0)
})

test('检查已知多季剧每次最多两个并行查询，首次未知集数不把旧季计为更新', async () => {
  const { store, updates, drama, api, row } = setup()
  for (let i = 1; i <= 5; i++) store.setFollow(drama(i, 0), 'want')
  let running = 0,
    max = 0
  api.seriesBatch = async ids => ids.map(id => row(id, 5, { multiSeason: true }))
  api.seasonsFor = async ({ drama: current }) => {
    max = Math.max(max, ++running)
    await new Promise(resolve => setImmediate(resolve))
    running--
    return [
      { index: 1, drama: current },
      { index: 2, drama: drama(100 + Number(current.sourceId)) }
    ]
  }
  assert.equal(await updates.checkFollowUpdates(), 5)
  assert.equal(max, 2)
  assert.equal(updates.followUpdates().unread, 0)
})

test(
  '实网验证追剧更新优先提示最后一个已上线季，打开新季后消除提示',
  { skip: process.env.GUO_LIVE !== '1' },
  async () => {
    const { state, load } = runtime()
    state.fetch = liveFetch
    const api = load('extras_api')
    const updates = load('follow_updates')
    const [initial] = await api.seriesBatch(['7682778663716146200'])
    const seasons = (await api.seasonsFor({ ...initial, episodes: [] })).filter(item => item.drama.episodeCount > 0)
    assert.ok(seasons.length >= 2)
    const source = seasons[0].drama
    load('store').setFollow(source, 'watching')
    assert.equal(await updates.checkFollowUpdates(true), 1)
    const { byId, unread } = updates.followUpdates()
    assert.equal(unread, 1)
    const next = byId[source.id].newSeason
    assert.equal(next.id, seasons.at(-1).drama.id)
    updates.markFollowSeen(next)
    assert.equal(updates.followUpdates().unread, 0)
    console.log('追剧更新', source.title, '→', next.title, '已读后未读数', updates.followUpdates().unread)
  }
)
