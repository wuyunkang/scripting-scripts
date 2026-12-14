const { test } = require('node:test')
const assert = require('node:assert/strict')
const { runtime, clone } = require('./runtime.cjs')

const { load } = runtime()
const groups = rows => load('season_groups').groupSeasons(rows)
const labels = group => clone(load('season_groups').seasonLabels(group.members))
const row = (id, title, extra = {}) => ({
  drama: { id: 'hongguo:' + id, source: 'hongguo', sourceId: String(id), title, ...extra },
  updatedAt: id,
  itemId: String(id)
})

test('组序和主条目沿用入参，组内按中文季号排序，不更改进度、预约号或原数组', () => {
  const numbers = ['一', '两', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '二十三', '一百零二']
  const rows = numbers.map((n, i) => row(i, '月明第' + n + '季')).reverse()
  const other = row(80, '落霞')
  rows.splice(1, 0, other)
  rows[0].position = 32
  const before = clone(rows)
  const result = groups(rows)
  assert.equal(result.length, 2)
  assert.equal(result[0].title, '月明')
  assert.equal(result[0].key, 'title:月明')
  assert.equal(result[0].primary, rows[0])
  assert.equal(result[0].members.at(-1), rows[0])
  assert.equal(result[0].members[0], rows.at(-1))
  assert.equal(result[1].primary, other)
  assert.equal(result[1].key, other.drama.id)
  assert.deepEqual(
    labels(result[0]),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 23, 102].map(n => '第' + n + '季')
  )
  assert.deepEqual(rows, before)
})

test('无标记原名、中文括号、英文 Season 和 S 形式可混用，英文单词本身不算季号', () => {
  const title = ['星河 S05', '星河(Season 3)', '星河【s4】', '《星河》', '星河（第2季）', '星河S6', '星河 Season 7']
  const result = groups([...title.map((t, i) => row(i, t)), row(15, 'Mars2'), row(16, 'Mar Season 1')])
  assert.equal(result.length, 3)
  assert.equal(result[0].title, '星河')
  assert.deepEqual(labels(result[0]), ['第1季', '第2季', '第3季', '第4季', '第5季', '第6季', '第7季'])
  assert.equal(result[1].title, 'Mars2')
})

test('分部、分期与分辑沿用原本的单位，支持书名号和全角数字', () => {
  for (const unit of ['部', '期', '辑']) {
    const result = groups([row(1, '《长路第２' + unit + '》'), row(2, '长路')])
    assert.equal(result.length, 1)
    assert.deepEqual(labels(result[0]), ['第1' + unit, '第2' + unit])
  }
})

test('没有原名的编号、重复剧名、年份和不连续单个尾号分别保留', () => {
  const titles = ['剧1', '剧2', '剧3', '剧4', '主题', '主题6', '主题2026', '主题', '主题0', '123', '124']
  const result = groups(titles.map((title, i) => row(i, title)))
  assert.equal(result.length, titles.length)
  assert.ok(result.every(group => group.members.length === 1))
  assert.equal(groups([]).length, 0)
})

test('原名加连续序号才按裸数字归并，年份不参与，标点和空格差异不影响归组', () => {
  const titles = ['《天道：苍途6》', '天道 : 苍途5', '天道：苍途2026', '天道-苍途2', '天道： 苍途', '天道 苍途9']
  const result = groups(titles.map((title, i) => row(i, title)))
  assert.equal(result.length, 3)
  assert.equal(result[0].title, '天道：苍途')
  assert.deepEqual(labels(result[0]), ['第1季', '第2季', '第5季', '第6季'])
  assert.equal(result[1].title, '天道：苍途2026')
  assert.equal(result[2].title, '天道 苍途9')
})

test('明确季名、预约标签、季号或同专辑均能确认非连续季数', () => {
  for (const [a, b] of [
    [row(6, '长路6'), row(1, '长路第一季')],
    [row(6, '长路6', { seasonLabel: '第六季' }), row(1, '长路')],
    [row(6, '长路6', { season: 6 }), row(1, '长路')],
    [row(6, '长路6', { albumID: '99' }), row(1, '长路', { albumID: '99' })]
  ]) {
    const result = groups([a, b])
    assert.equal(result.length, 1)
    assert.equal(result[0].primary, a)
    assert.deepEqual(labels(result[0]), ['第1季', '第6季'])
  }
})

test('同专辑异名仍能归组，相同标题的不同专辑不能被中间缺少专辑号的记录串联', () => {
  const result = groups([
    row(1, '特别前传', { albumID: 'abc' }),
    row(2, '正片第二季', { albumID: 'abc' }),
    row(3, '正片第三季'),
    row(4, '正片第一季', { albumID: 'xyz' }),
    row(5, '正片第二季', { albumID: 'xyz' })
  ])
  assert.equal(result.length, 3)
  assert.deepEqual(clone(result.map(group => group.key)), ['album:abc', 'hongguo:3', 'album:xyz'])
  assert.deepEqual(clone(result.map(group => group.members.length)), [2, 1, 2])
  assert.equal(groups([row(11, '前传', { albumID: '0' }), row(12, '后传', { albumID: '0' })]).length, 2)
})

test('同名明确季标可补入唯一匹配专辑，一千五百部编号剧不串组', () => {
  const result = groups([row(2, '长路第二季'), row(1, '长路', { albumID: 'A' }), row(3, '前传', { albumID: 'A' })])
  assert.equal(result.length, 1)
  assert.equal(result[0].key, 'album:A')
  assert.equal(result[0].members.length, 3)
  const bulk = Array.from({ length: 1500 }, (_, i) => row(i, '编号-' + String(i).padStart(4, '0')))
  assert.equal(groups(bulk).length, 1500)
})
