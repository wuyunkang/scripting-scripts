import {
  AbortController,
  Button,
  DisclosureGroup,
  HStack,
  LazyVGrid,
  List,
  Menu,
  NavigationLink,
  Picker,
  Section,
  Text,
  TextField,
  VStack,
  useEffect,
  useState
} from 'scripting'
import type { Drama, WatchStatus } from '../types'
import { DramaRow, Loading, Notice, Poster, perform } from '../components'
import { groupSeasons, seasonLabels } from '../season_groups'
import { checkFollowUpdates, useFollowUpdates } from '../follow_updates'
import { theme } from '../theme'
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
  const [grid, setGrid] = useState(() => !!Storage.get<boolean>('guo.shelf.grid'))
  const [refreshing, setRefreshing] = useState(false)
  const updates = useFollowUpdates()
  const checkUpdates = () =>
    perform(async () => {
      if (refreshing) return
      setRefreshing(true)
      try {
        await checkFollowUpdates(true)
      } finally {
        setRefreshing(false)
      }
    })
  const account = mode === 'history' ? currentAccount() : null
  const matches = (title: string) => title.toLowerCase().includes(query.trim().toLowerCase())
  const follows = state.follows.filter(
    item =>
      matches(item.drama.title) &&
      (filter === 'all' ||
        item.status === filter ||
        (filter === 'updated' && !!updates.byId[item.drama.id]) ||
        (filter === 'incomplete' && item.status !== 'finished'))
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

  function shelf<T extends { drama: Drama }>(
    items: T[],
    render: (entry: T, title?: string) => ReturnType<typeof DramaRow>,
    summary: (entry: T) => string
  ) {
    const groups = groupSeasons(items)
    if (!groups.length) return null
    const listRows = (members: T[], title: string) => {
      const labels = seasonLabels(members)
      return members.map((item, index) => {
        const name = item.drama.title
        const season = labels[index]
        const label =
          season && name === title
            ? season
            : season && members.some(other => other !== item && other.drama.title === name)
              ? name + ' · ' + season
              : name
        return render(item, label)
      })
    }
    const subtitle = (members: T[], primary: T) => {
      const badge =
        mode === 'follows' ? members.map(item => updates.byId[item.drama.id]?.badge).find(Boolean) : undefined
      return [members.length > 1 ? members.length + ' 季' : '', badge || summary(primary)].filter(Boolean).join(' · ')
    }
    if (!grid)
      return groups.map(({ key, title, members, primary }) =>
        members.length === 1 ? (
          render(primary)
        ) : (
          <DisclosureGroup
            key={key}
            label={<DramaRow drama={{ ...primary.drama, title, remark: '' }} subtitle={subtitle(members, primary)} />}
          >
            {listRows(members, title)}
          </DisclosureGroup>
        )
      )
    return (
      <LazyVGrid
        columns={[{ size: { type: 'adaptive', min: 116 }, spacing: 12 }]}
        spacing={18}
        padding={{ vertical: 8 }}
      >
        {groups.map(({ key, title, members, primary }) => {
          const name = members.length === 1 ? primary.drama.title : title
          const newSeason = mode === 'follows' ? updates.byId[primary.drama.id]?.newSeason : undefined
          const destination =
            members.length === 1 && primary.drama.sourceId ? (
              <DetailView initial={newSeason || primary.drama} />
            ) : (
              <List navigationTitle={name} listStyle="insetGroup">
                {listRows(members, title)}
              </List>
            )
          return (
            <NavigationLink key={key} destination={destination} buttonStyle="plain">
              <VStack alignment="leading" spacing={5}>
                <Poster drama={primary.drama} width={116} />
                <Text font="subheadline" fontWeight="semibold" lineLimit={1}>
                  {name}
                </Text>
                <Text font="caption" foregroundStyle={theme.accent} lineLimit={1}>
                  {subtitle(members, primary)}
                </Text>
              </VStack>
            </NavigationLink>
          )
        })}
      </LazyVGrid>
    )
  }

  return (
    <List
      navigationTitle="我的剧场"
      listStyle="insetGroup"
      toolbar={{
        topBarTrailing: (
          <HStack spacing={16}>
            {mode === 'follows' && state.follows.length ? (
              <Button
                title={refreshing ? '检查中…' : '检查更新'}
                systemImage="arrow.clockwise"
                labelStyle="iconOnly"
                disabled={refreshing}
                action={checkUpdates}
              />
            ) : null}
            <Button
              title={grid ? '列表视图' : '海报视图'}
              labelStyle="iconOnly"
              systemImage={grid ? 'list.bullet' : 'square.grid.2x2'}
              action={() =>
                perform(() => {
                  if (!Storage.set('guo.shelf.grid', !grid)) throw Error('无法保存视图设置')
                  setGrid(!grid)
                })
              }
            />
          </HStack>
        )
      }}
    >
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
            {mode === 'follows' ? <Text tag="updated">{'有更新 · ' + updates.unread}</Text> : null}
          </Picker>
        </HStack>
      </Section>
      {mode === 'follows' ? (
        <Section>
          {shelf(
            follows,
            (entry, label) => (
              <HStack
                key={entry.drama.id}
                trailingSwipeActions={{
                  actions: [
                    <Button
                      title="移除"
                      role="destructive"
                      action={() => perform(() => setFollow(entry.drama, null))}
                    />
                  ]
                }}
              >
                <NavigationLink buttonStyle="plain" destination={<DetailView initial={entry.drama} />}>
                  <DramaRow
                    title={label}
                    drama={entry.drama}
                    subtitle={
                      updates.byId[entry.drama.id]?.badge ||
                      (entry.status === 'finished' ? '已看完' : statusNames[entry.status])
                    }
                  />
                </NavigationLink>
                {updates.byId[entry.drama.id]?.newSeason ? (
                  <NavigationLink
                    title="看新季"
                    buttonStyle="borderless"
                    destination={<DetailView initial={updates.byId[entry.drama.id].newSeason!} />}
                  />
                ) : null}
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
            ),
            entry => statusNames[entry.status]
          )}
          {!follows.length ? <Notice message={query || filter !== 'all' ? '没有匹配的追剧记录' : '暂无追剧'} /> : null}
        </Section>
      ) : mode === 'history' ? (
        <Section>
          {shelf(
            history,
            (entry, label) => (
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
                    <Button
                      title="删除"
                      role="destructive"
                      action={() => perform(() => removeHistory(entry.drama.id))}
                    />
                  ]
                }}
              >
                <DramaRow
                  title={label}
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
            ),
            entry => (isFinished(entry) ? '已看完' : '第 ' + entry.episodeNumber + ' 集 · ' + timeLabel(entry.position))
          )}
          {!history.length ? (
            <Notice message={query || filter !== 'all' ? '没有匹配的观看记录' : '暂无观看记录'} />
          ) : null}
        </Section>
      ) : (
        <Section>
          {checking ? <Loading title="正在检查上新…" /> : null}
          {error ? <Notice message={error} retry={() => setRevision(value => value + 1)} /> : null}
          {shelf(
            reservations,
            (entry, label) =>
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
                  <DramaRow title={label} drama={entry.drama} subtitle={entry.online ? '已上线' : '待上线'} />
                </NavigationLink>
              ) : (
                <HStack key={entry.drama.id}>
                  <DramaRow title={label} drama={entry.drama} subtitle={entry.online ? '已上线' : '待上线'} />
                  <Button
                    title="取消预约"
                    role="destructive"
                    action={() => perform(() => reserve(entry.drama, false))}
                  />
                </HStack>
              ),
            entry => (entry.online ? '已上线' : '待上线')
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
