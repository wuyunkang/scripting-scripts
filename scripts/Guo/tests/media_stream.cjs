const { test } = require('node:test')
const assert = require('node:assert/strict')
const { runtime, clone } = require('./runtime.cjs')
const { sdkFetch, sdkRuntime } = require('./sdk_runtime.cjs')
const fs = require('node:fs')
const { spawnSync } = require('node:child_process')
const os = require('node:os')
const path = require('node:path')
const key = '0123456789abcdef0123456789abcdef'

test('范围请求支持精确探测、开放区间、后缀与越界判断', () => {
  const { range } = runtime().load('media_stream')
  assert.deepEqual(clone(range('bytes=0-1', 100)), [0, 1])
  assert.deepEqual(clone(range('bytes=5-', 100)), [5, 99])
  assert.deepEqual(clone(range('bytes=-3', 100)), [97, 99])
  assert.deepEqual(clone(range('bytes=7-110', 100)), [7, 99])
  assert.equal(range('bytes=2-1', 100), null)
  assert.equal(range('bytes=100-101', 100), null)
  assert.equal(range('bytes=2-10,40-50', 100), null)
  assert.equal(range('bytes=-0', 100), null)
})

function loopback(env) {
  const { context, state } = env
  context.Data.fromUint8Array = bytes => new context.Data(Buffer.from(bytes))
  context.HttpResponse = {
    raw: (status, reason, { headers, body }) => ({ status, headers, bytes: body?.value }),
    notFound: () => ({ status: 404 }),
    internalServerError: () => ({ status: 500 })
  }
  context.HttpServer = class {
    constructor() {
      state.server = this
    }
    registerAsyncHandler(path, handler) {
      this.path = path
      this.handler = handler
    }
    start(options) {
      assert.equal(this.listenAddressIPv4, '127.0.0.1')
      assert.ok(options.forceIPv4)
      this.port = 20000
      return null
    }
    stop() {
      this.stopped = true
    }
  }
}

function source(bytes) {
  return async (_, { headers }) => {
    const [, a, b] = /^bytes=(\d+)-(\d+)$/.exec(headers.Range)
    const end = Math.min(Number(b), bytes.length - 1)
    return new Response(bytes.subarray(Number(a), end + 1), {
      status: 206,
      headers: { 'content-range': 'bytes ' + a + '-' + end + '/' + bytes.length }
    })
  }
}

test('探测失败立即回退到整集缓冲，取消时不再启动下载', async () => {
  const env = runtime()
  loopback(env)
  const { state, load } = env
  const controller = new AbortController()
  state.fetch = source(Buffer.from('not mp4'))
  const entry = { url: 'https://example.com/media', headers: {}, decryptionKey: key }
  const local = await load('prepare_media').prepareMedia(entry, controller.signal, () => {})
  assert.equal(state.calls.length, 1)
  assert.equal(state.downloads.length, 1)
  assert.ok(local.url.endsWith('/playback.mp4'))
  await local.release()
  state.fetch = async () => {
    controller.abort()
    throw Error('已取消')
  }
  await assert.rejects(
    load('prepare_media').prepareMedia(entry, controller.signal, () => {}),
    /取消/
  )
  assert.equal(state.downloads.length, 1)
})

function ffmpeg(args, input) {
  const proc = spawnSync('ffmpeg', ['-v', 'error', '-xerror', ...args], { input, windowsHide: true })
  assert.equal(proc.status, 0, proc.stderr?.toString().slice(0, 120))
  return proc.stdout
}

test(
  '合成音视频按非对齐范围解出全部帧，拖动回看命中缓存，关闭即清理',
  { skip: process.env.GUO_FFMPEG !== '1' },
  async () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'guo-frame-'))
    const file = path.join(work, 'in.mp4')
    try {
      ffmpeg([
        '-y',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=size=320x180:rate=30',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440',
        '-t',
        '5',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-crf',
        '10',
        '-c:a',
        'aac',
        '-encryption_scheme',
        'cenc-aes-ctr',
        '-encryption_key',
        key,
        '-encryption_kid',
        '1'.repeat(32),
        '-movflags',
        '+faststart',
        file
      ])
      const encrypted = fs.readFileSync(file)
      assert.ok(encrypted.length > 524288)
      const env = runtime()
      const { state, load } = env
      loopback(env)
      state.fetch = source(encrypted)
      const plan = { url: 'https://example.com/media', headers: {}, decryptionKey: key }
      const stream = await load('prepare_media').prepareMedia(plan, new AbortController().signal, () => {})
      assert.equal(stream.url, 'http://127.0.0.1:20000' + state.server.path)
      assert.equal(state.calls.length, 1)
      assert.equal(state.downloads.length, 0)
      const read = range => state.server.handler({ method: 'GET', headers: { range } })
      const head = await state.server.handler({ method: 'HEAD', headers: {} })
      assert.equal(head.status, 200)
      assert.equal(Number(head.headers['Content-Length']), encrypted.length)
      assert.equal((await read('bytes=99999999-')).status, 416)
      const parts = []
      for (let start = 0; start < encrypted.length;) {
        const block = await read('bytes=' + start + '-' + (start + 71999))
        assert.equal(block.status, 206)
        assert.ok(block.bytes.length > 0)
        parts.push(block.bytes)
        start += block.bytes.length
      }
      const before = state.calls.length
      assert.deepEqual((await read('bytes=0-1')).bytes, parts[0].subarray(0, 2))
      assert.equal(state.calls.length, before)
      const md5 = ['-i', 'pipe:0', '-map', '0:v:0', '-map', '0:a:0', '-f', 'md5', '-']
      assert.deepEqual(ffmpeg(md5, Buffer.concat(parts)), ffmpeg(['-decryption_key', key, ...md5], encrypted))
      const local = await stream.materialize(new AbortController().signal)
      assert.ok(local.url.endsWith('/playback.mp4'))
      await local.release()
      await stream.release()
      assert.ok(state.server.stopped)
    } finally {
      if (fs.existsSync(file)) fs.unlinkSync(file)
      fs.rmdirSync(work)
    }
  }
)

test(
  '实网取流后仅以 512 KiB 启动，真实解码首秒画音',
  { skip: process.env.GUO_MEDIA_LIVE !== '1' || process.env.GUO_FFMPEG !== '1' },
  async () => {
    const env = sdkRuntime()
    loopback(env)
    const { state, load } = env
    state.fetch = sdkFetch
    const { hongguo } = load('hongguo')
    const catalog = await hongguo.catalog(hongguo.categories[1], null)
    const detail = await hongguo.detail(catalog.items[0])
    const plan = await hongguo.resolve(detail.drama, detail.episodes[0])
    state.fetch = fetch
    const prepared = await load('prepare_media').prepareMedia(plan, new AbortController().signal, () => {})
    try {
      const res = await state.server.handler({ method: 'GET', headers: { Range: 'bytes=0-524287' } })
      assert.equal(res.status, 206)
      assert.equal(res.bytes.length, 524288)
      assert.equal(state.downloads.length, 0)
      ffmpeg(['-i', 'pipe:0', '-t', '1', '-map', '0:v:0', '-map', '0:a:0', '-f', 'null', '-'], res.bytes)
      console.log('红果首块解码', plan.quality, 'P', res.bytes.length, '字节')
    } finally {
      await prepared.release()
    }
  }
)

const fixture = { source: 'hongguo', sourceId: '100', id: 'hongguo:100', title: '样例', episodeCount: 1, tags: [] }
const first = { id: '111', number: 1, title: '第 1 集' }

test('流式播放器失败仅回退一次整集准备，恢复原进度', async t => {
  const { load, state } = runtime()
  let fallback = 0
  let released = 0
  load('hongguo').hongguo.resolve = async () => ({ url: 'https://example.com/test', headers: {} })
  load('prepare_media').prepareMedia = async () => ({
    url: 'http://127.0.0.1/stream',
    headers: {},
    release: async () => {
      released++
    },
    materialize: async () => {
      fallback++
      return { url: '/local/playback.mp4', headers: {}, release: async () => {} }
    }
  })
  load('views/Player').PlayerView({ detail: { drama: fixture, episodes: [first] }, episode: first })
  t.after(state.effects.shift()())
  await new Promise(resolve => setImmediate(resolve))
  const native = state.players[0]
  native.duration = 60
  native.onReadyToPlay()
  native.currentTime = 25
  native.onError('range error')
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(fallback, 1)
  assert.equal(released, 1)
  assert.equal(state.players[1].source, '/local/playback.mp4')
  state.players[1].duration = 60
  state.players[1].onReadyToPlay()
  assert.equal(state.players[1].currentTime, 25)
})

test('获准下载时使用完整文件，不把回环地址交给下载器', async () => {
  const { load, state, context } = runtime()
  const signal = new AbortController().signal
  context.FileManager.documentsDirectory = '/doc'
  let copied
  let released = false
  context.FileManager.copyFile = async (file, destination) => {
    copied = [file, destination]
  }
  const local = {
    url: '/tmp/playback.mp4',
    release: async () => {
      released = true
    }
  }
  const media = { url: 'http://127.0.0.1/stream', headers: {}, materialize: async () => local }
  const detail = { drama: fixture, extras: { canDownload: true } }
  const path = await load('extras_media').saveEpisode(detail, first, media, signal)
  assert.deepEqual(copied, [local.url, path])
  assert.ok(released)
  assert.equal(state.downloads.length, 0)
})
