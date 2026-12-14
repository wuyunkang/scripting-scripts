import {
  AbortController,
  Button,
  HStack,
  LazyVStack,
  Menu,
  NavigationLink,
  Picker,
  ScrollView,
  Text,
  VStack,
  useEffect,
  useState
} from 'scripting'
import { filterPanel, filtered, ranking, releases, type Kind, type PosterItem } from '../catalog'
import { DramaGrid, DramaRow, Notice, perform } from '../components'
import { hongguo } from '../hongguo'
import { errorMessage } from '../parse'
import { reserve, useLibrary } from '../store'
import { theme } from '../theme'
import { ActorLink } from './CatalogActor'
import { Choices, Footer, usePage } from './CatalogPage'
import { DetailView } from './Detail'

const dramaRanks = [
  { id: 'all', name: '全部' },
  { id: 'human', name: '真人剧' },
  { id: 'comic_series_rank', name: '漫剧' },
  { id: 'ai_playlet', name: 'AI 剧' },
  { id: 'series_album', name: '系列剧' }
]
const actorRank = 'ranklist_celebrity'

export function RankingView() {
  const [content, setContent] = useState('all')
  const [board, setBoard] = useState('')
  const [tabs, setTabs] = useState(dramaRanks)
  const state = usePage(content + ':' + board, (cursor, signal) => ranking(content, board, cursor, signal))
  const { contents, boards, items, actors } = state.data
  useEffect(() => {
    const series = contents?.filter(x => x.id !== actorRank)
    if (series?.length) setTabs(series)
  }, [contents])
  return (
    <ScrollView navigationTitle="榜单" background={theme.background}>
      <LazyVStack spacing={14} padding={{ vertical: 12 }}>
        <Choices
          items={[...tabs, { id: actorRank, name: '演员' }]}
          value={content}
          onChange={id => {
            setContent(id)
            setBoard('')
          }}
        />
        {boards?.length ? (
          <Choices
            items={boards}
            value={board || boards.find(x => x.selected)?.id || boards[0].id}
            onChange={setBoard}
          />
        ) : null}
        {items.map((item, index) => (
          <HStack key={item.id} spacing={12} padding={{ horizontal: 16 }}>
            <RankNumber index={index} />
            <NavigationLink destination={<DetailView initial={item} />} buttonStyle="plain">
              <DramaRow drama={item} subtitle={item.heatNote} />
            </NavigationLink>
          </HStack>
        ))}
        {actors.map((person, index) => (
          <HStack key={person.id} spacing={12} padding={{ horizontal: 16 }}>
            <RankNumber index={index} />
            <ActorLink person={person} />
          </HStack>
        ))}
        <Footer state={state} />
      </LazyVStack>
    </ScrollView>
  )
}

function RankNumber({ index }: { index: number }) {
  return (
    <Text
      font="headline"
      fontWeight="bold"
      frame={{ width: 30 }}
      foregroundStyle={index < 3 ? theme.accent : theme.secondary}
    >
      {index + 1}
    </Text>
  )
}

export function FilterView() {
  const [genre, setGenre] = useState('short_play')
  const [selection, setSelection] = useState<Record<string, string>>({})
  const [fields, setFields] = useState<Awaited<ReturnType<typeof filterPanel>>>([])
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const state = usePage(genre + JSON.stringify(selection), (cursor, signal) =>
    filtered(genre, selection, cursor, signal)
  )
  useEffect(() => {
    const controller = new AbortController()
    setError('')
    setFields([])
    filterPanel(genre, controller.signal)
      .then(rows => {
        if (!controller.signal.aborted) setFields(rows)
      })
      .catch(e => {
        if (!controller.signal.aborted) setError(errorMessage(e))
      })
    return () => controller.abort()
  }, [genre, revision])
  return (
    <ScrollView navigationTitle="分类" background={theme.background}>
      <VStack spacing={14} padding={{ vertical: 12 }}>
        <Picker
          title="剧种"
          value={genre}
          onChanged={(value: string) => {
            setSelection({})
            setGenre(value)
          }}
          pickerStyle="segmented"
          padding={{ horizontal: 16 }}
        >
          {hongguo.categories.map(c => (
            <Text key={c.id} tag={c.id}>
              {c.title}
            </Text>
          ))}
        </Picker>
        {error ? <Notice message={error} retry={() => setRevision(v => v + 1)} /> : null}
        {fields.length ? (
          <ScrollView axes="horizontal" scrollIndicator="hidden">
            <HStack spacing={12} padding={{ horizontal: 16 }}>
              {Object.values(selection).some(Boolean) ? (
                <Button
                  title="重置"
                  systemImage="arrow.counterclockwise"
                  labelStyle="iconOnly"
                  action={() => setSelection({})}
                />
              ) : null}
              {fields.map(field => {
                const value = selection[field.id]
                const current = field.options.find(x => x.id === value)
                const select = (id: string) => setSelection(old => ({ ...old, [field.id]: id }))
                return (
                  <Menu
                    key={field.id}
                    title={current?.name || field.name}
                    systemImage="chevron.down"
                    foregroundStyle={current ? theme.accent : theme.text}
                    font="subheadline"
                  >
                    <Button title={'全部' + field.name} action={() => select('')} />
                    {field.options.map(option => (
                      <Button
                        key={option.id}
                        title={option.name}
                        systemImage={value === option.id ? 'checkmark' : undefined}
                        action={() => select(option.id)}
                      />
                    ))}
                  </Menu>
                )
              })}
            </HStack>
          </ScrollView>
        ) : null}
        <DramaGrid items={state.data.items} />
        <Footer state={state} />
      </VStack>
    </ScrollView>
  )
}

const kinds: Kind[] = ['全部', '真人剧', '漫剧']

export function ReleaseView() {
  const [date, setDate] = useState('')
  const [kind, setKind] = useState<Kind>('全部')
  const [today, setToday] = useState('')
  const [dates, setDates] = useState<string[]>([])
  const { reservations } = useLibrary()
  const state = usePage(date + kind, (cursor, signal) => releases(date, kind, cursor, signal))
  useEffect(() => {
    if (!today && state.data.date) setToday(state.data.date)
    if (state.data.dates?.length) setDates(state.data.dates)
  }, [state.data])
  const days = dates.map(id => ({ id, name: id === today ? '今天' : Number(id.slice(4, 6)) + '/' + id.slice(6) }))
  return (
    <ScrollView navigationTitle="上新" background={theme.background}>
      <LazyVStack spacing={12} padding={{ vertical: 12 }}>
        {days.length ? <Choices items={days} value={date || today} onChange={setDate} /> : null}
        <Picker
          title="剧种"
          value={kind}
          onChanged={(value: string) => setKind(value as Kind)}
          pickerStyle="segmented"
          padding={{ horizontal: 16 }}
        >
          {kinds.map(x => (
            <Text key={x} tag={x}>
              {x}
            </Text>
          ))}
        </Picker>
        {state.data.items.map(item => (
          <VStack key={item.id} padding={{ horizontal: 16 }}>
            <ReleaseRow item={item} reserved={reservations.some(x => x.drama.id === item.id)} />
          </VStack>
        ))}
        <Footer state={state} />
      </LazyVStack>
    </ScrollView>
  )
}

export function ReleaseRow({ item, reserved }: { item: PosterItem; reserved: boolean }) {
  const row = <DramaRow drama={item} subtitle={item.heatNote} />
  if (!item.upcoming)
    return (
      <NavigationLink destination={<DetailView initial={item} />} buttonStyle="plain">
        {row}
      </NavigationLink>
    )
  return (
    <HStack>
      {row}
      <Button
        title={reserved ? '已预约' : '预约'}
        buttonStyle={reserved ? 'bordered' : 'borderedProminent'}
        action={() => void perform(() => reserve(item, !reserved))}
      />
    </HStack>
  )
}
