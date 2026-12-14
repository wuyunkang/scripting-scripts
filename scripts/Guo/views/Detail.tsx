import {
  AbortController,
  Button,
  DragGesture,
  HStack,
  LazyVGrid,
  Menu,
  NavigationLink,
  Picker,
  ScrollView,
  Spacer,
  Text,
  TextField,
  VStack,
  useEffect,
  useState
} from 'scripting'
import type { Drama, DramaDetail, Episode, WatchStatus } from '../types'
import type { Season } from '../extras'
import { cycleSeason, matchesHistory, nextSeason, startingEpisode } from '../extras'
import { relatedFor, seasonsFor } from '../extras_api'
import { Preloader } from '../extras_media'
import { enqueue } from '../downloads'
import { providerFor } from '../hongguo'
import { DramaRow, Loading, Notice, perform, Poster } from '../components'
import { errorMessage } from '../parse'
import {
  library,
  reserve,
  setFollow,
  setPreferences,
  statusNames,
  timeLabel,
  updateMetadata,
  useLibrary
} from '../store'
import { theme } from '../theme'
import { moveCursor, shortcut } from '../shortcuts'
import { binge } from '../binge'
import { markFollowSeen } from '../follow_updates'
import { PlayerView, type DisplayMode, type ScreenMode } from './Player'
import { ActorView } from './CatalogActor'
import { DanmakuPanel, Discussion, useTimeline } from './ExtraComments'

type DetailProps = {
  initial: Drama
  display?: DisplayMode
  autoPlay?: boolean
  compact?: boolean
  startEpisodeId?: string
  bindControls?: (fn: ((step: number) => boolean) | null) => void
  onSwipe?: (step: number) => void
}

export function DetailView(props: DetailProps) {
  // 剧集内容按季重建，显示模式由本次观看会话持有，刷剧时再交给外层队列。
  const [{ replacement, mode }, update] = useState<{
    replacement?: { drama: Drama; first: boolean }
    mode: ScreenMode
  }>({ mode: 'inline' })
  const display = props.display || {
    mode,
    setMode: (value: ScreenMode) => update(state => ({ ...state, mode: value }))
  }
  const drama = replacement?.drama || props.initial
  return (
    <DramaPage
      key={drama.id}
      {...props}
      display={display}
      initial={drama}
      startEpisodeId={replacement ? undefined : props.startEpisodeId}
      autoPlay={replacement ? replacement.first : props.autoPlay}
      first={replacement?.first}
      switchTo={(next, first) => update(state => ({ ...state, replacement: { drama: next, first } }))}
    />
  )
}

function DramaPage({
  initial,
  display,
  autoPlay,
  compact,
  startEpisodeId,
  bindControls,
  onSwipe,
  first,
  switchTo
}: DetailProps & {
  display: DisplayMode
  first?: boolean
  switchTo: (drama: Drama, first: boolean) => void
}) {
  const state = useLibrary()
  const [detail, setDetail] = useState<DramaDetail | null>(null)
  const [seasons, setSeasons] = useState<Season[]>([])
  const [seasonError, setSeasonError] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [revision, setRevision] = useState(0)
  const [selected, setSelected] = useState<Episode | null>(null)
  const [player, setPlayer] = useState<AVPlayer | null>(null)
  const [preloader] = useState(() => new Preloader())
  const [tab, setTab] = useState('episodes')
  const [cursor, setCursor] = useState<{ index: number; previousTab: string } | null>(null)
  const drama = detail?.drama || initial
  const follow = state.follows.find(item => item.drama.id === drama.id)
  const reserved = state.reservations.some(item => item.drama.id === drama.id)
  const history = state.history.find(item => item.drama.id === drama.id)
  const resume = detail ? startingEpisode(detail.episodes, history) : undefined
  const next = nextSeason(seasons, drama.sourceId)
  const manualNext = cycleSeason(seasons, drama.sourceId)
  const full = !!selected && display.mode !== 'inline'
  const show = !!state.preferences.danmaku
  const timeline = useTimeline(
    drama.sourceId,
    selected?.id,
    selected ? detail?.extras?.durations[selected.id] : undefined,
    show || tab === 'danmaku'
  )
  const toggleDanmaku = () => void perform(() => setPreferences({ ...library().preferences, danmaku: !show }))

  useEffect(() => {
    const request = new AbortController()
    setLoading(true)
    setError('')
    providerFor(initial)
      .detail(initial, request.signal)
      .then(value => {
        if (request.signal.aborted) return
        setDetail(value)
        if (autoPlay || startEpisodeId) {
          const episode = first ? value.episodes[0] : startingEpisode(value.episodes, history, startEpisodeId)
          if (episode) setSelected(episode)
          else {
            display.setMode('inline')
            setError('找不到链接中的分集，请手动选集')
          }
        }
        updateMetadata(value.drama)
        markFollowSeen(value.drama)
      })
      .catch(e => {
        if (!request.signal.aborted) {
          display.setMode('inline')
          setError(errorMessage(e))
        }
      })
      .finally(() => {
        if (!request.signal.aborted) setLoading(false)
      })
    return () => {
      request.abort()
      preloader.clear()
    }
  }, [initial.id, revision])

  useEffect(() => {
    if (!detail) return
    const request = new AbortController()
    setSeasonError('')
    seasonsFor(detail, request.signal)
      .then(items => {
        if (!request.signal.aborted) setSeasons(items)
      })
      .catch(e => {
        if (!request.signal.aborted) setSeasonError(errorMessage(e))
      })
    return () => request.abort()
  }, [detail, revision])

  useEffect(() => {
    bindControls?.(step => {
      const episode = detail?.episodes.find(item => item.number === (selected?.number || 0) + step)
      if (!episode) return false
      setSelected(episode)
      return true
    })
    return () => bindControls?.(null)
  }, [detail, selected?.id, bindControls])

  function closePlayer() {
    display.setMode('inline')
    setCursor(null)
    preloader.clear()
    setTab('episodes')
    setSelected(null)
    setPlayer(null)
  }
  const controls = (
    <HStack spacing={14}>
      <Button
        title={follow ? statusNames[follow.status] : '追剧'}
        systemImage={follow ? 'heart.fill' : 'heart'}
        keyboardShortcut={shortcut('follow')}
        action={() => perform(() => setFollow(drama, follow ? null : history ? 'watching' : 'want'))}
      />
      <Menu title="追剧状态" systemImage="ellipsis.circle" labelStyle="iconOnly">
        {Object.entries(statusNames).map(([value, title]) => (
          <Button key={value} title={title} action={() => perform(() => setFollow(drama, value as WatchStatus))} />
        ))}
        {follow ? (
          <Button title="取消追剧" role="destructive" action={() => perform(() => setFollow(drama, null))} />
        ) : null}
      </Menu>
      <Spacer />
      {!compact ? (
        <Button
          title="换一部"
          systemImage="shuffle"
          labelStyle="iconOnly"
          keyboardShortcut={shortcut('change')}
          action={() => void binge()}
        />
      ) : null}
      <Button
        title="分享"
        systemImage="square.and.arrow.up"
        labelStyle="iconOnly"
        action={() => perform(() => ShareSheet.present([providerFor(drama).pageURL(drama, selected || undefined)]))}
      />
    </HStack>
  )

  function step(direction: number) {
    if (onSwipe) return onSwipe(direction)
    if (!detail) return
    const index = selected ? detail.episodes.findIndex(item => item.id === selected.id) : -1
    const episode = detail.episodes[index + direction]
    if (episode) setSelected(episode)
    else if (direction > 0 && next) switchTo(next, true)
  }
  function choose(index?: number) {
    setCursor(null)
    if (index === undefined) setTab(cursor?.previousTab || 'episodes')
    else if (detail?.episodes[index]) setSelected(detail.episodes[index])
  }
  function move(distance: number) {
    if (cursor && detail) setCursor({ ...cursor, index: moveCursor(cursor.index, distance, detail.episodes.length) })
  }

  return (
    <VStack
      navigationTitle={compact ? '' : drama.title}
      navigationBarTitleDisplayMode="inline"
      spacing={0}
      background={full ? 'black' : theme.background}
      toolbarVisibility={full ? { visibility: 'hidden', bars: ['navigationBar', 'tabBar', 'bottomBar'] } : undefined}
      persistentSystemOverlays={full ? 'hidden' : 'automatic'}
      statusBarHidden={full}
      frame={{ maxWidth: 'infinity', maxHeight: 'infinity' }}
    >
      {selected && detail ? (
        <VStack
          spacing={0}
          simultaneousGesture={
            onSwipe
              ? DragGesture({ minDistance: 45 }).onEnded(({ translation }) => {
                  if (Math.abs(translation.height) > Math.max(72, Math.abs(translation.width) * 1.5))
                    onSwipe(translation.height < 0 ? 1 : -1)
                })
              : undefined
          }
        >
          <PlayerView
            key={selected.id}
            detail={detail}
            episode={selected}
            display={display}
            onNext={setSelected}
            onSeason={next ? () => switchTo(next, true) : undefined}
            onPlayer={setPlayer}
            preloader={preloader}
            messages={show ? timeline.rows : undefined}
            toggleDanmaku={toggleDanmaku}
            compact={compact}
            onClose={closePlayer}
          />
        </VStack>
      ) : null}
      {detail?.episodes.length ? (
        <HStack spacing={0} frame={{ height: 0 }} opacity={0} accessibilityHidden allowsHitTesting={false}>
          <Button
            title="选集"
            keyboardShortcut={shortcut('episodes')}
            action={() => {
              if (cursor) return choose()
              display.setMode('inline')
              setCursor({
                index: Math.max(
                  0,
                  detail.episodes.findIndex(item => item.id === (selected || resume)?.id)
                ),
                previousTab: tab
              })
              setTab('episodes')
            }}
          />
          {manualNext ? (
            <Button
              title="下一季"
              keyboardShortcut={shortcut('season')}
              action={() => switchTo(manualNext, !!selected)}
            />
          ) : null}
          {full
            ? [
                <Button
                  title="退出全屏"
                  keyboardShortcut={{ key: 'escape', modifiers: [] }}
                  action={() => display.setMode('inline')}
                />,
                <Button
                  title="评论"
                  keyboardShortcut={shortcut('comments')}
                  action={() => {
                    display.setMode('inline')
                    setTab('comments')
                  }}
                />,
                <Button
                  title="追剧"
                  keyboardShortcut={shortcut('follow')}
                  action={() => perform(() => setFollow(drama, follow ? null : history ? 'watching' : 'want'))}
                />
              ]
            : null}
          {!cursor
            ? [
                <Button title="上一个" keyboardShortcut={shortcut('previous')} action={() => step(-1)} />,
                <Button title="下一个" keyboardShortcut={shortcut('next')} action={() => step(1)} />,
                <Button title="上一个" keyboardShortcut={{ key: 'upArrow', modifiers: [] }} action={() => step(-1)} />,
                <Button title="下一个" keyboardShortcut={{ key: 'downArrow', modifiers: [] }} action={() => step(1)} />
              ]
            : null}
        </HStack>
      ) : null}
      {cursor && detail ? (
        <HStack spacing={16} padding={10}>
          {(
            [
              ['leftArrow', 'left', -1],
              ['upArrow', 'up', -5],
              ['downArrow', 'down', 5],
              ['rightArrow', 'right', 1]
            ] as const
          ).map(([key, icon, distance]) => (
            <Button
              key={key}
              title={distance < 0 ? '向前' : '向后'}
              systemImage={'chevron.' + icon}
              labelStyle="iconOnly"
              keyboardShortcut={{ key, modifiers: [] }}
              action={() => move(distance)}
            />
          ))}
          <Button
            title={'播放第' + detail.episodes[cursor.index]?.number + '集'}
            keyboardShortcut={{ key: 'return', modifiers: [] }}
            action={() => choose(cursor.index)}
          />
          <Button title="取消" keyboardShortcut={{ key: 'escape', modifiers: [] }} action={() => choose()} />
        </HStack>
      ) : null}
      {!full ? (
        <ScrollView key={selected ? 'playing' : 'details'}>
          <VStack alignment="leading" spacing={16} padding={16}>
            {selected ? (
              <VStack spacing={8} alignment="leading">
                {compact ? (
                  <Text font="headline" lineLimit={1}>
                    {drama.title}
                  </Text>
                ) : null}
                {controls}
              </VStack>
            ) : (
              <HStack alignment="top" spacing={16}>
                <Poster drama={drama} width={92} />
                <VStack alignment="leading" spacing={10}>
                  <Text font="headline" lineLimit={2}>
                    {drama.title}
                  </Text>
                  <Text font="subheadline" foregroundStyle={theme.secondary} lineLimit={1}>
                    {[drama.category, drama.remark].filter(Boolean).join(' · ')}
                  </Text>
                  {detail?.extras ? <Stats detail={detail} /> : null}
                  {controls}
                </VStack>
              </HStack>
            )}
            {!selected && resume ? (
              <HStack>
                <Button
                  title={history ? '继续第 ' + resume.number + ' 集' : '立即播放'}
                  systemImage="play.fill"
                  buttonStyle="borderedProminent"
                  action={() => setSelected(resume)}
                />
                {history && matchesHistory(resume, history) ? (
                  <Text font="caption" foregroundStyle={theme.secondary}>
                    {timeLabel(history.position)}
                  </Text>
                ) : null}
              </HStack>
            ) : null}
            {!loading && (reserved || (!detail && !drama.episodeCount)) ? (
              <Button
                title={reserved ? '取消预约' : '预约上线'}
                systemImage={reserved ? 'bell.fill' : 'bell'}
                action={() => perform(() => reserve(drama, !reserved))}
              />
            ) : null}
            {loading ? <Loading title="正在加载分集…" /> : null}
            {error ? <Notice message={error} retry={() => setRevision(value => value + 1)} /> : null}
            {seasonError ? (
              <Notice message={'季列表加载失败 · ' + seasonError} retry={() => setRevision(value => value + 1)} />
            ) : null}
            {seasons.length > 1 ? (
              <ScrollView axes="horizontal">
                <HStack spacing={8}>
                  {seasons.map(season => (
                    <Button
                      key={season.drama.id}
                      buttonStyle="plain"
                      disabled={season.drama.id === drama.id}
                      action={() => switchTo(season.drama, !!selected && season.drama.episodeCount > 0)}
                    >
                      <Text
                        foregroundStyle={season.drama.id === drama.id ? theme.accent : theme.text}
                        font="subheadline"
                        padding={10}
                        background={theme.card}
                        clipShape={{ type: 'rect', cornerRadius: 12 }}
                      >
                        {'第 ' + season.index + ' 季' + (!season.drama.episodeCount ? ' · 待上线' : '')}
                      </Text>
                    </Button>
                  ))}
                </HStack>
              </ScrollView>
            ) : null}
            {detail ? (
              <HStack spacing={4} background={theme.card} clipShape={{ type: 'rect', cornerRadius: 12 }}>
                {[
                  ['episodes', '选集'],
                  ['info', '简介'],
                  ['comments', '评论'],
                  ...(selected ? [['danmaku', '弹幕']] : [])
                ].map(([id, label]) => (
                  <Button
                    key={id}
                    tag={id}
                    buttonStyle="plain"
                    keyboardShortcut={id === 'comments' ? shortcut('comments') : undefined}
                    action={() => {
                      setCursor(null)
                      setTab(id === 'comments' && tab === id ? 'episodes' : id)
                    }}
                  >
                    <Text
                      font="subheadline"
                      fontWeight={id === tab ? 'bold' : 'regular'}
                      foregroundStyle={id === tab ? theme.accent : theme.text}
                      frame={{ maxWidth: 'infinity', height: 38 }}
                      background={id === tab ? theme.soft : theme.card}
                      clipShape={{ type: 'rect', cornerRadius: 12 }}
                    >
                      {label}
                    </Text>
                  </Button>
                ))}
              </HStack>
            ) : null}
            {detail && tab === 'episodes' ? (
              <Episodes
                detail={detail}
                selected={selected || resume}
                cursor={cursor?.index}
                seasons={seasons}
                playing={!!selected}
                play={item => {
                  setCursor(null)
                  setSelected(item)
                }}
              />
            ) : null}
            {detail && tab === 'info' ? (
              <Overview detail={detail} seasons={seasons} switchTo={other => switchTo(other, !!selected)} />
            ) : null}
            {tab === 'comments' ? (
              <Discussion key={selected?.id || drama.id} series={drama.sourceId} episode={selected?.id} />
            ) : null}
            {selected && tab === 'danmaku' ? (
              <DanmakuPanel
                key={selected.id}
                series={drama.sourceId}
                episode={selected.id}
                player={player}
                timeline={timeline}
              />
            ) : null}
          </VStack>
        </ScrollView>
      ) : null}
    </VStack>
  )
}

function compactCount(value: number) {
  return value >= 10000 ? (value / 10000).toFixed(1).replace(/\.0$/, '') + '万' : String(value)
}

function Stats({ detail }: { detail: DramaDetail }) {
  const info = detail.extras
  if (!info) return null
  const labels = [
    info.score,
    info.heat ? compactCount(info.heat) + ' 热度' : '',
    info.follows ? compactCount(info.follows) + ' 追剧' : ''
  ].filter(Boolean)
  return labels.length ? (
    <Text font="caption" lineLimit={1} foregroundStyle={theme.secondary}>
      {labels.join(' · ')}
    </Text>
  ) : null
}

function Episodes({
  detail,
  selected,
  cursor,
  play,
  seasons,
  playing
}: {
  detail: DramaDetail
  selected?: Episode
  cursor?: number
  play: (episode: Episode) => void
  seasons: Season[]
  playing: boolean
}) {
  const block = Math.floor(
    (cursor ??
      Math.max(
        0,
        detail.episodes.findIndex(item => item.id === selected?.id)
      )) / 50
  )
  const [range, setRange] = useState(block)
  const [jump, setJump] = useState('')
  useEffect(() => {
    setRange(block)
  }, [block])
  const ranges = Array.from({ length: Math.ceil(detail.episodes.length / 50) }, (_, index) => ({
    value: index,
    title: index * 50 + 1 + '–' + Math.min(detail.episodes.length, (index + 1) * 50) + ' 集'
  }))
  return (
    <VStack spacing={14}>
      <HStack spacing={12}>
        {ranges.length > 1 ? (
          <Picker
            title="集数范围"
            pickerStyle="menu"
            value={range}
            onChanged={setRange}
            disabled={cursor !== undefined}
          >
            {ranges.map(item => (
              <Text key={item.value} tag={item.value}>
                {item.title}
              </Text>
            ))}
          </Picker>
        ) : (
          <Text font="subheadline" foregroundStyle={theme.secondary}>
            共 {detail.episodes.length} 集
          </Text>
        )}
        <Spacer />
        <Menu title="下载" systemImage="arrow.down.circle" labelStyle="iconOnly">
          {detail.extras?.canDownload ? (
            [
              <Button
                title="当前集"
                disabled={!selected}
                keyboardShortcut={playing ? undefined : shortcut('download')}
                action={() => perform(() => enqueue(detail, 'episode', selected))}
              />,
              <Button title="本季全部" action={() => perform(() => enqueue(detail, 'season'))} />,
              <Button
                title="所有已上线季"
                disabled={seasons.length < 2}
                action={() => perform(() => enqueue(detail, 'series', undefined, seasons))}
              />
            ]
          ) : (
            <Button title="暂不支持下载" disabled action={() => {}} />
          )}
        </Menu>
        <TextField title="集数" value={jump} onChanged={setJump} keyboardType="numberPad" frame={{ width: 55 }} />
        <Button
          title="跳转"
          action={() =>
            perform(() => {
              const episode = detail.episodes.find(item => item.number === Number(jump.trim()))
              if (!episode) throw new Error('请输入 1–' + detail.episodes.length + ' 之间的集数')
              setJump('')
              play(episode)
            })
          }
        />
      </HStack>
      <LazyVGrid
        columns={
          cursor === undefined
            ? [{ size: { type: 'adaptive', min: 52 }, spacing: 8 }]
            : Array.from({ length: 5 }, () => ({ size: { type: 'flexible' as const }, spacing: 8 }))
        }
        spacing={8}
      >
        {detail.episodes.slice(range * 50, (range + 1) * 50).map(episode => (
          <Button
            key={episode.id}
            action={() => play(episode)}
            buttonStyle="plain"
            contextMenu={
              detail.extras?.canDownload
                ? {
                    menuItems: (
                      <Button
                        title={'下载第 ' + episode.number + ' 集'}
                        systemImage="arrow.down.circle"
                        action={() => perform(() => enqueue(detail, 'episode', episode))}
                      />
                    )
                  }
                : undefined
            }
          >
            <Text
              font="subheadline"
              fontWeight={selected?.id === episode.id ? 'bold' : 'regular'}
              foregroundStyle={selected?.id === episode.id ? 'white' : theme.text}
              padding={12}
              frame={{ maxWidth: 'infinity' }}
              background={
                selected?.id === episode.id
                  ? theme.accent
                  : cursor !== undefined && detail.episodes[cursor].id === episode.id
                    ? theme.soft
                    : theme.card
              }
              clipShape={{ type: 'rect', cornerRadius: 10 }}
            >
              {episode.number}
            </Text>
          </Button>
        ))}
      </LazyVGrid>
    </VStack>
  )
}

function Overview({
  detail,
  seasons,
  switchTo
}: {
  detail: DramaDetail
  seasons: Season[]
  switchTo: (drama: Drama) => void
}) {
  const { drama, extras } = detail
  const [related, setRelated] = useState<Awaited<ReturnType<typeof relatedFor>> | null>(null)
  const novel = extras?.novel || related?.novel
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    const request = new AbortController()
    setError('')
    relatedFor(detail, seasons, request.signal)
      .then(result => {
        if (!request.signal.aborted) setRelated(result)
      })
      .catch(e => {
        if (!request.signal.aborted) setError(errorMessage(e))
      })
    return () => request.abort()
  }, [detail, seasons, revision])
  return (
    <VStack alignment="leading" spacing={16}>
      {drama.description ? <Text font="subheadline">{drama.description}</Text> : null}
      {drama.tags.length ? (
        <Text font="caption" foregroundStyle={theme.secondary}>
          {drama.tags.join(' · ')}
        </Text>
      ) : null}
      {extras?.actors.length ? (
        <ScrollView axes="horizontal">
          <HStack spacing={10}>
            {extras.actors.map(actor => (
              <NavigationLink
                key={actor.id || actor.name}
                destination={<ActorView id={actor.id} name={actor.name} />}
                buttonStyle="plain"
              >
                <VStack spacing={4} padding={12} background={theme.card} clipShape={{ type: 'rect', cornerRadius: 12 }}>
                  <Text font="subheadline" foregroundStyle={theme.accent}>
                    {actor.name}
                  </Text>
                  {actor.role ? (
                    <Text font="caption" foregroundStyle={theme.secondary}>
                      饰 {actor.role}
                    </Text>
                  ) : null}
                </VStack>
              </NavigationLink>
            ))}
          </HStack>
        </ScrollView>
      ) : null}
      {novel ? (
        <Button
          title={(related?.inferredNovel ? '关联原著 · ' : '番茄原著 · ') + (novel.title || '阅读原著')}
          systemImage="book"
          action={() => perform(() => Safari.present('https://fanqienovel.com/page/' + novel.id))}
        />
      ) : null}
      {error ? <Notice message={error} retry={() => setRevision(value => value + 1)} /> : null}
      {!related && !error ? <Loading title="正在找相关作品…" /> : null}
      {related?.adaptations.length ? (
        <VStack spacing={8} alignment="leading">
          <Text font="headline">{related.inferredNovel || !novel ? '同名版本' : '同原著改编'}</Text>
          <DramaRow drama={drama} subtitle={[extras?.format || '', '当前作品'].filter(Boolean).join(' · ')} />
          {related.adaptations.map(row => (
            <Button key={row.drama.id} buttonStyle="plain" action={() => switchTo(row.drama)}>
              <DramaRow
                drama={row.drama}
                subtitle={[
                  row.extras.format,
                  row.extras.actors
                    .slice(0, 2)
                    .map(a => a.name)
                    .join('、'),
                  row.extras.heat ? compactCount(row.extras.heat) + ' 热度' : ''
                ]
                  .filter(Boolean)
                  .join(' · ')}
              />
            </Button>
          ))}
        </VStack>
      ) : null}
      {related?.items.length ? (
        <VStack spacing={8} alignment="leading">
          <Text font="headline">相关作品</Text>
          {related.items.map(item => (
            <Button key={item.id} buttonStyle="plain" action={() => switchTo(item)}>
              <DramaRow drama={item} />
            </Button>
          ))}
        </VStack>
      ) : null}
    </VStack>
  )
}
