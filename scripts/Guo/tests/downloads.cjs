const { test } = require('node:test')
const assert = require('node:assert/strict')
const { runtime } = require('./runtime.cjs')
function setup() {
  const { state, context, load } = runtime()
  const api = load('downloads')
  const sample = id => ({
    drama: { title: '剧' + id, sourceId: String(id), source: 'hongguo', id: 'hongguo:' + id, episodeCount: 2 },
    episodes: [
      { number: 1, id: id + '1' },
      { number: 2, id: id + '2' }
    ],
    extras: { canDownload: true }
  })
  const seen = []
  context.FileManager.documentsDirectory = '/local'
  context.FileManager.copyFile = async (src, dest) => {
    seen.push(dest)
    state.files.set(dest, true)
  }
  const { hongguo } = load('hongguo')
  hongguo.detail = async d => sample(d.sourceId)
  hongguo.resolve = async () => ({ url: 'https://example.test/source', headers: {} })
  return { api, sample, seen, context, hongguo, state }
}
test('整剧下载按批统计，取消余下任务不会移除已经保存的集或无关剧集', async () => {
  const { api, sample, hongguo, seen } = setup()
  const d = sample(1)
  let unblock
  const real = hongguo.resolve
  hongguo.resolve = async (drama, episode, ...args) => {
    if (episode.number === 2 && drama.sourceId === '1')
      await new Promise(resolve => {
        unblock = resolve
      })
    return real(drama, episode, ...args)
  }
  await api.enqueue(d, 'series', undefined, [d, sample(2)])
  await api.enqueue(sample(3), 'season')
  await new Promise(resolve => setImmediate(resolve))
  const batches = api.batches(api.jobs())
  assert.equal(batches.length, 2)
  assert.equal(batches[0].total, 4)
  assert.equal(batches[0].remaining, 3)
  api.cancelBatch(batches[0].id)
  unblock()
  await api.finished()
  assert.equal(seen.length, 3)
  assert.equal(seen.filter(file => file.includes('剧3')).length, 2)
  assert.equal(api.jobs().length, 0)
})
test('下载全系列仅加入已上线可下载分集，重复点击去重，跳过已存在文件', async () => {
  const { api, sample, seen, state } = setup()
  state.files.set('/local/红果/剧1-1/第001集.mp4', true)
  const d = sample(1)
  const seasons = [d, sample(2), { drama: { episodeCount: 0 } }]
  await api.enqueue(d, 'series', undefined, seasons)
  await api.enqueue(d, 'season')
  await api.finished()
  assert.equal(seen.length, 3)
  assert.equal(seen[2], '/local/红果/剧2-2/第002集.mp4')
  assert.equal(api.jobs().length, 0)
  assert.ok(!JSON.stringify([...state.storage]).includes('https://example.test/source'))
  await assert.rejects(() => api.enqueue({ ...d, extras: { canDownload: false } }, 'season'), /下载/)
})
test('失败任务可重试，暂停不再发请求，取消不影响源文件', async () => {
  const { api, sample, seen, hongguo, state } = setup()
  const orig = hongguo.resolve
  hongguo.resolve = async () => {
    throw Error('测试失败')
  }
  const d = sample(1)
  await api.enqueue(d, 'episode', d.episodes[0])
  await api.finished()
  const job = api.jobs()[0]
  assert.equal(job.status, 'failed')
  hongguo.resolve = orig
  api.resume(job.key)
  await api.finished()
  assert.equal(seen.length, 1)
  await api.enqueue(d, 'episode', d.episodes[1])
  const key = api.jobs()[0].key
  api.pause(key)
  await api.finished()
  assert.equal(api.jobs()[0].status, 'paused')
  api.cancel(key)
  assert.equal(api.jobs().length, 0)
  assert.equal(seen.length, 1)
  assert.ok(state.files.has(seen[0]))
})
