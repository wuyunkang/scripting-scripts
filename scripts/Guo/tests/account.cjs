const { test } = require('node:test')
const assert = require('node:assert/strict')
const { runtime } = require('./runtime.cjs')
const id = '7890123456789123456'
const row = {
  book_id_str: id,
  book_name: '清晨',
  vid: '7890123456789123457',
  vid_index: 2,
  episode_cnt: 8,
  current_play_position: 56500,
  duration: 80500,
  read_timestamp_ms: 1775555555999
}
test('登录只接受官网会话，校验失败不保存', async () => {
  const { load, state } = runtime()
  const a = load('account')
  assert.throws(() => a.loginHeader([{ name: 'sessionid', value: 'a', domain: 'example.org' }]))
  assert.throws(() => a.loginHeader([{ name: 'sessionid', value: 'a\r\n', domain: 'hongguoduanju.com' }]))
  assert.equal(
    a.loginHeader([
      { name: 'sessionid', value: 'mock', domain: '.hongguoduanju.com' },
      { name: 'other', value: 'x', domain: 'hongguoduanju.com' }
    ]),
    'sessionid=mock'
  )
  state.fetch = async () => ({ ok: true, text: async () => '{"code":0,"data":{"is_login":false}}' })
  await assert.rejects(() => a.authorize('sessionid=mock'))
  assert.equal(a.currentAccount(), null)
})
async function setup() {
  const { load, state } = runtime()
  state.fetch = async () => ({
    ok: true,
    text: async () => '{"code":0,"data":{"is_login":true,"biz_user_id":"100","user_name":"小林"}}'
  })
  const client = load('account')
  await client.authorize('sessionid=mock')
  return { load, state, client }
}
test('使用钥匙串保存，账号只发往红果账号域名，不随匿名取流外发', async () => {
  const { load, state, client } = await setup()
  assert.equal(client.currentAccount().name, '小林')
  assert.ok(!JSON.stringify([...state.storage]).includes('sessionid'))
  assert.equal(state.calls[0].options.headers.Cookie, 'sessionid=mock')
  assert.equal(await state.calls[0].options.handleRedirect({ url: 'https://unknown.test/' }), null)
  await load('hongguo').appRequest('/novel/player/video_model/v1/', { video_id: id })
  assert.equal(state.calls.at(-1).options.headers.Cookie, undefined)
  client.logout()
  assert.equal(client.currentAccount(), null)
  await assert.rejects(() => client.sendDanmaku(id, id, 3, '你好'), /登录/)
})
test('弹幕只发送一次且必须收到评论 ID，空白和超长不发出', async () => {
  const { state, client } = await setup()
  const send = text => client.sendDanmaku(id, id, 3.25, text)
  await assert.rejects(() => send('  '))
  await assert.rejects(() => send('🍊'.repeat(101)))
  assert.equal(state.calls.length, 1)
  state.fetch = async () => {
    throw Error('offline')
  }
  await assert.rejects(() => send('嗯'))
  assert.equal(state.calls.length, 2)
  state.fetch = async () => ({ ok: true, text: async () => '{"code":0,"data":{}}' })
  await assert.rejects(() => send('嗯'), /确认/)
  state.fetch = async () => ({ ok: true, text: async () => '{"code":0,"data":{"comment_info":{"comment_id":"123"}}}' })
  await send('弹幕')
  const req = state.calls.at(-1)
  assert.equal(JSON.parse(req.options.body).business_param.offset_time, 3250)
  assert.match(req.url, /^https:\/\/api5-normal-sinfonlinea\.fqnovel\.com\/novel\/commentapi\/comment\/add\/v1\//)
})
test('云端追剧、进度与预约按游标分页，分别合并，本机新断点不被覆盖', async () => {
  const { load, state, client } = await setup()
  let reads = 0
  state.fetch = async url => {
    const u = new URL(url),
      p = u.searchParams
    let data
    if (url.includes('read_history')) data = { data_list: [row], has_more: false }
    if (url.includes('bookshelf')) data = { video_shelf_info: [{ video_data: { series_id: id, title: '清晨' } }] }
    if (url.includes('subscribe')) {
      reads++
      const offset = Number(p.get('offset')),
        online = p.get('is_online') === 'true'
      if (offset > 0) assert.equal(p.get('session_id'), 'page')
      data = {
        subscribe_items: [
          { item_id: '123', subscribe_data: { series_id: String(100 + offset + (online ? 50 : 0)), title: '预约' } }
        ],
        next_offset: offset + 1,
        session_id: 'page',
        has_more: offset === 0
      }
    }
    return { ok: true, text: async () => JSON.stringify({ code: 0, data }) }
  }
  const store = load('store')
  await client.sync()
  assert.equal(reads, 4)
  assert.equal(store.library().reservations.length, 4)
  assert.equal(store.library().follows[0].drama.sourceId, id)
  const h = store.library().history[0]
  assert.equal(h.position, 56.5)
  assert.equal(h.episodeNumber, 2)
  assert.equal(h.episodeId, row.vid)
  store.saveProgress(h.drama, { id: row.vid, number: 2 }, 67, 80)
  await client.sync()
  assert.equal(store.library().history.length, 1)
  assert.equal(store.library().history[0].position, 67)
  assert.equal(store.library().reservations.length, 4)
})
test('账号切换后不合并旧响应', async () => {
  const { state, client, load } = await setup()
  state.fetch = async () => ({
    ok: true,
    text: async () =>
      JSON.stringify({
        code: 0,
        data: { data_list: [row], has_more: false, video_shelf_info: [], subscribe_items: [] }
      })
  })
  const pending = client.sync()
  client.logout()
  await assert.rejects(() => pending)
  assert.equal(load('store').library().history.length, 0)
})
test('双向同步只提交新变化，对收藏回读，进度合并且保留十进制长 ID', async () => {
  const { load, state } = await setup()
  const store = load('store'),
    sync = load('sync')
  const d = load('parse').parseDrama({ series_id_str: id, series_title: '测试', episode_cnt: 5 })
  state.fetch = async () => ({
    ok: true,
    text: async () => JSON.stringify({ code: 0, data: { video_shelf_info: [{ series_id: id }] } })
  })
  store.saveProgress(d, { id: row.vid, number: 1 }, 4, 60)
  assert.equal(state.calls.length, 1)
  state.storage.set('guo.cloud.enabled', true)
  sync.startSync()
  store.setFollow(d, 'want')
  store.setFollow(d, 'watching')
  store.saveProgress(d, { id: row.vid, number: 2 }, 23, 60)
  store.saveProgress(d, { id: row.vid, number: 2 }, 26, 60)
  await sync.flush()
  sync.stopSync()
  assert.equal(state.calls.filter(x => x.url.includes('bookshelf/video/update')).length, 1)
  assert.equal(state.calls.filter(x => x.url.includes('bookshelf/video/info')).length, 1)
  const updates = state.calls.filter(x => x.url.includes('read_history/update'))
  assert.equal(updates.length, 1)
  assert.ok(updates[0].options.body.includes('"book_id":' + id + ','))
  assert.equal(JSON.parse(updates[0].options.body).update_datas[0].current_play_position, 26000)
  assert.equal(state.calls.filter(x => x.url.includes('read_progress/upload')).length, 1)
})
