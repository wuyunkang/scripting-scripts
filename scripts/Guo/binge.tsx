import {
  AbortController,
  Button,
  HStack,
  Menu,
  Navigation,
  NavigationStack,
  Picker,
  Spacer,
  Text,
  VStack,
  useEffect,
  useRef,
  useState
} from 'scripting'
import type { Drama } from './types'
import { BingeQueue, parseLink, type LoadPage } from './queue'
import { hongguo } from './hongguo'
import { DetailView } from './views/Detail'
import type { DisplayMode, ScreenMode } from './views/Player'
import { Loading, Notice, perform } from './components'
import { errorMessage } from './parse'
import { theme } from './theme'
import { shortcut } from './shortcuts'

function Session({
  seed,
  start,
  scope,
  display
}: {
  seed: Drama[]
  start: number
  scope: string
  display: DisplayMode
}) {
  const [queue] = useState(() => new BingeQueue(seed, start))
  const [current, setCurrent] = useState(queue.current)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [byEpisode, setByEpisode] = useState(() => Storage.get<boolean>('guo.swipe.episode') || false)
  const [request] = useState(() => new AbortController())
  const controls = useRef<((step: number) => boolean) | null>(null)
  const [bind] = useState(() => (fn: typeof controls.current) => {
    controls.current = fn
  })
  const [load] = useState<LoadPage>(() => {
    const category = hongguo.categories.find(c => c.id === scope)
    if (category) return (cursor: Parameters<LoadPage>[0]) => hongguo.catalog(category, cursor, request.signal)
    // 两翼各自维护站源游标，某一翼暂时不可用时另一翼仍能继续浏览。
    const channels = hongguo.categories.filter(c => ['short_play', 'comic_series'].includes(c.id))
    const cursors = new Map<string, Parameters<LoadPage>[0]>()
    return async () => {
      const active = channels.filter(c => cursors.get(c.id) !== null)
      const result = await Promise.allSettled(
        active.map(c => hongguo.catalog(c, cursors.get(c.id) || null, request.signal))
      )
      const items: Drama[] = []
      const pages = result.map((r, i) => {
        if (r.status !== 'fulfilled') return []
        cursors.set(active[i].id, r.value.next)
        return r.value.items
      })
      if (result.every(r => r.status === 'rejected')) throw new Error('剧集加载失败，请重试')
      for (let i = 0; i < Math.max(...pages.map(p => p.length)); i++) {
        for (const page of pages) if (page[i]) items.push(page[i])
      }
      const next = [...cursors.values()].find(c => !!c) || null
      return { items, next }
    }
  })
  async function step(direction: number, forceDrama = false) {
    if (request.signal.aborted || loading) return
    if (!forceDrama && byEpisode && controls.current?.(direction)) return
    setLoading(true)
    setError('')
    try {
      const value = await queue.step(direction, load)
      if (!request.signal.aborted) setCurrent(value)
    } catch (e) {
      if (!request.signal.aborted) setError(errorMessage(e))
    } finally {
      if (!request.signal.aborted) setLoading(false)
    }
  }
  useEffect(() => {
    if (!current) void step(1)
    return () => request.abort()
  }, [])
  return (
    <VStack spacing={0} frame={{ maxWidth: 'infinity', maxHeight: 'infinity' }}>
      {loading ? <Loading title="正在找剧…" /> : null}
      {error ? <Notice message={error} retry={() => void step(1, true)} /> : null}
      {current ? (
        <DetailView
          key={current.id}
          initial={current}
          compact
          display={display}
          autoPlay
          bindControls={bind}
          onSwipe={d => void step(d)}
        />
      ) : (
        <Spacer />
      )}
      <HStack
        padding={display.mode === 'inline' ? { horizontal: 16, vertical: 10 } : 0}
        spacing={14}
        background={theme.card}
        frame={display.mode === 'inline' ? undefined : { height: 0 }}
        opacity={display.mode === 'inline' ? 1 : 0}
        accessibilityHidden={display.mode !== 'inline'}
        allowsHitTesting={display.mode === 'inline'}
      >
        <Button
          title="上一个"
          labelStyle="iconOnly"
          systemImage="chevron.up"
          disabled={loading || (!byEpisode && !queue.hasPrevious)}
          action={() => void step(-1)}
        />
        <Picker
          title="滑动切换"
          pickerStyle="segmented"
          value={byEpisode ? 1 : 0}
          onChanged={(i: number) => {
            setByEpisode(i === 1)
            Storage.set('guo.swipe.episode', i === 1)
          }}
        >
          <Text tag={0}>换剧</Text>
          <Text tag={1}>换集</Text>
        </Picker>
        <Button
          title="下一个"
          labelStyle="iconOnly"
          systemImage="chevron.down"
          disabled={loading}
          action={() => void step(1)}
        />
        <Button
          title="换一部"
          labelStyle="iconOnly"
          systemImage="shuffle"
          disabled={loading}
          keyboardShortcut={shortcut('change')}
          action={() => void step(1, true)}
        />
      </HStack>
    </VStack>
  )
}

export function BingeView({ seed, start, close }: { seed: Drama[]; start: number; close?: () => void }) {
  const dismiss = Navigation.useDismiss()
  const [scope, setScope] = useState('all')
  const [mode, setMode] = useState<ScreenMode>('inline')
  const scopes = [{ id: 'all', title: '全部' }, ...hongguo.categories]
  return (
    <VStack spacing={0} tint={theme.accent} background={mode === 'inline' ? theme.background : 'black'}>
      {mode === 'inline' ? (
        <HStack padding={{ horizontal: 16, vertical: 8 }}>
          <Button title="关闭刷剧" labelStyle="iconOnly" systemImage="xmark" action={close || dismiss} />
          <Spacer />
          <Text font="headline">刷剧</Text>
          <Spacer />
          <Menu title={scopes.find(c => c.id === scope)?.title || '全部'} systemImage="slider.horizontal.3">
            {scopes.map(c => (
              <Button key={c.id} title={c.title} action={() => setScope(c.id)} />
            ))}
          </Menu>
        </HStack>
      ) : null}
      <Session key={scope} seed={scope === 'all' ? seed : []} start={start} scope={scope} display={{ mode, setMode }} />
    </VStack>
  )
}

export function binge(items: Drama[] = [], start = 0) {
  return perform(() =>
    Navigation.present({
      element: (
        <NavigationStack>
          <BingeView seed={items} start={start} />
        </NavigationStack>
      ),
      modalPresentationStyle: 'fullScreen'
    })
  )
}
export async function openLink(value: string) {
  const link = parseLink(value)
  if (!link) return false
  await Navigation.present({
    element: (
      <NavigationStack tint={theme.accent}>
        <DetailView initial={link.drama} startEpisodeId={link.episode} autoPlay={!!link.episode} />
      </NavigationStack>
    )
  })
  return true
}
