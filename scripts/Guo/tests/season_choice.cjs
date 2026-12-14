const { test } = require('node:test')
const assert = require('node:assert/strict')
const { runtime } = require('./runtime.cjs')

const { load } = runtime()
const { cycleSeason, nextSeason, parseSeasons } = load('extras')
const season = (index, count = 8) => ({ series_id: String(100 + index), season_index: index, episode_cnt: count })
const list = (...rows) => parseSeasons({ data: [{ show_type: 547, video_data: rows }] }, '101')

test('手动选季按季序跳过待上线季，末季回到第一部可播剧', () => {
  const seasons = list(season(4), season(2), season(1, 0), season(3, 0))
  assert.equal(cycleSeason(seasons, '102').sourceId, '104')
  assert.equal(cycleSeason(seasons, '104').sourceId, '102')
  assert.equal(cycleSeason(seasons, '101').sourceId, '102')
})

test('没有其他已上线季或当前剧不在此系列时，手动选季不跳转', () => {
  assert.equal(cycleSeason([], '101'), undefined)
  assert.equal(cycleSeason(list(season(1)), '101'), undefined)
  assert.equal(cycleSeason(list(season(1), season(2, 0)), '101'), undefined)
  assert.equal(cycleSeason(list(season(1), season(2)), '999'), undefined)
})

test('自动跨季只取同系列列表中的紧邻下一项，遇到待上线季和末季停止', () => {
  const seasons = list(season(1), season(3), season(4, 0), season(5))
  assert.equal(nextSeason(seasons, '101').sourceId, '103')
  assert.equal(nextSeason(seasons, '103'), undefined)
  assert.equal(nextSeason(seasons, '105'), undefined)
  assert.equal(nextSeason(seasons, '999'), undefined)
})
