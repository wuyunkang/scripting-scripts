const { test } = require('node:test')
const assert = require('node:assert/strict')
const { runtime, clone } = require('./runtime.cjs')

function fixture() {
  const { state, load } = runtime()
  const drama = (id, title) => load('parse').parseDrama({ series_id: id, series_title: title, episode_cnt: 23 })
  const current = drama('1', '《清风》第三季（真人版）')
  const queries = []
  const batches = []
  async function run(rows, novel) {
    load('hongguo').hongguo.search = async query => {
      queries.push(query)
      return { items: rows.map(([id, title]) => drama(id, title)) }
    }
    state.fetch = async (url, options) => {
      let data = []
      if (url.includes('multi_video_detail')) {
        const ids = JSON.parse(options.body).series_id.split(',')
        batches.push(ids)
        data = Object.fromEntries(
          rows
            .filter(([id]) => ids.includes(id))
            .map(([id, title, book, verified]) => [
              id,
              {
                video_data: {
                  series_id: id,
                  series_title: verified || title,
                  related_novel_book_id: book,
                  episode_cnt: 23
                }
              }
            ])
        )
      }
      return { ok: true, text: async () => JSON.stringify({ data }) }
    }
    return load('extras_api').relatedFor({ drama: current, episodes: [], extras: { novel } }, [])
  }
  return { queries, batches, run }
}

test('无原著及其他季时按核心剧名补查同名改编，唯一书号可打开，普通推荐不重复', async () => {
  const { queries, batches, run } = fixture()
  const result = await run([
    ['2', '清风（漫剧版）', '8123456789123456789'],
    ['3', '清风向晚', '888']
  ])
  assert.deepEqual(queries, ['清风'])
  assert.deepEqual(batches, [['2']])
  assert.equal(result.novel.id, '8123456789123456789')
  assert.equal(result.inferredNovel, true)
  assert.deepEqual(clone(result.adaptations.map(r => r.drama.sourceId)), ['2'])
  assert.deepEqual(clone(result.items.map(r => r.sourceId)), ['3'])
})

test('无书号时只补查一批有限同名候选，标题二次确认失败不推断原著', async () => {
  const { batches, run } = fixture()
  const result = await run(Array.from({ length: 40 }, (_, i) => [String(i + 2), '清风 番外篇', '999', '邻家姐姐']))
  assert.equal(batches.length, 1)
  assert.equal(batches[0].length, 8)
  assert.equal(result.novel, undefined)
  assert.equal(result.adaptations.length, 0)
})

test('多个同名版本书号相互冲突时只列同名作品，明确书号时仅保留相同原著', async () => {
  const { run } = fixture()
  const rows = [
    ['2', '清风（漫剧版）', '333'],
    ['3', '清风真人版', '444']
  ]
  const unknown = await run(rows)
  assert.equal(unknown.novel, undefined)
  assert.equal(unknown.adaptations.length, 2)
  const known = await run(rows, { id: '444', title: '清风' })
  assert.equal(known.novel.id, '444')
  assert.equal(known.inferredNovel, false)
  assert.deepEqual(clone(known.adaptations.map(r => r.drama.sourceId)), ['3'])
  assert.deepEqual(clone(known.items.map(r => r.sourceId)), ['2'])
})

function reply(id, parent, created) {
  return {
    reply_id: id,
    reply_to_reply_id: parent,
    reply_to_user_info: { base_info: { user_name: '乙' } },
    Common: { user_info: { base_info: { user_name: '甲' } }, content: { text: '你好' }, create_timestamp: created }
  }
}

test('评论和回复解析秒及毫秒的发布时间，仅楼中楼显示回复对象', () => {
  const { parseComments } = runtime().load('extras')
  const list = parseComments(
    { data: { reply_list: [reply('2', '3', 1750000000), reply('3', '0', 0), reply('4', '', -4)] } },
    { series: '1', parent: '10' }
  )
  assert.equal(list.items[0].replyTo, '乙')
  assert.equal(list.items[0].createdAt, 1750000000000)
  for (const row of list.items.slice(1)) {
    assert.equal(row.replyTo, undefined)
    assert.equal(row.createdAt, undefined)
  }
  const review = parseComments(
    {
      data: {
        data_list: [
          {
            comment: {
              comment_id: '1',
              common: { group_id: '1', content: { text: '短评' }, create_timestamp: 1750000000123 }
            }
          }
        ]
      }
    },
    { series: '1' }
  )
  assert.equal(review.items[0].createdAt, 1750000000123)
})

test('回复行实际显示双方姓名及发布时间，缺少时间时不显示无效日期', () => {
  const { load, host } = runtime()
  const thread = load('views/ExtraComments').Discussion({ series: '1' }).children.at(-1)
  const createdAt = Date.now() - 180000
  host.useState = value => [
    Array.isArray(value)
      ? [
          { id: '8', author: '甲', replyTo: '乙', text: '你好', createdAt },
          { id: '9', author: '丙', text: '收到' }
        ]
      : value,
    () => {}
  ]
  const view = thread.type({ target: { series: '1', parent: '2' } })
  const text = JSON.stringify(view)
  assert.ok(text.includes('甲') && text.includes('乙') && text.includes('3分钟前'))
  assert.doesNotMatch(text, /Invalid Date|NaN|1970/)
})
