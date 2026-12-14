const { test } = require('node:test')
const assert = require('node:assert/strict')
const { runtime } = require('./runtime.cjs')

const dramaId = '7088888888888888888'
const episodeId = '7088888888888888889'
const stamp = 1800000000000
const row = {
  book_id_str: dramaId,
  vid: episodeId,
  vid_index: 8,
  read_timestamp_ms: stamp,
  current_play_position: 25000
}
const reply = data => ({ ok: true, text: async () => JSON.stringify({ code: 0, data }) })

async function connected() {
  const { load, state } = runtime()
  const account = load('account')
  state.fetch = async () => reply({ biz_user_id: '111' })
  await account.authorize('sessionid=mock')
  return { state, account, store: load('store'), cloud: load('cloud'), sync: load('sync') }
}

test('云历史无总数或 next_offset 为零时按实际页长拉取，超过五页且重复页能停止', async () => {
  const offsets = []
  const history = await runtime()
    .load('cloud')
    .history(async (_, params) => {
      const offset = Number(params.offset)
      offsets.push(offset)
      assert.equal(params.is_first_load, String(offset === 0))
      return { data_list: [{ ...row, book_id_str: String(100 + Math.min(offset, 6)) }], next_offset: 0 }
    }, 2)
  assert.deepEqual(offsets, [0, 1, 2, 3, 4, 5, 6, 7])
  assert.equal(history.length, 7)
})

test('云历史按非零字段补齐起播集、长 ID 和时间，未定位的记录不伪造第 1 集', async () => {
  const { history } = runtime().load('cloud')
  const records = await history(
    async () => ({
      data_list: [
        {
          ...row,
          vid: '0',
          item_id_str: episodeId,
          vid_index: 0,
          chapter_index: 8,
          read_timestamp_ms: 0,
          modify_time: stamp / 1000
        },
        { book_id_str: '789', vid_index: 0, book_type: 2 },
        { book_id_str: '999', book_type: 4 }
      ],
      has_more: false
    }),
    2
  )
  assert.equal(records[0].episodeId, episodeId)
  assert.equal(records[0].episodeNumber, 8)
  assert.equal(records[0].updatedAt, stamp)
  assert.equal(records.length, 2)
  assert.equal(records[1].episodeNumber, 1)
  assert.equal(records[1].drama.episodeCount, 1)
})

test('跨分类重复历史保留较远的有效断点并补全同集信息，只统计一部', async () => {
  const { state, account, store } = await connected()
  state.fetch = async url => {
    const kind = new URL(url).searchParams.get('book_type')
    const rows = {
      2: [{ ...row, book_name: '清晨', episode_cnt: 36, duration: 92000 }],
      3: [{ ...row, vid: '0', current_play_position: 49000 }],
      4: []
    }
    return reply({ video_shelf_info: [], subscribe_items: [], data_list: rows[kind] || [], has_more: false })
  }
  const message = await account.sync()
  assert.match(message, /历史 1 部/)
  const record = store.library().history[0]
  assert.equal(record.drama.title, '清晨')
  assert.equal(record.position, 49)
  assert.equal(record.episodeId, episodeId)
  assert.equal(record.duration, 92)
})

test('同一剧集另一端稍晚提交的低进度不回退本机，间隔两分钟后接受有意重看', async () => {
  const { state, account, store, cloud } = await connected()
  const [record] = await cloud.history(async () => ({ data_list: [row], has_more: false }), 2)
  store.mergeCloud({ follows: [], reservations: [], history: [record] })
  let diff = 10000
  state.fetch = async () =>
    reply({
      video_shelf_info: [],
      subscribe_items: [],
      data_list: [{ ...row, current_play_position: 3000, read_timestamp_ms: stamp + diff }],
      has_more: false
    })
  await account.sync()
  assert.equal(store.library().history[0].position, 25)
  diff = 120000
  await account.sync()
  assert.equal(store.library().history[0].position, 3)
})

test('手动同步专辑和单视频沿用正确 book_type，进度接口声明写入模式', async () => {
  const { history, upload } = runtime().load('cloud')
  const [record] = await history(async () => ({ data_list: [{ ...row, book_type: 3 }], has_more: false }), 3)
  const writes = []
  await upload(async (_, params, body) => {
    writes.push(body)
    return {}
  }, record)
  assert.equal(writes[0].update_datas[0].book_type, 3)
  assert.equal(writes[1].books[0].book_type, 3)
  assert.equal(writes[1].write_mode, 1)
})

test('首次登录资料地址不可用才回退旧地址，业务拒绝不重试', async () => {
  const { state, load } = runtime()
  const account = load('account')
  state.fetch = async url => (url.includes('/info/v1/') ? { ok: false, status: 404 } : reply({ biz_user_id: '109' }))
  await account.authorize('sessionid=mock')
  assert.equal(account.currentAccount().id, '109')
  assert.equal(state.calls.length, 2)
  state.fetch = async () => ({ ok: true, text: async () => '{"code":100}' })
  await assert.rejects(account.authorize('sessionid=mock'))
  assert.equal(state.calls.length, 3)
})

test('云端要求等待时尊重时间，冷却期间不会重复写历史', async () => {
  const { state, account, cloud } = await connected()
  const [record] = await cloud.history(async () => ({ data_list: [row], has_more: false }), 2)
  const now = Date.now()
  state.fetch = async () => ({ ok: true, text: async () => '{"code":100,"data":{"min_ban_time":200}}' })
  await assert.rejects(cloud.upload(account.authenticated(), record))
  assert.ok(account.cooldown >= now + 200000)
  await assert.rejects(cloud.upload(account.authenticated(), record))
  assert.equal(state.calls.length, 2)
})

test('等待合并上传时本机断点已被更新或删除，不再回传队列中的旧断点', async t => {
  const { state, store, sync, cloud } = await connected()
  const [record] = await cloud.history(async () => ({ data_list: [row], has_more: false }), 2)
  state.storage.set('guo.cloud.enabled', true)
  sync.startSync()
  t.after(sync.stopSync)
  const save = () => store.saveProgress(record.drama, { id: episodeId, number: 8 }, 12, 55)
  save()
  store.removeHistory(record.drama.id)
  await sync.flush()
  save()
  store.mergeCloud({ history: [{ ...record, updatedAt: Date.now() + 2000 }], follows: [], reservations: [] })
  await sync.flush()
  assert.equal(state.calls.length, 1)
})

test('云历史没有时间戳却明确更靠前时使用本次拉取时间，剧集与同集时长不丢失', async () => {
  const { cloud } = await connected()
  const [record] = await cloud.history(
    async () => ({ data_list: [{ ...row, duration: 72000, read_timestamp_ms: Date.now() - 90000 }], has_more: false }),
    2
  )
  const before = Date.now()
  const [next] = cloud.mergedHistory([{ ...record, updatedAt: 0, episodeId: '', duration: 0, position: 27 }], [record])
  assert.ok(next.updatedAt >= before && next.updatedAt <= Date.now())
  assert.equal(next.position, 27)
  assert.equal(next.episodeId, episodeId)
  assert.equal(next.duration, 72)
})
