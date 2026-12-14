import {
  AbortController,
  Button,
  HStack,
  Image,
  LazyVStack,
  NavigationLink,
  ScrollView,
  Spacer,
  Text,
  TextField,
  VStack,
  useEffect,
  useRef,
  useState
} from 'scripting'
import { openLink } from '../binge'
import { find, hotSearch, searchTabs, suggestions, type Board, type PosterItem, type SearchType } from '../catalog'
import { DramaRow, Loading, Notice, perform } from '../components'
import { errorMessage } from '../parse'
import { clearSearches, rememberSearch, useLibrary } from '../store'
import { theme } from '../theme'
import { ActorLink } from './CatalogActor'
import { Choices, Footer, usePage } from './CatalogPage'
import { DetailView } from './Detail'

const tabs = searchTabs.map(x => ({ id: x, name: x }))

export function SearchView() {
  const [query, setQuery] = useState('')
  const draft = useRef('')
  const [submitted, setSubmitted] = useState('')
  const [words, setWords] = useState<string[]>([])
  const [type, setType] = useState<SearchType>('全部')
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const state = usePage(submitted && JSON.stringify([submitted, type, revision]), (next, signal) =>
    find(submitted, type, next, signal)
  )

  useEffect(() => {
    setWords([])
    if (submitted || !query.trim() || query.includes('://')) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      suggestions(query, controller.signal)
        .then(items => {
          if (!controller.signal.aborted) setWords(items)
        })
        .catch(() => {})
    }, 300)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [query, submitted])

  function edit(value: string) {
    draft.current = value
    setError('')
    setQuery(value)
    setSubmitted('')
  }

  async function submit(value: string) {
    const term = value.normalize('NFKC').trim()
    if (!term) return
    try {
      if (await openLink(term)) return
      if (Array.from(term).length > 80) throw new Error('搜索词最多 80 个字')
      if (term.includes('://')) throw new Error('请粘贴红果剧集或分集链接')
      setError('')
      setWords([])
      draft.current = term
      setQuery(term)
      setType('全部')
      setRevision(n => n + 1)
      setSubmitted(term)
      void perform(() => rememberSearch(term))
    } catch (e) {
      setError(errorMessage(e))
    }
  }

  return (
    <ScrollView navigationTitle="搜索" background={theme.background}>
      <LazyVStack spacing={16} padding={{ top: 10, bottom: 24 }}>
        <HStack spacing={12} padding={{ horizontal: 16 }}>
          <HStack spacing={8} padding={12} background={theme.card} clipShape={{ type: 'rect', cornerRadius: 12 }}>
            <Image systemName="magnifyingglass" foregroundStyle={theme.secondary} />
            <TextField
              title="剧名、演员或红果链接"
              value={query}
              onChanged={edit}
              onSubmit={() => void submit(draft.current)}
              submitLabel="search"
              textInputAutocapitalization="never"
              autocorrectionDisabled
            />
            {query ? (
              <Button title="清空" systemImage="xmark.circle.fill" labelStyle="iconOnly" action={() => edit('')} />
            ) : null}
          </HStack>
          <Button title="搜索" disabled={!query.trim()} action={() => void submit(query)} />
        </HStack>
        {error ? <Notice message={error} /> : null}
        {submitted ? <Choices items={tabs} value={type} onChange={value => setType(value as SearchType)} /> : null}
        {submitted ? (
          <LazyVStack spacing={14} padding={{ horizontal: 16 }}>
            {state.data.warning ? (
              <Text font="caption" foregroundStyle={theme.secondary}>
                {state.data.warning}
              </Text>
            ) : null}
            {state.data.actors.map(person => (
              <ActorLink key={person.id || person.name} person={person} />
            ))}
            {state.data.items.map(item => (
              <Result key={item.id} item={item} />
            ))}
            <Footer state={state} />
          </LazyVStack>
        ) : !query.trim() ? (
          <Suggestions select={term => void submit(term)} />
        ) : (
          <VStack spacing={14} padding={{ horizontal: 16 }}>
            {words.map(word => (
              <Word key={word} title={word} select={() => void submit(word)} />
            ))}
          </VStack>
        )}
      </LazyVStack>
    </ScrollView>
  )
}

function Word({ title, select }: { title: string; select: () => void }) {
  return (
    <Button buttonStyle="plain" action={select}>
      <HStack padding={{ vertical: 4 }}>
        <Text lineLimit={1}>{title}</Text>
        <Spacer />
        <Image systemName="arrow.up.left" font="caption" foregroundStyle={theme.secondary} />
      </HStack>
    </Button>
  )
}

function Result({ item }: { item: PosterItem }) {
  return (
    <NavigationLink destination={<DetailView initial={item} />} buttonStyle="plain">
      <DramaRow drama={item} subtitle={item.heatNote} />
    </NavigationLink>
  )
}

function Suggestions({ select }: { select: (term: string) => void }) {
  const { recentSearches } = useLibrary()
  const [boards, setBoards] = useState<Board[]>([])
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const board = boards.find(x => x.name === name) || boards[0]
  useEffect(() => {
    const controller = new AbortController()
    setError('')
    hotSearch(controller.signal)
      .then(data => {
        if (!controller.signal.aborted) setBoards(data)
      })
      .catch(e => {
        if (!controller.signal.aborted) setError(errorMessage(e))
      })
    return () => controller.abort()
  }, [revision])
  return (
    <VStack spacing={16}>
      {recentSearches.length ? (
        <VStack spacing={10}>
          <HStack padding={{ horizontal: 16 }}>
            <Text font="headline">最近搜索</Text>
            <Spacer />
            <Button
              title="清空搜索"
              systemImage="trash"
              labelStyle="iconOnly"
              action={() => void perform(clearSearches)}
            />
          </HStack>
          <Choices value="" items={recentSearches.map(x => ({ id: x, name: x }))} onChange={select} />
        </VStack>
      ) : null}
      {error ? (
        <Notice message={error} retry={() => setRevision(v => v + 1)} />
      ) : !board ? (
        <Loading title="正在加载热搜…" />
      ) : (
        <VStack spacing={14}>
          <Choices items={boards.map(x => ({ id: x.name, name: x.name }))} value={board.name} onChange={setName} />
          <LazyVStack spacing={10} padding={{ horizontal: 16 }}>
            {board.items.map((item, i) => (
              <HStack key={item.id}>
                <Text font="headline" foregroundStyle={i < 3 ? theme.accent : theme.secondary} frame={{ width: 28 }}>
                  {i + 1}
                </Text>
                <Result item={item} />
              </HStack>
            ))}
            {board.topics.map(topic => (
              <Word key={topic} title={topic} select={() => select(topic)} />
            ))}
          </LazyVStack>
        </VStack>
      )}
    </VStack>
  )
}
