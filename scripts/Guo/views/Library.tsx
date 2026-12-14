import {
  AbortController,
  Button,
  HStack,
  List,
  Menu,
  NavigationLink,
  Picker,
  Section,
  Text,
  TextField,
  useEffect,
  useState
} from 'scripting'
import type { WatchStatus } from '../types'
import { DramaRow, Loading, Notice, perform } from '../components'
import {
  clearFinishedReservations,
  finishedReservations,
  isFinished,
  library,
  removeHistory,
  reserve,
  setFollow,
  statusNames,
  timeLabel,
  updateMetadata,
  useLibrary
} from '../store'
import { resolveHistory, seriesBatch } from '../extras_api'
import { authenticated, currentAccount } from '../account'
import { upload } from '../cloud'
import { errorMessage } from '../parse'
import { DetailView } from './Detail'

export function LibraryView({ reservationsFirst = false }: { reservationsFirst?: boolean } = {}) {
  const state = useLibrary()
  const [mode, setMode] = useState(reservationsFirst ? 'reservations' : 'follows')
  const [filter, setFilter] = useState('all')
  const [query, setQuery] = useState('')
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const [uploading, setUploading] = useState(false)
  const account = mode === 'history' ? currentAccount() : null
  const matches = (title: string) => title.toLowerCase().includes(query.trim().toLowerCase())
  const follows = state.follows.filter(
    item =>
      matches(item.drama.title) &&
      (filter === 'all' || item.status === filter || (filter === 'incomplete' && item.status !== 'finished'))
  )
  const history = state.history.filter(
    item => matches(item.drama.title) && (filter === 'all' || (filter === 'finished') === isFinished(item))
  )
  const reservations = state.reservations.filter(
    item => matches(item.drama.title) && (filter === 'all' || (filter === 'online') === item.online)
  )

  useEffect(() => {
    if (mode !== 'reservations') return
    const request = new AbortController()
    const pending = library()
      .reservations.filter(row => !row.online && row.drama.sourceId)
      .map(row => row.drama.sourceId)
    setChecking(!!pending.length)
    setError('')
    void (async () => {
      try {
        for (let start = 0; start < pending.length && !request.signal.aborted; start += 10) {
          const batch = await seriesBatch(pending.slice(start, start + 10), request.signal)
          if (request.signal.aborted) return
          for (const item of batch) if (item.drama.episodeCount > 0) updateMetadata(item.drama)
        }
      } catch (e) {
        if (!request.signal.aborted) setError(errorMessage(e))
      } finally {
        if (!request.signal.aborted) setChecking(false)
      }
    })()
    return () => request.abort()
  }, [mode, revision])

  return (
    <List navigationTitle="我的剧场" listStyle="insetGroup">
      <Section>
        <Picker
          title="记录"
          value={mode}
          onChanged={(value: string) => {
            setMode(value)
            setFilter('all')
          }}
          pickerStyle="segmented"
        >
          <Text tag="follows">追剧</Text>
          <Text tag="history">历史</Text>
          <Text tag="reservations">预约</Text>
        </Picker>
        <HStack>
          <TextField title="搜索剧名" value={query} onChanged={setQuery} />
          <Picker title="筛选" value={filter} onChanged={setFilter} pickerStyle="menu">
            <Text tag="all">全部</Text>
            {mode === 'reservations' ? <Text tag="upcoming">待上线</Text> : <Text tag="incomplete">未看完</Text>}
            {mode === 'reservations' ? <Text tag="online">已上线</Text> : <Text tag="finished">已看完</Text>}
            {mode === 'follows' ? <Text tag="want">想看</Text> : null}
            {mode === 'follows' ? <Text tag="watching">在看</Text> : null}
          </Picker>
        </HStack>
      </Section>
      {mode === 'follows' ? (
        <Section>
          {follows.map(entry => (
            <HStack
              key={entry.drama.id}
              trailingSwipeActions={{
                actions: [
                  <Button title="移除" role="destructive" action={() => perform(() => setFollow(entry.drama, null))} />
                ]
              }}
            >
              <NavigationLink destination={<DetailView initial={entry.drama} />}>
                <DramaRow
                  drama={entry.drama}
                  subtitle={entry.status === 'finished' ? '已看完' : statusNames[entry.status]}
                />
              </NavigationLink>
              <Menu title="追剧状态" systemImage="ellipsis.circle" labelStyle="iconOnly">
                {Object.entries(statusNames).map(([value, title]) => (
                  <Button
                    key={value}
                    title={title}
                    action={() => perform(() => setFollow(entry.drama, value as WatchStatus))}
                  />
                ))}
              </Menu>
            </HStack>
          ))}
          {!follows.length ? <Notice message={query || filter !== 'all' ? '没有匹配的追剧记录' : '暂无追剧'} /> : null}
        </Section>
      ) : mode === 'history' ? (
        <Section>
          {history.map(entry => (
            <NavigationLink
              key={entry.drama.id}
              destination={<DetailView initial={entry.drama} />}
              leadingSwipeActions={
                account
                  ? {
                      actions: [
                        <Button
                          title="同步到账号"
                          systemImage="icloud.and.arrow.up"
                          disabled={uploading}
                          action={() =>
                            perform(async () => {
                              if (uploading) return
                              setUploading(true)
                              try {
                                const resolved = await resolveHistory(entry)
                                if (currentAccount()?.id !== account.id) throw new Error('登录账号已变更')
                                await upload(authenticated(), resolved)
                                await Dialog.alert('已同步到 ' + account.name)
                              } finally {
                                setUploading(false)
                              }
                            })
                          }
                        />
                      ]
                    }
                  : undefined
              }
              trailingSwipeActions={{
                actions: [
                  <Button title="删除" role="destructive" action={() => perform(() => removeHistory(entry.drama.id))} />
                ]
              }}
            >
              <DramaRow
                drama={entry.drama}
                subtitle={
                  isFinished(entry)
                    ? '已看完'
                    : '第 ' +
                      entry.episodeNumber +
                      ' 集 · ' +
                      timeLabel(entry.position) +
                      (entry.duration ? ' / ' + timeLabel(entry.duration) : '')
                }
              />
            </NavigationLink>
          ))}
          {!history.length ? (
            <Notice message={query || filter !== 'all' ? '没有匹配的观看记录' : '暂无观看记录'} />
          ) : null}
        </Section>
      ) : (
        <Section>
          {checking ? <Loading title="正在检查上新…" /> : null}
          {error ? <Notice message={error} retry={() => setRevision(value => value + 1)} /> : null}
          {reservations.map(entry =>
            entry.drama.sourceId ? (
              <NavigationLink
                key={entry.drama.id}
                destination={<DetailView initial={entry.drama} />}
                trailingSwipeActions={{
                  actions: [
                    <Button
                      title="取消预约"
                      role="destructive"
                      action={() => perform(() => reserve(entry.drama, false))}
                    />
                  ]
                }}
              >
                <DramaRow drama={entry.drama} subtitle={entry.online ? '已上线' : '待上线'} />
              </NavigationLink>
            ) : (
              <HStack key={entry.drama.id}>
                <DramaRow drama={entry.drama} subtitle={entry.online ? '已上线' : '待上线'} />
                <Button title="取消预约" role="destructive" action={() => perform(() => reserve(entry.drama, false))} />
              </HStack>
            )
          )}
          {!reservations.length ? <Notice message={query || filter !== 'all' ? '没有匹配的预约' : '暂无预约'} /> : null}
          {finishedReservations().length ? (
            <Button
              title="清理已看完的预约"
              role="destructive"
              action={() =>
                perform(async () => {
                  const count = finishedReservations().length
                  if (await Dialog.confirm('清理本机已看完的 ' + count + ' 条预约？账号中的预约及观看记录会保留。'))
                    clearFinishedReservations()
                })
              }
            />
          ) : null}
        </Section>
      )}
    </List>
  )
}
