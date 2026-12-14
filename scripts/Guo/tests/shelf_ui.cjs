const { test } = require('node:test')
const assert = require('node:assert/strict')
const { runtime } = require('./runtime.cjs')
function collect(node, pred) {
  if (Array.isArray(node)) return node.flatMap(n => collect(n, pred))
  if (!node?.props) return []
  return [
    ...(pred(node) ? [node] : []),
    ...collect(node.children, pred),
    ...collect(node.props.toolbar?.topBarTrailing, pred)
  ]
}
test('目录、批量详情和云端预约保留专辑编号、季号和完结状态', async () => {
  const { load } = runtime()
  const data = {
    series_id: '200',
    related_album_id: '7390000000123456789',
    series_title: '测试',
    series_status: 1,
    season_index: 3,
    season_label: '第三季'
  }
  const parse = load('parse').parseDrama
  assert.equal(parse({ video_data: data }).albumID, data.related_album_id)
  assert.equal(parse(data).season, 3)
  assert.equal(parse({ ...data, related_album_id: '0' }).albumID, undefined)
  assert.equal(load('extras').parseExtras({ data: { video_data: data } }, '200').finished, true)
  const rows = await load('cloud').reservations(
    async () => ({ subscribe_items: [{ item_id: '321', subscribe_data: data }], has_more: false }),
    false
  )
  assert.equal(rows[0].drama.albumID, data.related_album_id)
  assert.equal(rows[0].drama.seasonLabel, '第三季')
})
test('追剧页能手动查更新、直接打开未读新季，列表合并多季且可切换为海报', async () => {
  const { load, host, state } = runtime()
  const store = load('store')
  const parse = load('parse').parseDrama
  const dramas = [1, 2, 3].map(i =>
    parse({
      series_id: String(i),
      series_title: '重逢',
      episode_cnt: 10,
      related_album_id: '123',
      season_index: i
    })
  )
  store.setFollow(dramas[0], 'want')
  store.setFollow(dramas[1], 'watching')
  let manual = 0
  const updates = load('follow_updates')
  updates.useFollowUpdates = () => ({ unread: 1, byId: { [dramas[1].id]: { badge: '有新季', newSeason: dramas[2] } } })
  updates.checkFollowUpdates = async flag => {
    if (flag) manual++
    return 1
  }
  host.DisclosureGroup = 'DisclosureGroup'
  host.LazyVGrid = 'LazyVGrid'
  const { LibraryView } = load('views/Library')
  const list = LibraryView()
  const action = title => collect(list, n => n.props.title === title)[0]?.props.action
  assert.equal(collect(list, n => n.type === 'DisclosureGroup').length, 1)
  assert.deepEqual(
    collect(list, n => n.type?.name === 'DramaRow').map(n => n.props.title),
    ['第1季', '第2季']
  )
  assert.ok(collect(list, n => n.props.destination?.props.initial?.id === dramas[2].id).length)
  await action('检查更新')()
  assert.equal(manual, 1)
  await action('海报视图')()
  assert.equal(state.storage.get('guo.shelf.grid'), true)
  const grid = LibraryView()
  assert.equal(collect(grid, n => n.type === 'LazyVGrid').length, 1)
  assert.ok(collect(grid, n => n.props.title === '列表视图').length)
  store.setFollow(dramas[0], null)
  assert.ok(collect(LibraryView(), n => n.props.destination?.props.initial?.id === dramas[2].id).length)
})
