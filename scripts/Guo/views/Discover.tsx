import {
  AbortController,
  Button,
  HStack,
  Image,
  NavigationLink,
  ScrollView,
  Spacer,
  Text,
  VStack,
  useEffect,
  useState
} from 'scripting'
import { feed, interleave, snapshot, type Channel, type PosterItem } from '../catalog'
import { DramaGrid, Loading, Notice, PosterTile } from '../components'
import { seriesBatch } from '../extras_api'
import { binge } from '../binge'
import { shortcut } from '../shortcuts'
import { useLibrary } from '../store'
import { theme } from '../theme'
import { FilterView, RankingView, ReleaseView } from './CatalogBrowse'
import { Choices, Footer, usePage } from './CatalogPage'

const channels = ['双星', '推荐', '真人剧', '漫剧', 'AI 剧', '追剧'] as const
type Mode = (typeof channels)[number]
const tabItems = channels.map(name => ({ id: name, name }))
const count = 4

export function DiscoverView() {
  const [mode, setMode] = useState<Mode>('双星')
  return (
    <ScrollView navigationTitle="红果鉴" navigationBarTitleDisplayMode="inline" background={theme.background}>
      <VStack spacing={16} padding={{ top: 10, bottom: 28 }}>
        <HStack spacing={10} padding={{ horizontal: 16 }}>
          {[
            { title: '榜单', symbol: 'chart.bar.fill', destination: <RankingView /> },
            { title: '分类', symbol: 'square.grid.2x2.fill', destination: <FilterView /> },
            { title: '上新', symbol: 'calendar', destination: <ReleaseView /> }
          ].map(entry => (
            <NavigationLink key={entry.title} destination={entry.destination} buttonStyle="plain">
              <HStack
                spacing={6}
                padding={{ vertical: 12 }}
                frame={{ maxWidth: 'infinity' }}
                background={theme.card}
                clipShape={{ type: 'rect', cornerRadius: 14 }}
              >
                <Image systemName={entry.symbol} foregroundStyle={theme.accent} />
                <Text font="subheadline" fontWeight="semibold">
                  {entry.title}
                </Text>
              </HStack>
            </NavigationLink>
          ))}
        </HStack>
        <Choices items={tabItems} value={mode} onChange={id => setMode(id as Mode)} />
        {mode === '双星' ? (
          <Orbit focus={setMode} />
        ) : mode === '追剧' ? (
          <Following />
        ) : (
          <ChannelGrid key={mode} name={mode} />
        )}
      </VStack>
    </ScrollView>
  )
}

function useChannel(name: Channel) {
  return usePage(
    name,
    (cursor, signal) => feed(name, cursor, signal),
    () => snapshot(name)
  )
}

// 首屏和可见的新页先显示封面，再异步补齐热度。失败不阻塞浏览。
function useHeat(items: PosterItem[]) {
  const [heat, setHeat] = useState<Record<string, string>>({})
  const key = items.map(x => x.id).join(',')
  useEffect(() => {
    const ids = items.filter(x => !heat[x.id]).map(x => x.sourceId)
    if (!ids.length) return
    const ctrl = new AbortController()
    async function fill() {
      for (let i = 0; i < ids.length; i += 10) {
        const group = await seriesBatch(ids.slice(i, i + 10), ctrl.signal)
        if (ctrl.signal.aborted) return
        const notes: Record<string, string> = {}
        for (const { drama, extras } of group) {
          if (extras.heat > 0)
            notes[drama.id] = (extras.heat >= 10000 ? (extras.heat / 10000).toFixed(1) + '万' : extras.heat) + '热度'
        }
        setHeat(old => ({ ...old, ...notes }))
      }
    }
    void fill().catch(() => {})
    return () => ctrl.abort()
  }, [key])
  return items.map(x => (heat[x.id] ? { ...x, heatNote: heat[x.id] } : x))
}

function useWing(name: '真人剧' | '漫剧') {
  const state = useChannel(name)
  const [start, setStart] = useState(0)
  const items = state.data.items.slice(start, start + count)
  const hasMore = start + count < state.data.items.length || !!state.data.next
  async function advance() {
    const nextStart = start + items.length
    if (nextStart + count > state.data.items.length && state.data.next) {
      const page = await state.more()
      if (page?.items.length || nextStart < state.data.items.length) setStart(nextStart)
    } else if (nextStart < state.data.items.length) setStart(nextStart)
  }
  function refresh() {
    setStart(0)
    void state.refresh()
  }
  return { state, items, hasMore, advance, refresh }
}

function Orbit({ focus }: { focus: (mode: Mode) => void }) {
  const real = useWing('真人剧')
  const comic = useWing('漫剧')
  const items = useHeat(interleave(real.items, comic.items))
  const loading = real.state.loading || comic.state.loading
  const hasMore = real.hasMore || comic.hasMore
  const wings = [real, comic]
  return (
    <VStack
      spacing={12}
      padding={{ horizontal: 16 }}
      toolbar={{
        topBarTrailing: (
          <HStack spacing={14}>
            <Button
              title="刷剧"
              systemImage="play.fill"
              keyboardShortcut={shortcut('change')}
              action={() => void binge(items)}
              disabled={!items.length}
            />
            <Button
              title={hasMore ? '换一批' : '刷新'}
              systemImage="arrow.triangle.2.circlepath"
              disabled={loading}
              action={() =>
                wings.forEach(x => {
                  if (hasMore) void x.advance()
                  else x.refresh()
                })
              }
            />
          </HStack>
        )
      }}
    >
      <HStack spacing={12} alignment="top">
        {(['真人剧', '漫剧'] as const).map((name, i) => {
          const wing = wings[i]
          const visible = items.filter(x => real.items.some(y => y.id === x.id) === (i === 0))
          return (
            <VStack key={name} spacing={14} frame={{ maxWidth: 'infinity' }}>
              <Button buttonStyle="plain" action={() => focus(name)}>
                <HStack spacing={5}>
                  <Image systemName={i ? 'sparkles' : 'film.fill'} foregroundStyle={i ? '#8061d0' : theme.accent} />
                  <Text font="headline">{name}</Text>
                  <Image systemName="chevron.right" font="caption2" foregroundStyle={theme.secondary} />
                  <Spacer />
                </HStack>
              </Button>
              {visible.map(drama => (
                <PosterTile key={drama.id} drama={drama} />
              ))}
              {wing.state.loading && !visible.length ? <Loading title="加载中" /> : null}
              {wing.state.error ? <Notice message={wing.state.error} retry={() => void wing.state.retry()} /> : null}
            </VStack>
          )
        })}
      </HStack>
    </VStack>
  )
}

function ChannelGrid({ name }: { name: Channel }) {
  const state = useChannel(name)
  const items = useHeat(state.data.items)
  return (
    <VStack spacing={14}>
      <HStack spacing={18} padding={{ horizontal: 16 }}>
        <Button
          title="刷剧"
          systemImage="play.fill"
          keyboardShortcut={shortcut('change')}
          action={() => void binge(items)}
          disabled={!items.length}
        />
        <Spacer />
        <Button
          title="刷新"
          systemImage="arrow.clockwise"
          action={() => void state.refresh()}
          disabled={state.loading}
        />
      </HStack>
      {state.data.warning ? <Notice message={state.data.warning} /> : null}
      <DramaGrid items={items} />
      <Footer state={state} />
    </VStack>
  )
}

function Following() {
  const { follows } = useLibrary()
  const items = follows.map(x => x.drama)
  if (!items.length) return <Notice message="还没有追剧" />
  return <DramaGrid items={items} />
}
