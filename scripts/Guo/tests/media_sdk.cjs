const { test } = require('node:test')
const assert = require('node:assert/strict')
const { sdkRuntime, sdkFetch } = require('./sdk_runtime.cjs')
const { runtime } = require('./runtime.cjs')
const key = '12345678123456781234567812345678'
const sample = {
  contentKey: { key },
  playback: {
    episode_id: '71',
    protected: true,
    streams: [
      { url: 'https://example.com/a', codec: 'bytevc1', definition: '720p' },
      { url: 'https://example.com/b', backup_url: 'https://example.com/c', codec: 'h264', width: 1080, height: 1920 },
      { url: 'https://example.com/d', definition: '2160p', codec: 'H.266' }
    ]
  }
}

test('SDK 输出按集校验，保留清晰度和镜像，排除不可用编码', () => {
  const { sdkMedia } = runtime().load('playback_routes')
  const plan = sdkMedia(sample, '71', 'agent')
  assert.equal(plan.quality, 1080)
  assert.equal(plan.url, 'https://example.com/b')
  assert.equal(plan.decryptionKey, key)
  assert.equal(plan.alternatives.length, 2)
  assert.equal(plan.alternatives[0].url, 'https://example.com/c')
  assert.throws(() => sdkMedia(sample, '72', 'agent'), /其他分集/)
  assert.throws(() => sdkMedia({ playback: sample.playback }, '71', 'agent'), /密钥/)
})

test('不允许 SDK 桥接到无关的域名、路径或跳转', async () => {
  const { load, state } = runtime()
  const { sdkTransport } = load('sdk')
  for (const url of [
    'https://evil.example/',
    'https://log5-applog-lq.fqnovel.com/other',
    'https://api5-normal-sinfonlinea.fqnovel.com/novel/player/video_model/v1/../other'
  ]) {
    await assert.rejects(sdkTransport({ url, method: 'GET', headers: {} }), /地址/)
  }
  assert.equal(state.calls.length, 0)
})

const fresh = { sourceId: '70' }
const episode = { id: '7100000000000201' }

function response(value, status = 200) {
  const bytes = Buffer.from(JSON.stringify(value))
  return {
    status,
    ok: status === 200,
    data: async () => ({ toBase64String: () => bytes.toString('base64') }),
    headers: { get: () => null },
    cookies: [{ name: 'ttreq', value: 'fixture' }]
  }
}

test('实际 WebAssembly 注册一次匿名档案，重复取流复用档案，不持久化播放地址', async () => {
  const { state, load, secure } = sdkRuntime()
  const { hongguo } = load('hongguo')
  state.fetch = async (url, init) => {
    assert.equal(await init.handleRedirect({ url: 'https://example.org' }), null)
    assert.equal(init.method, 'POST')
    assert.ok(init.body.value.length)
    if (url.includes('device_register'))
      return response({ new_user: 1, device_id_str: '7100000000000011', install_id_str: '7100000000000012' })
    assert.match(url, /multi_video_model\/player/)
    const line = { main_url: 'https://example.com/movie.mp4', video_meta: { definition: '720p', codec_type: 'h264' } }
    return response({
      code: 0,
      data: {
        video_model: JSON.stringify({ status: 10, video_id: 'v-fixture', media_type: 'video', video_list: [line] })
      }
    })
  }
  for (let i = 0; i < 2; i++) {
    const media = await hongguo.resolve(fresh, episode)
    assert.equal(media.url, 'https://example.com/movie.mp4')
    assert.equal(media.quality, 720)
    assert.equal(media.decryptionKey, undefined)
  }
  assert.equal(state.calls.length, 3)
  assert.equal(secure.size, 1)
  assert.ok(!Array.from(secure.values()).join('').includes('movie.mp4'))
  assert.ok(state.webViews.every(view => view.disposed))
})

test('红果要求登录时停止，不走其他服务', async () => {
  const { state, load } = sdkRuntime()
  state.fetch = async () => response({}, 401)
  await assert.rejects(load('hongguo').hongguo.resolve(fresh, episode), /登录/)
  assert.equal(state.calls.length, 1)
  assert.ok(state.webViews.every(view => view.disposed))
})

test('SDK 中止后不启动后续线路且释放本地运行环境', async () => {
  const { state, load } = sdkRuntime()
  const controller = new AbortController()
  state.fetch = async () => {
    controller.abort()
    return response({}, 401)
  }
  await assert.rejects(load('hongguo').hongguo.resolve(fresh, episode, controller.signal), /取消/)
  assert.equal(state.calls.length, 1)
  assert.ok(state.webViews.every(view => view.disposed))
})

test('可选联网验证：目录→真实分集→SDK→首块 MP4', { skip: process.env.GUO_MEDIA_LIVE !== '1' }, async () => {
  const { state, load } = sdkRuntime()
  state.fetch = sdkFetch
  const { hongguo } = load('hongguo')
  const page = await hongguo.catalog(hongguo.categories[0], null)
  const detail = await hongguo.detail(page.items[0])
  const plan = await hongguo.resolve(detail.drama, detail.episodes[1] || detail.episodes[0])
  const r = await fetch(plan.url, { headers: { ...plan.headers, Range: 'bytes=0-524287' } })
  assert.equal(r.status, 206)
  const data = Buffer.from(await r.arrayBuffer())
  assert.equal(data.toString('ascii', 4, 8), 'ftyp')
  assert.ok(data.includes('moov'))
  if (data.includes('senc')) assert.equal(plan.decryptionKey?.length, 32)
  console.log('红果分集取流', detail.episodes.length, '集', plan.quality, 'P', data.length, '字节')
})

test('安装包内 WebAssembly、运行时及授权与 SDK 0.4.1 的上游文件一致', () => {
  const fs = require('node:fs')
  const path = require('node:path')
  const crypto = require('node:crypto')
  const dir = path.join(__dirname, '..', 'sdk')
  const info = fs.readFileSync(path.join(dir, 'README.md'), 'utf8')
  for (const file of ['openhongguo.wasm', 'wasm_exec.js', 'GO_LICENSE', 'LICENSE']) {
    const hash = crypto
      .createHash('sha256')
      .update(fs.readFileSync(path.join(dir, file)))
      .digest('hex')
    assert.ok(info.includes(hash), file + ' 文件校验失败')
  }
})
