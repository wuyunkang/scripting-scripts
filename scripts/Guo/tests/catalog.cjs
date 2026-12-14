const { test } = require('node:test')
const assert = require('node:assert/strict')
const { runtime } = require('./runtime.cjs')

const sample = { series_id: '1234567891234567890', title: '桃花', episode_cnt: 8 }
const actor = { user_name: '小王', user_id: '3456789012345678901', actor_id_str: '9009' }
const response = data => ({ ok: true, text: async () => JSON.stringify(data) })
const plain = value => JSON.parse(JSON.stringify(value))

test('匿名 GET 保留查询值、长 ID，评论 POST 只传必要的附加头', async () => {
  const { load, state } = runtime()
  const { appRequest, appGet } = load('hongguo')
  state.fetch = async () => ({ ok: true, text: async () => '{"code":0,"id":1234567891234567890}' })
  const out = await appGet('/reading/bookapi/search/tab/v', { query: '1 + 中文&2' })
  assert.equal(out.id, sample.series_id)
  const { url, options } = state.calls[0]
  assert.equal(new URL(url).searchParams.get('query'), '1 + 中文&2')
  assert.equal(options.method, 'GET')
  assert.equal(options.body, undefined)
  assert.equal(options.headers['X-SS-STUB'], undefined)
  assert.equal(options.headers.Cookie, undefined)
  await appRequest('/novel/commentapi/user/profile/1234/v1', { comment_source: 1506, server_channel: 2 })
  assert.equal(state.calls[1].options.headers['Comment-Source'], '1506')
  assert.equal(state.calls[1].options.headers['Server-Channel'], '2')
})

const option = (id, name, selected = true) => ({ selector_item_id: id, show_name: name, is_selected: selected })
const rankCell = {
  cell_data: [{ video_data: [sample] }, { ugc_user_data: [{ user_info: { base_info: actor } }] }],
  cell_selector: {
    outer_row: {
      items: [{ ...option('all', '全部'), sub_cell_selector: { outer_row: { items: [option('hot', '热门榜')] } } }]
    }
  }
}
const cell = {
  video_data: {
    series_id: sample.series_id,
    video_detail: { series_title: sample.title, episode_cnt: 8, followed_cnt: 125000 }
  }
}
function mock(...results) {
  const { load, state } = runtime()
  state.fetch = async () => {
    const next = results.shift()
    assert.ok(next, '请求多于预期')
    return response(next)
  }
  return { api: load('catalog'), state }
}

test('双频道使用自己的 tab 及游标，延续推荐流去重并缓存首屏', async () => {
  const tab = {
    tab_type: 36,
    session_id: 'a',
    client_template: 2,
    cell_data: [{ cell_id_str: '32', show_type: 407, cell_data: [cell] }]
  }
  const next = { video_data: [{ series_id: '5432100001111222233', title: '春雨' }] }
  const { api, state } = mock(
    { data: { tab_item: [{ ...tab, tab_type: 39, cell_data: [] }, tab] } },
    { data: { cell_view: { cell_data: [cell, next] }, session_id: 'b', has_more: true, next_offset: 6 } },
    { data: { cell_view: { cell_data: [next, { video_data: { series_id: '901', title: '秋雨' } }] }, has_more: false } }
  )
  const page = await api.feed('漫剧')
  assert.deepEqual(plain(page.items.map(x => x.title)), ['桃花', '春雨'])
  assert.equal(api.snapshot('漫剧')[0].title, '桃花')
  assert.equal(api.snapshot('真人剧').length, 0)
  const after = await api.feed('漫剧', page.next)
  assert.deepEqual(plain(after.items.map(x => x.title)), ['秋雨'])
  assert.equal(after.next, null)
  const params = new URL(state.calls[2].url).searchParams
  assert.equal(params.get('session_id'), 'b')
  assert.equal(params.get('tab_type'), '36')
  assert.equal(params.get('offset'), '6')
})

test('剧集/演员榜使用用户 ID 而非演员 ID，下一页保持所选子榜和去重', async () => {
  const { api, state } = mock(
    { data: { cell_view: rankCell, has_more: true, next_offset: 8, session_id: 'abc' } },
    { data: { cell_view: rankCell, has_more: true, next_offset: 8, session_id: 'abc' } }
  )
  const page = await api.ranking('all', '')
  assert.equal(page.items[0].sourceId, sample.series_id)
  assert.equal(page.actors[0].id, actor.user_id)
  assert.equal(page.boards[0].name, '热门榜')
  const next = await api.ranking('all', '', page.next)
  assert.equal(next.next, null)
  assert.equal(next.items.length, 0)
  assert.equal(next.actors.length, 0)
  const params = new URL(state.calls[1].url).searchParams
  assert.equal(params.get('sub_selected_items'), 'hot')
  assert.equal(params.get('filter_ids'), sample.series_id)
})

test('上新按内容类型自动续拉补齐，保留预告预约、日历，拒绝无效日期', async () => {
  const { api, state } = mock(
    {
      data: {
        calendar_schema: { date_list: ['20261111', 'bad', '20261112'], default_date: '20261112' },
        subscribe_items: [{ is_online: true, subscribe_data: { ...sample, content_type: 1 } }],
        has_more: true,
        next_offset: 10,
        session_id: 'carry'
      }
    },
    {
      data: {
        subscribe_items: [
          {
            item_id: '1234',
            name: '漫剧预告',
            is_online: false,
            detail_schema: 'sslocal://detail?video_content_type=1004'
          },
          { is_online: true, subscribe_data: { ...sample, content_type: 1004 } }
        ],
        has_more: false
      }
    }
  )
  const page = await api.releases('', '漫剧')
  assert.deepEqual(plain(page.dates), ['20261111', '20261112'])
  assert.equal(page.items.length, 2)
  assert.equal(page.items[0].upcoming, true)
  assert.equal(page.items[1].upcoming, false)
  const params = new URL(state.calls[1].url).searchParams
  assert.equal(params.get('session_id'), 'carry')
  assert.equal(params.get('target_date'), '20261112')
  await assert.rejects(api.releases('20269999', '全部'), /日期/)
})

test('分类面板由接口生成并按受支持的多个维度提交，保留翻页过滤', async () => {
  const row = { type: 'gender', row_name: '受众', items: [option('1', '男生')] }
  const { api, state } = mock(
    { data: { selector_rows: [row, { ...row, type: 'other' }] } },
    { data: { video_data: [sample], next_offset: 18, has_more: true, session_id: 'continue' } },
    { data: { video_data: [], has_more: false } }
  )
  const rows = await api.filterPanel('short_play')
  assert.equal(rows.length, 1)
  assert.equal(rows[0].options[0].name, '男生')
  const options = { gender: '1', sort: 'online_time', other: 'bad' }
  const first = await api.filtered('short_play', options)
  await api.filtered('short_play', options, first.next)
  const body = JSON.parse(state.calls[2].options.body)
  assert.deepEqual(body.select_items.genre, ['short_play'])
  assert.deepEqual(body.select_items.sort, ['online_time'])
  assert.deepEqual(body.select_items.gender, ['1'])
  assert.ok(!('other' in body.select_items))
  assert.equal(body.filter_ids, sample.series_id)
})

test('搜索合并单条、多条和演员卡片，不混入讨论与书籍，热搜兼容嵌套 JSON', async () => {
  const { api, state } = mock(
    {
      search_tabs: [
        {
          tab_type: 11,
          has_more: false,
          data: [
            cell,
            {
              post_data: [{ title: '讨论', post_id: '121' }],
              book_data: [{ book_id: '65' }],
              celebrity_user_list: [{ user_id: actor.user_id, base_info: actor }]
            },
            { video_data: [{ video_detail: { video_detail_list: [{ series_id: '2345', series_title: '星光' }] } }] }
          ]
        }
      ]
    },
    { data: [{ lynx_data: JSON.stringify([{ cell_data: [{ cell_name: '漫剧热搜榜', video_data: [sample] }] }]) }] }
  )
  const hits = await api.find('桃花', 'AI 剧')
  assert.deepEqual(plain(hits.items.map(x => x.title)), ['桃花', '星光'])
  assert.equal(hits.actors[0].id, actor.user_id)
  assert.equal(new URL(state.calls[0].url).searchParams.get('selected_items'), 'content_type_ai_dynamic_comic')
  const hot = await api.hotSearch()
  assert.equal(hot[0].name, '漫剧热搜榜')
  assert.equal(hot[0].items[0].title, sample.title)
})

test('搜索接口不可用时按联想返回的真实内容类型筛选，不混入同名其他类型', async () => {
  const { api } = mock(
    { code: 1001 },
    {
      data: {
        query_result_v2: [
          { word_type_str: 'short_play_name', video_data: { ...sample, content_type: 1 } },
          { word_type_str: 'short_play_name', video_data: { ...sample, series_id: '2', content_type: 1004 } }
        ]
      }
    }
  )
  const hits = await api.find('桃花', '真人剧')
  assert.equal(hits.items.length, 1)
  assert.equal(hits.items[0].sourceId, sample.series_id)
  assert.ok(hits.warning)
})

test('演员页按设备返回的剧作入口分页，资料不可用仍能展示剧作', async () => {
  const { api, state } = mock(
    { data: { tabs: [{ name: '作品', tab_type: 23, sub_tabs: [{ name: '剧作', tab_type: 22 }] }] } },
    { code: 100107 },
    {
      data: {
        data_list: [
          { video: { video_id: sample.series_id, common: { title: sample.title }, expand: { episode_cnt: 8 } } }
        ],
        common_list_info: { cursor: 'more', has_more: true }
      }
    },
    { data: { data_list: [], common_list_info: { cursor: 'more', has_more: true } } }
  )
  const works = await api.actorPage(actor.user_id, actor.user_name)
  assert.equal(works.items[0].title, sample.title)
  assert.equal(works.profile.name, actor.user_name)
  const next = await api.actorPage(actor.user_id, actor.user_name, works.next)
  assert.equal(next.next, null)
  const body = JSON.parse(state.calls[3].options.body)
  assert.equal(body.sub_tab_type, 22)
  assert.equal(body.cursor, 'more')
  await assert.rejects(api.actorPage('../bad', '演员'), /无效/)
})
test(
  '可选联网检查：推荐、剧榜、演员与剧作、分类、日历、热搜联想和搜索',
  { skip: process.env.GUO_CATALOG_LIVE !== '1' },
  async () => {
    const { sdkRuntime, sdkFetch } = require('./sdk_runtime.cjs')
    const { load, state } = sdkRuntime()
    state.fetch = sdkFetch
    const api = load('catalog')
    const checks = {
      async 频道() {
        const sizes = []
        for (const name of ['推荐', '真人剧', '漫剧', 'AI 剧']) {
          const first = await api.feed(name)
          assert.ok(first.items.length && first.next)
          const next = await api.feed(name, first.next)
          assert.ok(next.items.length)
          assert.ok(!next.items.some(a => first.items.some(b => a.id === b.id)))
          sizes.push([name, first.items.length, next.items.length, first.warning || ''])
        }
        return sizes
      },
      async 榜单() {
        const page = await api.ranking('all', '')
        const actors = await api.ranking('ranklist_celebrity', '')
        assert.ok(page.items.length && actors.actors.length)
        const { id, name } = actors.actors[0]
        const works = await api.actorPage(id, name)
        assert.ok(works.items.length)
        return [page.items.length, actors.actors.length, works.items.length]
      },
      async 分类() {
        const filter = await api.filterPanel('short_play')
        const page = await api.filtered('short_play', { [filter[0].id]: filter[0].options[0].id })
        assert.ok(page.items.length)
        return [filter.length, page.items.length]
      },
      async 上新() {
        const page = await api.releases('', '全部')
        assert.ok(page.dates.length && page.items.length)
        const filtered = await api.releases(page.date, '漫剧')
        assert.ok(filtered.items.length)
        return [page.dates.length, page.items.length, filtered.items.length]
      },
      async 搜索() {
        const hot = await api.hotSearch()
        const words = await api.suggestions('反派')
        assert.ok(hot.length && words.length)
        const counts = {}
        for (const type of api.searchTabs) {
          const hits = await api.find(type === '演员' ? '张翅' : type === '影视剧' ? '爱情' : '重生', type)
          assert.ok(hits.next && !hits.warning, type + ' 搜索需要支持续页')
          counts[type] = type === '演员' ? hits.actors.length : hits.items.length
          assert.ok(counts[type] > 0)
          if (type === '全部') {
            const next = await api.find('重生', type, hits.next)
            assert.ok(next.items.length)
            assert.ok(next.items.every(x => !hits.items.some(y => y.id === x.id)))
          }
        }
        return [hot.map(x => x.name), words.length, counts]
      }
    }
    const errors = []
    for (const [name, check] of Object.entries(checks)) {
      try {
        console.log(name, JSON.stringify(await check()))
      } catch (error) {
        errors.push([name, error.message])
      }
    }
    assert.deepEqual(errors, [])
  }
)
test('双星按列交替输出、同剧不重复，后续页面保留首屏与简介', () => {
  const { load } = runtime()
  const { interleave, mergePage } = load('catalog')
  const drama = n => load('parse').parseDrama({ ...sample, series_id: String(n) })
  assert.deepEqual(plain(interleave([drama(1), drama(3)], [drama(1), drama(2), drama(4)]).map(x => x.sourceId)), [
    '1',
    '2',
    '3',
    '4'
  ])
  const next = mergePage(
    { items: [drama(1)], actors: [], profile: { id: '15', name: '张', note: '介绍' }, dates: ['20261211'] },
    { items: [drama(2)], actors: [], profile: { id: '15', name: '张' }, dates: [], next: null }
  )
  assert.deepEqual(plain(next.dates), ['20261211'])
  assert.equal(next.items.length, 2)
  assert.equal(next.profile.note, '介绍')
})

test('海报带 3:4 封面、热度及剧集详情入口', () => {
  const { load } = runtime()
  const item = { ...load('parse').parseDrama(sample), heatNote: '245万人追' }
  const node = load('components').PosterTile({ drama: item })
  assert.equal(node.props.destination.props.initial, item)
  const tree = JSON.stringify(node)
  assert.match(tree, /"value":0.75/)
  assert.match(tree, /245万人追/)
})
test('搜索优先使用本地 SDK，保持分类和游标，用户结果不进入剧集列表', async () => {
  const { load, state } = runtime()
  const calls = []
  load('sdk').sdkCall = async (method, args) => {
    calls.push([method, ...args])
    return {
      items: [{ id: '7012300189878787810', title: '星河', cover_url: 'https://img.example/test', episode_count: 20 }],
      has_more: true,
      cursor: '11'
    }
  }
  const api = load('catalog')
  const data = await api.find('星河', 'AI 剧')
  assert.equal(data.items[0].episodeCount, 20)
  assert.equal(data.items[0].cover, 'https://img.example/test')
  assert.equal(data.next.offset, 11)
  assert.equal(calls[0][2].filters[0], 'content_type_ai_dynamic_comic')
  const actor = await api.find('星河', '演员')
  assert.equal(actor.items.length, 0)
  assert.equal(actor.actors[0].name, '星河')
  assert.equal(calls[1][2].tab, '用户')
  assert.equal(state.calls.length, 0)
  load('sdk').sdkCall = async () => {
    throw new (load('sdk').SdkAccessError)('请在红果完成验证后再试')
  }
  await assert.rejects(api.find('星河', '全部'), /验证/)
  assert.equal(state.calls.length, 0)
})
function render() {
  const env = runtime()
  env.host.useRef = value => ({ current: value })
  return env
}

test('发现页展示榜单、分类、上新和双星入口，预告预约可撤销', () => {
  const { load } = render()
  const home = load('views/Discover').DiscoverView()
  const tree = JSON.stringify(home)
  for (const name of ['榜单', '分类', '上新', '双星', 'AI 剧']) assert.ok(tree.includes(name), name)
  const drama = load('parse').parseDrama({ ...sample, episode_cnt: 0 })
  const item = { ...drama, upcoming: true }
  const { ReleaseRow } = load('views/CatalogBrowse')
  const button = reserved => ReleaseRow({ item, reserved }).children.at(-1)
  button(false).props.action()
  assert.equal(load('store').library().reservations[0].drama.id, item.id)
  button(true).props.action()
  assert.equal(load('store').library().reservations.length, 0)
})

test('切走频道时中止请求，迟到的数据不回写到当前结果', async () => {
  const { load, state } = render()
  let complete, signal
  load('views/CatalogPage').usePage('真人剧', (_, s) => {
    signal = s
    return new Promise(resolve => {
      complete = resolve
    })
  })
  const cleanup = state.effects.shift()()
  cleanup()
  assert.ok(signal.aborted)
  complete({ items: [sample], actors: [], next: null })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(state.values[0].items.length, 0)
})

test('搜索中的官网链接直接打开，不发起关键词搜索也不写历史', async () => {
  const { load, state } = render()
  let url = ''
  load('binge').openLink = async value => {
    url = value
    return true
  }
  const root = load('views/Search').SearchView()
  const read = node =>
    node && typeof node === 'object' ? [node, ...(node.children || []).flat(Infinity).flatMap(read)] : []
  const input = read(root).find(x => x.props?.submitLabel === 'search')
  assert.ok(input.props.title.includes('链接'))
  const value = 'https://hongguoduanju.com/detail?series_id=1234567'
  input.props.onChanged(value)
  input.props.onSubmit()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(url, value)
  assert.equal(state.calls.length, 0)
  assert.equal(load('store').library().recentSearches.length, 0)
})
test('明日预告使用 1007 和 1002 时分别列在漫剧、真人剧，分类标签可作兜底', async () => {
  const data = {
    subscribe_items: [
      {
        item_id: '1234',
        name: '漫剧预告',
        is_online: false,
        detail_schema: 'sslocal://detail?video_content_type=1007'
      },
      {
        item_id: '1235',
        name: '真人预告',
        is_online: false,
        detail_schema: 'sslocal://detail?video_content_type=1002'
      },
      { item_id: '1236', name: '动画预告', is_online: false, categories: ['动态漫'] }
    ]
  }
  const { api } = mock({ data }, { data })
  const a = await api.releases('20261215', '漫剧')
  const b = await api.releases('20261215', '真人剧')
  assert.deepEqual(plain(a.items.map(x => x.sourceId)), ['1234', '1236'])
  assert.deepEqual(plain(b.items.map(x => x.sourceId)), ['1235'])
})

test('演员搜索回退时不把剧集游标当作演员剧作游标消费', async () => {
  const { load } = runtime()
  load('sdk').sdkCall = async (method, args) =>
    args[1].tab === '用户'
      ? { items: [{ id: '33221', title: '其他人' }] }
      : { items: [{ id: '55667', title: '作品' }], cursor: '6', has_more: true }
  const data = await load('catalog').actorPage('', '同名')
  assert.equal(data.items.length, 1)
  assert.equal(data.next, null)
})
