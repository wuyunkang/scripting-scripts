const { test } = require('node:test')
const assert = require('node:assert/strict')
const { runtime } = require('./runtime.cjs')
const drama = n => ({
  id: 'hongguo:' + n,
  source: 'hongguo',
  sourceId: String(n),
  title: '剧' + n,
  episodeCount: 10,
  tags: []
})
test('刷剧按原序从点击处开始，未上线不加入，前后切换和翻页不重复', async () => {
  const { load } = runtime()
  const { BingeQueue } = load('queue')
  const q = new BingeQueue([drama(1), drama(2), { ...drama(3), episodeCount: 0 }], 1)
  assert.equal(q.current.title, '剧2')
  let pages = 0
  const more = async () => {
    pages++
    return { items: [drama(2), drama(4)], next: null }
  }
  assert.equal((await q.step(-1, more)).title, '剧1')
  assert.equal((await q.step(-1, more)).title, '剧1')
  assert.equal(pages, 0)
  await q.step(1, more)
  assert.equal((await q.step(1, more)).title, '剧4')
  assert.equal(pages, 1)
  assert.equal(q.count, 3)
  await assert.rejects(() => q.step(1, more), /最后/)
})
test('翻页失败可重试，双击下一部只请求一次，详情到达前不换剧', async () => {
  const { load } = runtime()
  const q = new (load('queue').BingeQueue)([drama(1)])
  await assert.rejects(
    () =>
      q.step(1, async () => {
        throw Error('断网')
      }),
    /断网/
  )
  assert.equal(q.current.title, '剧1')
  let calls = 0
  const more = async () => {
    calls++
    return { items: [drama(1), drama(2)], next: null }
  }
  await Promise.all([q.step(1, more), q.step(1, more)])
  assert.equal(calls, 1)
  assert.equal(q.current.title, '剧2')
})
test('识别分享文本、官网详情及指定集，拒绝仿冒域名和非数字参数', () => {
  const { load } = runtime()
  const { parseLink } = load('queue')
  const id = '7665432101234567890'
  assert.equal(parseLink('推荐！https://hongguoduanju.com/detail?series_id=' + id + '&x=6').drama.sourceId, id)
  assert.equal(parseLink('https://www.hongguoduanju.com/player/' + id + '/1234?x=1').episode, '1234')
  for (const text of [
    'https://nothongguoduanju.com/detail?series_id=1',
    'https://hongguoduanju.com.evil.com/player/1/2',
    'https://hongguoduanju.com/player/a/3',
    '你好'
  ])
    assert.equal(parseLink(text), null)
})
