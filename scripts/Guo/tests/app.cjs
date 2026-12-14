const { test } = require('node:test')
const assert = require('node:assert/strict')
const { runtime } = require('./runtime.cjs')

test('首页保留独立 Guo 身份，五个入口，启动不会后台自动刷剧', async () => {
  const { state, load, host, context } = runtime()
  host.Script = { queryParameters: {}, exit() {} }
  host.Notification = { current: null }
  let screen
  host.Navigation = {
    present: async ({ element }) => {
      screen = element
    }
  }
  load('index')
  await new Promise(resolve => setImmediate(resolve))
  const tabs = screen.type()
  assert.deepEqual(
    tabs.children.map(node => node.props.tabItem.props.title),
    ['发现', '搜索', '刷剧', '追剧', '设置']
  )
  assert.equal(state.players.length, 0)
  assert.equal(state.calls.length, 0)
  assert.equal(require('../script.json').name, 'Guo')
  assert.equal(require('../script.json').version, '2.1.0')
})
test('剧集文件只展示红果脚本保存的本地视频，不跟随链接', async () => {
  const { load, context } = runtime()
  context.FileManager.documentsDirectory = '/home'
  context.FileManager.readDirectory = async d =>
    d.endsWith('/红果')
      ? ['清早-123', '别的', '链接-123', '../其他-1']
      : ['第001集.mp4', '第010集.mp4', '第002集.mp4', '链接', '../第003集.mp4']
  context.FileManager.isLink = async p => p.includes('链接')
  context.FileManager.isDirectory = async () => true
  context.FileManager.isFile = async () => true
  const files = await load('views/Downloads').downloads()
  assert.equal(files.length, 3)
  assert.equal(files[1].name, '第002集.mp4')
  assert.equal(files[0].title, '清早')
  assert.equal(files[0].path, '/home/红果/清早-123/第001集.mp4')
})
test('只对新上线的预约发一次通知，跳过缺少剧集 ID 的预告', async () => {
  const { load, host } = runtime()
  const store = load('store')
  const pending = load('parse').parseDrama({ series_id: '86', series_title: '新剧' })
  store.reserve(pending, true)
  store.reserve({ ...pending, id: 'reservation:100', sourceId: '' }, true)
  const seen = []
  host.Notification = {
    schedule: async v => {
      seen.push(v)
      return true
    }
  }
  load('extras_api').seriesBatch = async ids => {
    assert.equal(ids.join(), '86')
    return [{ drama: { ...pending, episodeCount: 8 } }]
  }
  const { refreshReservations } = load('reminders')
  await refreshReservations()
  await refreshReservations()
  assert.equal(seen.length, 1)
  assert.equal(seen[0].userInfo.series, '86')
  assert.ok(store.library().reservations.find(x => x.drama.id === pending.id).online)
})
test('设置页支持账号和播放，未登录不会加载云端或使用网页播放器', () => {
  const { load, state } = runtime()
  const view = load('views/Settings').SettingsView()
  const account = view.children[0].type()
  for (const text of ['登录红果', '自动连播', '显示弹幕', '下载管理'])
    assert.ok(JSON.stringify([view, account]).includes(text), text)
  assert.equal(state.webViews.length, 0)
  assert.equal(state.calls.length, 0)
})
test('预约通知打开预约标签，普通入口仍显示追剧', () => {
  const { load } = runtime()
  const { LibraryView } = load('views/Library')
  const picker = view => view.children[0].children[0].props.value
  assert.equal(picker(LibraryView({ reservationsFirst: true })), 'reservations')
  assert.equal(picker(LibraryView({})), 'follows')
})
test('切标签暂停，晚于新播放器卸载的旧播放器不能关闭共享音频', async t => {
  const { state, load } = runtime()
  const drama = load('parse').parseDrama({ series_id: '123', episode_cnt: 2 })
  load('hongguo').hongguo.resolve = async () => ({ url: 'https://example.com/movie', headers: {} })
  async function mount(id) {
    const episode = { id, number: Number(id) }
    const view = load('views/Player').PlayerView({
      detail: { drama, episodes: [episode] },
      episode,
      onNext() {},
      onClose() {}
    })
    const close = state.effects.shift()()
    let closed = false
    const cleanup = () => {
      if (!closed) {
        closed = true
        close()
      }
    }
    t.after(cleanup)
    await new Promise(resolve => setImmediate(resolve))
    const player = state.players.at(-1)
    player.duration = 60
    return { view, player, cleanup }
  }
  const one = await mount('1')
  one.player.onReadyToPlay()
  one.player.currentTime = 7
  one.view.props.onDisappear()
  assert.equal(one.player.playing, false)
  assert.equal(load('store').library().history[0].position, 7)
  const two = await mount('2')
  two.player.onReadyToPlay()
  one.cleanup()
  assert.equal(state.audioActive, true)
  two.cleanup()
  assert.equal(state.audioActive, false)
})
test('切到其他页面时迟来的准备回调不自动播放', async t => {
  const { state, load } = runtime()
  const episode = { id: '12', number: 1 }
  load('hongguo').hongguo.resolve = async () => ({ url: 'https://example.com/1', headers: {} })
  const drama = load('parse').parseDrama({ series_id: '1234', episode_cnt: 1 })
  const view = load('views/Player').PlayerView({
    detail: { drama, episodes: [episode] },
    episode,
    onNext() {},
    onClose() {}
  })
  t.after(state.effects.shift()())
  view.props.onDisappear()
  await new Promise(resolve => setImmediate(resolve))
  const player = state.players[0]
  player.onReadyToPlay()
  assert.ok(!player.playing)
  view.props.onAppear()
  assert.ok(player.playing)
})
