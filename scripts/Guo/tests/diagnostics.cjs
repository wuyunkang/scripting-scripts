const { test } = require('node:test')
const assert = require('node:assert/strict')
const { runtime } = require('./runtime.cjs')

function diagnostic() {
  const { state, load, context } = runtime()
  const provider = load('hongguo').hongguo
  const drama = load('parse').parseDrama({ series_id: '123', series_title: '测试剧', episode_cnt: 3 })
  provider.catalog = async () => ({ items: [drama] })
  provider.detail = async () => ({ drama, episodes: [{ id: '456', number: 1 }] })
  provider.resolve = async () => {
    throw Error('不应使用备用服务')
  }
  load('sdk').sdkCall = async (method, args) => {
    assert.equal(method, 'resolvePlayback')
    assert.equal(args[0], '456')
    return {}
  }
  load('playback_routes').sdkMedia = () => ({ url: 'https://example.com/media', headers: {}, quality: 1080 })
  let released = 0
  load('prepare_media').prepareMedia = async media => ({
    ...media,
    release: async () => {
      released++
    }
  })
  return { ...load('diagnostics'), load, state, context, released: () => released }
}

test('设备自检等待静音播放进度后才报告通过，保留原有历史并清理临时媒体', async () => {
  const { verifyOnline, state, released, load } = diagnostic()
  const run = verifyOnline()
  await new Promise(resolve => setImmediate(resolve))
  const player = state.players[0]
  assert.equal(player.volume, 0)
  player.onReadyToPlay()
  assert.equal(player.playing, true)
  assert.equal(released(), 0)
  player.currentTime = 1.2
  assert.match(await run, /1080P/)
  assert.ok(player.disposed && !player.playing)
  assert.equal(released(), 1)
  assert.equal(load('store').library().history.length, 0)
})

test('设备自检失败时说明阶段，隐藏临时媒体网址和密钥', async () => {
  const { verifyOnline, state, released } = diagnostic()
  const run = verifyOnline()
  await new Promise(resolve => setImmediate(resolve))
  state.players[0].onError('https://example.com/?secret=xxxxx')
  await assert.rejects(run, e => /播放器/.test(e.message) && !/secret|https/.test(e.message))
  assert.equal(released(), 1)
  assert.equal(state.players[0].disposed, true)
})

test('自检不发出第三方取流请求，目录为空时提前终止', async () => {
  const { verifyOnline, load, state } = diagnostic()
  load('hongguo').hongguo.catalog = async () => ({ items: [] })
  await assert.rejects(verifyOnline(), /目录/)
  assert.equal(state.players.length, 0)
  assert.equal(state.calls.length, 0)
})

test('自检超时终止准备流程，迟到的媒体只释放且不启动播放器', async () => {
  const { verifyOnline, load, context, state } = diagnostic()
  let expire,
    finish,
    signal,
    released = 0
  context.setTimeout = callback => {
    expire = callback
  }
  load('prepare_media').prepareMedia = (_, cancel) =>
    new Promise(resolve => {
      signal = cancel
      finish = resolve
    })
  const run = verifyOnline()
  await new Promise(resolve => setImmediate(resolve))
  expire()
  await assert.rejects(run, /媒体.*超时/)
  assert.ok(signal.aborted)
  finish({
    release: async () => {
      released++
    }
  })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(released, 1)
  assert.equal(state.players.length, 0)
})
