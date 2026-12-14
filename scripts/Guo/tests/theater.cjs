const { test } = require('node:test')
const assert = require('node:assert/strict')
const { runtime } = require('./runtime.cjs')
const wait = () => new Promise(resolve => setImmediate(resolve))
const episodes = [
  { id: '100', number: 1, title: '第一集' },
  { id: '200', number: 2, title: '第二集' }
]
const drama = { source: 'hongguo', sourceId: '999', id: 'hongguo:999', title: '测试', episodeCount: 2 }
function find(node, pred) {
  if (Array.isArray(node)) {
    for (const c of node) {
      const found = find(c, pred)
      if (found) return found
    }
  }
  if (!node?.props) return
  return pred(node) ? node : find(node.children, pred)
}
function viewer(t, options = {}) {
  const env = runtime(),
    { host, load } = env
  const values = []
  let i = 0,
    effects = []
  host.useState = initial => {
    const idx = i++
    if (!(idx in values)) values[idx] = typeof initial === 'function' ? initial() : initial
    return [
      values[idx],
      up => {
        values[idx] = typeof up === 'function' ? up(values[idx]) : up
      }
    ]
  }
  host.useEffect = effect => effects.push(effect)
  host.AVPlayerView = 'AVPlayerView'
  host.useObservable = value => ({ value })
  const render = fn => {
    i = 0
    effects = []
    return fn()
  }
  const store = load('store')
  const props = { detail: { drama, episodes }, episode: episodes[0], onNext() {}, onClose() {}, ...options }
  load('hongguo').hongguo.resolve = async () => ({ url: 'https://example.com/1', headers: {} })
  const page = () => render(() => load('views/Player').PlayerView(props))
  const mount = () => {
    const done = effects.map(e => e())
    let closed = false
    const cleanup = () => {
      if (!closed) {
        closed = true
        done.forEach(fn => fn?.())
      }
    }
    t.after(cleanup)
    return cleanup
  }
  return { ...env, store, props, render, mount, page }
}
test('隐藏页面迟到的结束回调不跳集，退出时不把旧时间写回片尾', async t => {
  let count = 0
  const { page, mount, state, store } = viewer(t, { onNext: () => count++ })
  const view = page()
  const release = mount()
  await wait()
  const player = state.players[0]
  player.duration = 90
  player.onReadyToPlay()
  player.currentTime = 87
  view.props.onDisappear()
  player.onEnded()
  assert.equal(count, 0)
  view.props.onAppear()
  player.onEnded()
  player.onEnded()
  release()
  assert.equal(count, 1)
  assert.equal(store.library().history[0].position, 90)
})
test('隐藏时重建播放器不争夺音频，回到前台后才开始播放', async t => {
  const { page, mount, state } = viewer(t)
  const view = page()
  const release = mount()
  await wait()
  view.props.onDisappear()
  release()
  const second = page()
  mount()
  await wait()
  state.players[1].onReadyToPlay()
  assert.ok(!state.players[1].playing)
  assert.equal(state.audioActive, false)
  second.props.onAppear()
  assert.ok(state.players[1].playing)
})
test('切走后的播放器卸载不会恢复用户刚删除的历史或覆盖较新一集的断点', async t => {
  const { page, mount, state, store } = viewer(t)
  const view = page()
  const release = mount()
  await wait()
  const player = state.players[0]
  player.onReadyToPlay()
  player.currentTime = 9
  view.props.onDisappear()
  assert.equal(store.library().history[0].position, 9)
  store.removeHistory(drama.id)
  release()
  assert.equal(store.library().history.length, 0)
})
test('先启动的播放器在另一部剧接管声音后才准备好，不得抢回播放权', async t => {
  const { state, load } = runtime()
  load('hongguo').hongguo.resolve = async () => ({ url: 'https://example.com/1', headers: {} })
  for (const episode of episodes) {
    load('views/Player').PlayerView({ detail: { drama, episodes }, episode, onNext() {}, onClose() {} })
    t.after(state.effects.shift()())
    await wait()
  }
  const [first, second] = state.players
  second.onReadyToPlay()
  first.onReadyToPlay()
  assert.ok(!first.playing)
  assert.ok(second.playing)
})
test('普通连播可单独关闭下一季，刷剧模式保留当前剧且不跨季', async t => {
  for (const [compact, autoNextSeason, expected] of [
    [false, false, 0],
    [true, true, 0],
    [false, undefined, 1]
  ]) {
    let changes = 0
    const { page, mount, state, store } = viewer(t, { episode: episodes[1], compact, onSeason: () => changes++ })
    store.setPreferences({ rate: 1, autoNext: true, autoNextSeason })
    page()
    const release = mount()
    await wait()
    state.players[0].onReadyToPlay()
    state.players[0].onEnded()
    assert.equal(changes, expected)
    release()
  }
})
test('全屏与清屏跨集跨季保留，展开选集后恢复详情和系统栏', async t => {
  const { load, render, mount } = viewer(t)
  load('hongguo').hongguo.detail = async () => ({ drama, episodes })
  const draw = () =>
    render(() => {
      const view = load('views/Detail').DetailView({ initial: drama, autoPlay: true })
      return view.type(view.props)
    })
  draw()
  mount()
  await wait()
  const player = v => find(v, n => n.props.preloader)
  player(draw()).props.display.setMode('clean')
  let immersive = draw()
  assert.equal(immersive.props.toolbarVisibility.visibility, 'hidden')
  assert.equal(
    find(immersive, n => n.type?.name === 'Episodes'),
    undefined
  )
  player(immersive).props.onNext(episodes[1])
  immersive = draw()
  assert.equal(player(immersive).props.display.mode, 'clean')
  assert.equal(player(immersive).props.episode.id, '200')
  const key = find(immersive, n => n.props.keyboardShortcut?.key === 'e' && !n.props.keyboardShortcut.modifiers.length)
  key.props.action()
  const inline = draw()
  assert.equal(player(inline).props.display.mode, 'inline')
  assert.ok(find(inline, n => n.type?.name === 'Episodes'))
  player(inline).props.display.setMode('full')
  const prev = render(() => load('views/Detail').DetailView({ initial: drama, autoPlay: true }))
  prev.props.switchTo({ ...drama, id: 'hongguo:55', sourceId: '55' }, true)
  const next = render(() => load('views/Detail').DetailView({ initial: drama, autoPlay: true }))
  assert.equal(next.props.display.mode, 'full')
  assert.equal(next.props.initial.sourceId, '55')
})
test('清屏显示完整画面与独立弹幕，点画面恢复全屏工具，填满屏幕不重建播放器', async t => {
  const display = {
    mode: 'clean',
    setMode: value => {
      display.mode = value
    }
  }
  const { page, mount, state } = viewer(t, { display, messages: [{ text: '弹幕', at: 0 }] })
  page()
  mount()
  await wait()
  state.players[0].onReadyToPlay()
  const clean = page()
  const video = find(clean, n => n.type === 'AVPlayerView')
  assert.equal(video.props.showsPlaybackControls, false)
  assert.equal(video.props.videoGravity, 'resizeAspect')
  assert.ok(find(clean, n => n.type?.name === 'Overlay'))
  find(clean, n => n.props.onTapGesture).props.onTapGesture()
  assert.equal(display.mode, 'full')
  await find(page(), n => n.props.title === '填满屏幕').props.action()
  assert.equal(find(page(), n => n.type === 'AVPlayerView').props.videoGravity, 'resizeAspectFill')
  assert.equal(state.players.length, 1)
})
