import {
  AbortController,
  Button,
  HStack,
  ScrollView,
  ScrollViewReader,
  Text,
  useEffect,
  useRef,
  useState
} from 'scripting'
import type { AbortSignal } from 'scripting'
import { mergePage, type Page, type PosterItem } from '../catalog'
import { Loading, Notice } from '../components'
import { errorMessage } from '../parse'
import { theme } from '../theme'

// 请求生命周期只属于当前频道。刷新失败保留现有结果，重试续页时保留原游标。
export function usePage(
  key: string,
  fetchPage: (next: Page['next'], signal: AbortSignal) => Promise<Page>,
  cached?: () => PosterItem[]
) {
  const empty = (): Page => ({ items: cached?.() || [], next: null, actors: [] })
  const [data, setData] = useState<Page>(empty)
  const [loading, setLoading] = useState(!!key)
  const [error, setError] = useState('')
  const active = useRef<AbortController | null>(null)
  const failed = useRef<Page['next']>(null)
  async function load(cursor: Page['next']) {
    if (!key || active.current) return
    const controller = new AbortController()
    active.current = controller
    setLoading(true)
    setError('')
    try {
      const page = await fetchPage(cursor, controller.signal)
      if (controller.signal.aborted) return
      setData(old => (cursor ? mergePage(old, page) : page))
      return page
    } catch (e) {
      if (!controller.signal.aborted) {
        failed.current = cursor
        setError(errorMessage(e))
      }
    } finally {
      if (!controller.signal.aborted) {
        active.current = null
        setLoading(false)
      }
    }
  }
  useEffect(() => {
    setData(empty())
    setError('')
    setLoading(!!key)
    if (key) void load(null)
    return () => {
      active.current?.abort()
      active.current = null
    }
  }, [key])
  return {
    data,
    loading,
    error,
    refresh: () => load(null),
    retry: () => load(failed.current),
    more: () => (data.next ? load(data.next) : undefined)
  }
}
export type State = ReturnType<typeof usePage>

export function Footer({ state }: { state: State }) {
  if (state.error) return <Notice message={state.error} retry={() => void state.retry()} />
  if (state.loading) return <Loading />
  if (state.data.next)
    return (
      <Button
        title="加载更多"
        buttonStyle="bordered"
        action={() => void state.more()}
        frame={{ maxWidth: 'infinity' }}
      />
    )
  if (!state.data.items.length && !state.data.actors.length) return <Notice message="暂无结果" />
  return null
}

export function Choices({
  items,
  value,
  onChange
}: {
  items: { id: string; name: string }[]
  value: string
  onChange: (id: string) => void
}) {
  return (
    <ScrollViewReader>
      {proxy => (
        <ScrollView
          axes="horizontal"
          scrollIndicator="hidden"
          onAppear={() => {
            if (value) proxy.scrollTo(value, 'center')
          }}
        >
          <HStack spacing={8} padding={{ horizontal: 16 }}>
            {items.map(x => (
              <Button
                key={x.id}
                buttonStyle="plain"
                action={() => {
                  onChange(x.id)
                  proxy.scrollTo(x.id, 'center')
                }}
              >
                <Text
                  font="subheadline"
                  fontWeight={value === x.id ? 'bold' : 'regular'}
                  foregroundStyle={value === x.id ? 'white' : theme.text}
                  padding={{ vertical: 8, horizontal: 14 }}
                  background={value === x.id ? theme.accent : theme.card}
                  clipShape="capsule"
                >
                  {x.name}
                </Text>
              </Button>
            ))}
          </HStack>
        </ScrollView>
      )}
    </ScrollViewReader>
  )
}
