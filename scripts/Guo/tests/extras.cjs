const assert = require('node:assert/strict')
const { test } = require('node:test')
const { runtime, liveFetch, clone } = require('./runtime.cjs')

test('红果详情沿用长整数演员与原著，忽略不匹配的详情', () => {
  const { parseExtras } = runtime().load('extras')
  const raw = {
    data: {
      video_data: {
        series_id_str: '123',
        followed_cnt: 201,
        hot_score: 5310,
        secondary_infos: [{ data_type: 33, content: '演员·田甜、杨洋' }],
        celebrities: [{ nickname: '田甜', schema: 'sslocal://guest_profile?uid=7509999888877776655&src=detail' }]
      },
      video_relate_book: { book_info: { book_id: '7509999888877776644', book_name: '清风' } }
    }
  }
  const info = parseExtras(raw, '123')
  assert.equal(info.novel.id, '7509999888877776644')
  assert.equal(info.actors[0].id, '7509999888877776655')
  assert.equal(info.actors[1].name, '杨洋')
  assert.equal(info.follows, 201)
  assert.equal(info.heat, 5310)
  assert.equal(parseExtras(raw, '345'), undefined)
})

function sampleData(load, id = '123') {
  return load('parse').parseDrama({ series_id: id, series_title: '清风', episode_cnt: 2 })
}

test('追剧旧数据迁移，预约上线和移除，末集完播与新集过滤', () => {
  const { state, load } = runtime()
  state.storage.set('guo.v1.library', {
    version: 1,
    follows: [],
    history: [],
    recentSearches: ['清风'],
    preferences: { rate: 1, autoNext: true }
  })
  const store = load('store')
  const drama = sampleData(load)
  assert.deepEqual(clone(store.library().reservations), [])
  store.reserve({ ...drama, episodeCount: 0 }, true)
  store.reserve({ ...drama, episodeCount: 0 }, true)
  assert.equal(store.library().reservations.length, 1)
  assert.equal(store.library().reservations[0].online, false)
  store.updateMetadata(drama)
  assert.equal(store.library().reservations[0].online, true)
  store.setFollow(drama, 'want')
  store.saveProgress(drama, { number: 1, id: '456' }, 100, 100)
  assert.equal(store.isFinished(store.library().history[0]), false)
  store.saveProgress(drama, { number: 2, id: '457' }, 100, 100)
  assert.equal(store.isFinished(store.library().history[0]), true)
  assert.equal(store.library().follows[0].status, 'finished')
  store.reserve(drama, false)
  assert.equal(store.library().reservations.length, 0)
  assert.deepEqual(clone(store.library().recentSearches), ['清风'])
})

test('只接续同系列中有分集的紧邻下一季，不把推荐当成续集', () => {
  const { load } = runtime()
  const { parseSeasons, nextSeason, parseRelated } = load('extras')
  const row = (id, index, episodes = 6) => ({
    series_id: id,
    season_index: index,
    episode_cnt: episodes,
    title: '清风第' + index + '季'
  })
  const cells = {
    data: [
      { show_type: 547, video_data: [row('124', 2), row('123', 1), row('124', 2), row('125', 3, 0)] },
      { show_type: 160, video_data: [row('123', 1), row('129', 5)] }
    ]
  }
  const seasons = parseSeasons(cells, '123')
  assert.deepEqual(clone(seasons.map(i => i.drama.sourceId)), ['123', '124', '125'])
  assert.equal(nextSeason(seasons, '123').sourceId, '124')
  assert.equal(nextSeason(seasons, '124'), undefined)
  assert.equal(nextSeason(seasons, '987'), undefined)
  assert.equal(parseSeasons(cells, '987').length, 0)
  assert.deepEqual(
    clone(
      parseRelated(
        cells,
        seasons.map(i => i.drama)
      ).map(i => i.sourceId)
    ),
    ['129']
  )
})

test('剧评、回复和弹幕归属校验、排序、重复与分页保护', () => {
  const { load } = runtime()
  const { parseComments } = load('extras')
  const target = { series: '123', episode: '456', duration: 35 }
  const row = (id, ms, status = 1) => ({
    comment: {
      comment_id: id,
      common: { group_id: '456', status, content: { text: '喜欢' } },
      stat: { reply_count: 2 },
      expand: { book_id: '123', offset_time: ms }
    }
  })
  const cursor = JSON.stringify({ offset: 10, session_id: 'session' })
  const raw = {
    data: {
      data_list: [row('10', 300), row('11', 0), row('11', 0), row('12', 400, 2)],
      common_list_info: { has_more: true, cursor },
      extra: { next_query_danmaku_list_time: 30000 }
    }
  }
  const page = parseComments(raw, target)
  assert.equal(page.items.length, 2)
  assert.equal(page.items[0].replies, 2)
  assert.equal(page.cursor, cursor)
  assert.equal(parseComments(raw, target, cursor).cursor, '')
  assert.deepEqual(clone(parseComments(raw, { ...target, danmaku: true }).items.map(i => i.at)), [0, 300])
  assert.throws(() => parseComments(raw, { series: '777', episode: '456' }), /不匹配/)
  raw.data.data_list[0].comment.expand.book_id = '0'
  raw.data.data_list[1].comment.common.group_id = '789'
  assert.equal(parseComments(raw, { ...target, danmaku: true }).items.length, 2)
  const replies = {
    data: {
      reply_list: [{ reply_id: '2', Common: { content: { text: '回复' } } }],
      comment_list_info: { has_more: true, cursor: '10' }
    }
  }
  assert.equal(parseComments(replies, { ...target, parent: '10' }).cursor, '10')
  assert.equal(parseComments(replies, { ...target, parent: '10' }).items[0].text, '回复')
  assert.equal(parseComments(replies, { ...target, parent: '10' }, '10').cursor, '')
})

test('请求按剧集、分集、回复与弹幕切换，批量查询不混入无关 ID', async () => {
  const { load, state } = runtime()
  const api = load('extras_api')
  state.fetch = async () => ({
    ok: true,
    text: async () =>
      JSON.stringify({
        data: {
          data_list: [],
          123: { video_data: { series_id: '123', episode_cnt: 10 } },
          124: { video_data: { series_id: '124', episode_cnt: 20 } }
        }
      })
  })
  await api.comments({ series: '123' })
  await api.comments({ series: '123', episode: '456' })
  await api.comments({ series: '123', episode: '456', parent: '987' })
  await api.comments({ series: '123', episode: '456', danmaku: true, duration: 100 })
  assert.deepEqual(
    state.calls.map(call => call.options.headers['Comment-Source']),
    ['1', '4', '504', '601']
  )
  assert.match(state.calls[2].url, /reply\/list\/987\//)
  assert.equal(JSON.parse(state.calls[3].options.body).business_param.playlet_item_duration, 100000)
  await assert.rejects(api.comments({ series: '../../123' }), /编号/)
  const releases = await api.seriesBatch(['123'])
  assert.equal(releases.length, 1)
  assert.equal(releases[0].drama.episodeCount, 10)
})

test('可选联网核验系列、相关推荐、批量详情、剧评、回复和分集弹幕', { skip: process.env.GUO_LIVE !== '1' }, async () => {
  const { load, state } = runtime()
  state.fetch = liveFetch
  const api = load('extras_api')
  const series = '7682778663716146200'
  const detail = await load('hongguo').hongguo.detail(sampleData(load, series))
  const seasons = await api.seasonsFor(detail)
  const episode = detail.episodes[0].id
  assert.ok(seasons.length > 1)
  const batch = await api.seriesBatch(seasons.map(s => s.drama.sourceId))
  const related = await api.relatedFor(detail, seasons)
  const reviews = await api.comments({ series })
  const posts = await api.comments({ series, episode })
  const messages = await api.comments({ series, episode, danmaku: true, duration: detail.extras.durations[episode] })
  const parent = reviews.items.find(i => i.replies)
  const replies = parent ? await api.comments({ series, parent: parent.id }) : null
  console.log({
    seasons: seasons.length,
    batch: batch.length,
    related: related.items.length,
    novel: !!detail.extras.novel,
    reviews: reviews.items.length,
    posts: posts.items.length,
    messages: messages.items.length,
    replies: replies?.items.length
  })
  assert.ok(
    related.items.length &&
      batch.length &&
      reviews.items.length &&
      posts.items.length &&
      (messages.items.length || messages.nextMs)
  )
})

const flush = () => new Promise(resolve => setImmediate(resolve))

test('预热仅命中同剧同集一次，切走后删除临时文件与取消请求', async () => {
  const { load, state } = runtime()
  const { Preloader } = load('extras_media')
  const preloader = new Preloader()
  const drama = sampleData(load),
    episode = { id: '346', number: 2 }
  let calls = 0
  load('hongguo').hongguo.resolve = async () => {
    calls++
    return { url: 'https://media.example/video.mp4', headers: {}, decryptionKey: 'a'.repeat(32) }
  }
  const signal = new AbortController().signal
  preloader.warm(drama, episode)
  preloader.warm(drama, episode)
  await flush()
  assert.equal(calls, 1)
  assert.equal(state.directories.size, 1)
  const media = await preloader.take(drama, episode, signal)
  assert.ok(media.prepared.url.endsWith('playback.mp4'))
  assert.equal(await preloader.take(drama, episode, signal), null)
  await media.prepared.release()
  assert.equal(state.directories.size, 0)
  preloader.warm(drama, episode)
  await flush()
  assert.equal(await preloader.take(sampleData(load, '456'), episode, signal), null)
  preloader.clear()
  await flush()
  assert.equal(state.directories.size, 0)
})

test('播放器末集结束跨季，关闭连播时不自动跳转', async t => {
  const { load, state } = runtime()
  const drama = sampleData(load),
    episode = { id: '346', number: 2, title: '第 2 集' }
  const store = load('store')
  const playerView = load('views/Player').PlayerView
  let advanced = 0
  load('hongguo').hongguo.resolve = async () => ({ url: 'https://media.example/video.mp4', headers: {} })
  playerView({
    detail: { drama, episodes: [{ id: '345', number: 1 }, episode] },
    episode,
    onSeason: () => {
      advanced++
    }
  })
  const dispose = state.effects.shift()()
  t.after(dispose)
  await flush()
  const player = state.players[0]
  player.duration = 123
  player.onReadyToPlay()
  player.onEnded()
  assert.equal(advanced, 1)
  store.setPreferences({ rate: 1, autoNext: false })
  player.onEnded()
  assert.equal(advanced, 1)
})

test('详情跳转指定集，拒绝错集，续播跳过上次播完的分集', () => {
  const { load } = runtime()
  const { startingEpisode } = load('extras')
  const episodes = [
    { id: '1', number: 1 },
    { id: '2', number: 2 }
  ]
  const saved = { episodeId: '1', position: 118.9, duration: 120 }
  assert.equal(startingEpisode(episodes, saved).id, '2')
  assert.equal(startingEpisode(episodes, saved, '1').id, '1')
  assert.equal(startingEpisode(episodes, saved, '9'), undefined)
  assert.equal(startingEpisode(episodes, { ...saved, position: 111 }).id, '1')
})

test('保存本集遵守返回的下载标记，剧名不会生成越界目录，失败清理', async () => {
  const { load, state } = runtime()
  const { saveEpisode } = load('extras_media')
  const detail = { drama: { ...sampleData(load), title: '../../剧名|😄' }, extras: { canDownload: false } }
  const episode = { id: '123', number: 1 }
  const media = { url: 'https://media.example/video.mp4', headers: {} }
  const signal = new AbortController().signal
  await assert.rejects(saveEpisode(detail, episode, media, signal), /下载/)
  assert.equal(state.downloads.length, 0)
  detail.extras.canDownload = true
  const file = await saveEpisode(detail, episode, media, signal)
  assert.match(file, /^\/sandbox\/documents\/红果\/[^/]+\/第001集\.mp4$/)
  assert.ok(state.files.has(file))
  await assert.rejects(saveEpisode(detail, episode, media, signal), /已存在/)
  state.performDownload = async () => {
    throw new Error('断网')
  }
  await assert.rejects(saveEpisode(detail, { ...episode, number: 2 }, media, signal), /断网/)
  assert.ok(state.downloads[1].removed)
})

test('弹幕三轨避让且拖动播放自动定位', () => {
  const { planDanmaku, visibleDanmaku } = runtime().load('extras')
  const rows = [0, 20, 30, 45, 5020, 5500].map((at, id) => ({ at, id }))
  const plan = planDanmaku(rows)
  assert.deepEqual(clone(visibleDanmaku(plan, 35).map(item => item.lane)), [0, 1, 2])
  assert.equal(visibleDanmaku(plan, 46).length, 3)
  assert.deepEqual(clone(visibleDanmaku(plan, 5500).map(item => item.id)), [4, 5])
  assert.equal(visibleDanmaku(plan, 11500).length, 0)
  assert.equal(visibleDanmaku(plan, 0)[0].id, 0)
})

test('空弹幕时间窗可以继续翻页，已结束后不再重试', async () => {
  const { state, load } = runtime()
  const windows = []
  state.fetch = async (_, options) => {
    const body = JSON.parse(options.body)
    windows.push(body.business_param.start_offset_time)
    const data_list =
      windows.length === 1
        ? []
        : [{ comment: { comment_id: '2345', common: { content: { text: '精彩' } }, expand: { offset_time: 30999 } } }]
    return {
      ok: true,
      text: async () =>
        JSON.stringify({
          data: {
            data_list,
            common_list_info: { cursor: '{}', has_more: true },
            extra: { next_query_danmaku_list_time: windows.length * 30000 }
          }
        })
    }
  }
  const result = []
  await load('extras_api').loadTimeline({ series: '123', episode: '456', duration: 55 }, rows => result.push(rows))
  assert.deepEqual(windows, [0, 30000])
  assert.equal(result.at(-1)[0].at, 30999)
})

test('仅有集号的云端历史可以按集号续播，明确 ID 不匹配时禁止串集', async t => {
  const { load, state } = runtime()
  const drama = sampleData(load),
    episodes = [
      { id: '1', number: 1 },
      { id: '2', number: 2 }
    ]
  const entry = { drama, episodeNumber: 2, episodeId: '', position: 12, duration: 120 }
  const { startingEpisode } = load('extras')
  assert.equal(startingEpisode(episodes, entry).id, '2')
  assert.equal(startingEpisode(episodes, { ...entry, episodeId: '3' }).id, '1')
  state.storage.set('guo.v1.library', {
    version: 1,
    follows: [],
    recentSearches: [],
    history: [entry],
    preferences: { rate: 1, autoNext: true }
  })
  load('hongguo').hongguo.resolve = async () => ({ url: 'https://media.example/video.mp4', headers: {} })
  load('views/Player').PlayerView({ detail: { drama, episodes }, episode: episodes[1] })
  t.after(state.effects.shift()())
  await flush()
  state.players[0].duration = 120
  state.players[0].onReadyToPlay()
  assert.equal(state.players[0].currentTime, 12)
})

test('清理完播预约只删除本机明确已完播项，不触发云端操作', () => {
  const { load } = runtime()
  const store = load('store')
  const done = sampleData(load),
    pending = sampleData(load, '456')
  store.reserve(done, true)
  store.reserve({ ...pending, episodeCount: 0 }, true)
  store.saveProgress(done, { id: '200', number: 2 }, 120, 120)
  const changes = []
  store.observeChanges(event => changes.push(event))
  assert.equal(store.finishedReservations().length, 1)
  store.clearFinishedReservations()
  assert.equal(store.library().reservations.length, 1)
  assert.equal(store.library().reservations[0].drama.id, pending.id)
  assert.equal(store.library().history.length, 1)
  assert.deepEqual(changes, [])
})

test('同步前补齐缺失的分集 ID，不能用其他分集代替', async () => {
  const { load } = runtime()
  const drama = sampleData(load)
  const entry = { drama, episodeNumber: 2, episodeId: '', position: 14, duration: 56 }
  const api = load('extras_api')
  load('hongguo').hongguo.detail = async () => ({
    drama,
    episodes: [
      { id: '200', number: 1 },
      { id: '300', number: 2 }
    ]
  })
  assert.equal((await api.resolveHistory(entry)).episodeId, '300')
  await assert.rejects(api.resolveHistory({ ...entry, episodeNumber: 3 }), /分集/)
})

test('原著改编按书号聚合同系列其他季及跨类型作品，相关作品排除重复项', async () => {
  const { load, state } = runtime()
  const drama = sampleData(load)
  const seasons = [
    { index: 1, drama },
    { index: 2, drama: sampleData(load, '222') }
  ]
  const candidates = Array.from({ length: 12 }, (_, i) => sampleData(load, String(i + 300)))
  load('hongguo').hongguo.search = async () => ({ items: candidates })
  state.fetch = async (url, options) => {
    const raw = { data: [] }
    if (url.includes('multi_video_detail')) {
      const ids = JSON.parse(options.body).series_id.split(',')
      assert.ok(ids.length <= 10)
      raw.data = Object.fromEntries(
        ids.map(id => [
          id,
          {
            video_data: {
              series_id: id,
              series_title: '清风',
              content_type: id === '311' ? 1004 : 1,
              episode_cnt: 22,
              related_novel_book_id: ['222', '311'].includes(id) ? '666' : '777'
            }
          }
        ])
      )
    }
    return { ok: true, text: async () => JSON.stringify(raw) }
  }
  const result = await load('extras_api').relatedFor(
    { drama, episodes: [], extras: { novel: { id: '666', title: '清风' } } },
    seasons
  )
  assert.deepEqual(clone(result.adaptations.map(item => item.drama.sourceId)), ['222', '311'])
  assert.equal(result.adaptations[1].extras.format, '漫剧')
  assert.equal(result.items.length, 11)
})

function roots(node, predicate) {
  if (Array.isArray(node)) return node.flatMap(n => roots(n, predicate))
  if (!node || typeof node !== 'object') return []
  return [...(predicate(node) ? [node] : []), ...roots(node.children, predicate)]
}

test('刷剧从指定集自动播放，实际四个标签可达，换集到边界返回 false，点击评论时间可跳转', async t => {
  const { host, load, state } = runtime()
  const values = []
  let i = 0,
    effects = []
  host.useState = initial => {
    const index = i++
    if (!(index in values)) values[index] = typeof initial === 'function' ? initial() : initial
    return [
      values[index],
      update => {
        values[index] = typeof update === 'function' ? update(values[index]) : update
      }
    ]
  }
  host.useEffect = fn => effects.push(fn)
  host.DragGesture = () => ({ onEnded: fn => fn })
  const drama = sampleData(load)
  const episodes = [
    { id: '1', number: 1 },
    { id: '2', number: 2 }
  ]
  load('hongguo').hongguo.detail = async () => ({ drama, episodes, extras: { canDownload: true, durations: {} } })
  load('extras_api').seasonsFor = async () => [
    { index: 1, drama },
    { index: 2, drama: sampleData(load, '987') }
  ]
  const swipes = []
  let step
  const view = load('views/Detail').DetailView({
    initial: drama,
    startEpisodeId: '2',
    compact: true,
    autoPlay: true,
    bindControls: f => {
      step = f
    },
    onSwipe: d => swipes.push(d)
  })
  const render = () => {
    i = 1
    effects = []
    return view.type(view.props)
  }
  render()
  const dispose = effects.map(fn => fn())
  t.after(() => dispose.forEach(fn => fn?.()))
  await flush()
  render()
  effects.at(-2)()
  await flush()
  const playing = render()
  effects.at(-1)()
  const key = (view, name) => roots(view, n => n.props?.keyboardShortcut?.key === name)[0]
  assert.ok(key(playing, 'x'))
  assert.equal(
    roots(
      playing,
      n => n.props?.keyboardShortcut?.key === 'e' && n.props?.keyboardShortcut?.modifiers?.includes('shift')
    ).length,
    1
  )
  const list = roots(playing, n => n.type?.name === 'Episodes')[0]
  const menu = list.type(list.props)
  const queued = []
  load('downloads').enqueue = async (...args) => queued.push(args)
  for (const title of ['当前集', '本季全部', '所有已上线季'])
    await roots(menu, n => n.props?.title === title)[0].props.action()
  assert.deepEqual(
    queued.map(args => args[1]),
    ['episode', 'season', 'series']
  )
  assert.equal(queued[0][2].id, '2')
  assert.equal(queued[2][3].length, 2)
  const firstCell = roots(menu, n => n.props?.key === '1' && n.props?.contextMenu)[0]
  await firstCell.props.contextMenu.menuItems.props.action()
  assert.equal(queued[3][1], 'episode')
  assert.equal(queued[3][2].id, '1')
  assert.equal(key(menu, 'v'), undefined)
  const denied = list.type({ ...list.props, detail: { ...list.props.detail, extras: { canDownload: false } } })
  assert.equal(roots(denied, n => n.props?.title === '暂不支持下载')[0].props.disabled, true)
  assert.equal(roots(denied, n => n.props?.contextMenu).length, 0)
  assert.equal(roots(playing, n => n.props?.preloader)[0].props.episode.id, '2')
  const gesture = roots(playing, n => n.props?.simultaneousGesture)[0].props.simultaneousGesture
  gesture({ translation: { height: -100, width: 8 } })
  gesture({ translation: { height: 100, width: 200 } })
  assert.deepEqual(swipes, [1])
  assert.equal(step(1), false)
  assert.equal(step(-1), true)
  const switched = render()
  assert.equal(roots(switched, n => n.props?.preloader)[0].props.episode.id, '1')
  key(switched, 'x').props.action()
  assert.equal(roots(render(), n => n.type?.name === 'Discussion')[0].props.episode, '1')
  const episodesKey = roots(
    render(),
    n => n.props?.keyboardShortcut?.key === 'e' && n.props?.keyboardShortcut?.modifiers?.length === 0
  )[0]
  episodesKey.props.action()
  assert.ok(roots(render(), n => n.type?.name === 'Episodes')[0])
  key(render(), 'rightArrow').props.action()
  assert.equal(roots(render(), n => n.props?.preloader)[0].props.episode.id, '1')
  key(render(), 'escape').props.action()
  assert.equal(roots(render(), n => n.type?.name === 'Discussion')[0].props.episode, '1')
  episodesKey.props.action()
  key(render(), 'rightArrow').props.action()
  key(render(), 'return').props.action()
  assert.equal(roots(render(), n => n.props?.preloader)[0].props.episode.id, '2')
  key(render(), 'w').props.action()
  key(render(), 'downArrow').props.action()
  assert.deepEqual(swipes, [1, -1, 1])
  effects.at(-1)()
  assert.ok(step(-1))
  roots(switched, n => n.props?.tag === 'danmaku')[0].props.action()
  assert.equal(roots(render(), n => n.type?.name === 'DanmakuPanel')[0].props.episode, '1')
  const player = { currentTime: 0 }
  // 单独挂载弹幕面板，避免复用上一级剧集页的 hook 槽。
  values.length = 0
  i = 0
  const panel = load('views/ExtraComments').DanmakuPanel({
    series: '123',
    episode: '1',
    player,
    timeline: { rows: [{ id: 'msg', at: 3750, text: '精彩' }] }
  })
  roots(panel, n => n.props?.key === 'msg')[0].props.action()
  assert.equal(player.currentTime, 3.75)
  assert.equal(state.calls.length, 0)
})

test('快捷键可自定义，保存时避免冲突，恢复默认不覆盖其他偏好', () => {
  const { load, state } = runtime()
  const keys = load('shortcuts')
  assert.equal(keys.shortcut('episodes').key, 'e')
  assert.equal(keys.shortcut('season').modifiers[0], 'shift')
  keys.assignKey('episodes', 'a')
  assert.equal(keys.shortcut('episodes').key, 'a')
  assert.throws(() => keys.assignKey('follow', 'a'), /选集/)
  assert.throws(() => keys.assignKey('follow', 'escape'))
  assert.equal(keys.shortcut('follow').key, 'c')
  state.storage.set('guo.swipe.episode', true)
  keys.resetKeys()
  assert.equal(keys.shortcut('episodes').key, 'e')
  assert.equal(state.storage.get('guo.swipe.episode'), true)
})

test('选集键盘每行五集，跨组不越界，末行不满仍能选最后一集', () => {
  const { moveCursor } = runtime().load('shortcuts')
  assert.equal(moveCursor(49, 1, 60), 50)
  assert.equal(moveCursor(2, -5, 60), 0)
  assert.equal(moveCursor(49, 5, 52), 51)
})
