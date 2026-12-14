import {
  AbortController,
  AppEvents,
  AVPlayerView,
  Button,
  HStack,
  Menu,
  Spacer,
  Text,
  TimelineCanvas,
  VStack,
  ZStack,
  useEffect,
  useMemo,
  useObservable,
  useState
} from 'scripting'
import type { PIPStatus, ScenePhase } from 'scripting'
import type { DramaDetail, Episode, MediaSource, MediaVariant } from '../types'
import { providerFor } from '../hongguo'
import { Loading, Notice, perform } from '../components'
import { errorMessage } from '../parse'
import { PlaybackRecovery } from '../playback_routes'
import { prepareMedia } from '../prepare_media'
import type { PreparedMedia } from '../prepare_media'
import { library, saveProgress, setPreferences } from '../store'
import { theme } from '../theme'
import { shortcut } from '../shortcuts'
import type { Preloader } from '../extras_media'
import { saveEpisode } from '../extras_media'
import { matchesHistory, planDanmaku, travelMs, visibleDanmaku } from '../extras'
import type { Comment } from '../extras'

// 标签栏保留导航栈，新一集开始后上一集的清理不应关闭音频。
let owner: AVPlayer | null = null

function Overlay({ player, rows }: { player: AVPlayer; rows: Comment[] }) {
  const plan = useMemo(() => planDanmaku(rows), [rows])
  return (
    <TimelineCanvas
      opaque={false}
      allowsHitTesting={false}
      schedule={{ minimumInterval: 1 / 24 }}
      draw={(ctx, size) => {
        const now = player.currentTime * 1000
        ctx.font = 'bold 15px sans-serif'
        ctx.fillStyle = '#ffffff'
        ctx.strokeStyle = '#171717'
        ctx.lineWidth = 2
        for (const row of visibleDanmaku(plan, now)) {
          const text = Array.from(row.text).slice(0, 45).join('')
          const x = size.width - ((now - row.at) / travelMs) * (size.width + 16 * text.length)
          const y = 32 + row.lane * 25
          ctx.strokeText(text, x, y)
          ctx.fillText(text, x, y)
        }
      }}
    />
  )
}

export type ScreenMode = 'inline' | 'full' | 'clean'
export type DisplayMode = { mode: ScreenMode; setMode: (mode: ScreenMode) => void }

export function PlayerView({
  detail,
  episode,
  onNext,
  onClose,
  onSeason,
  preloader,
  onPlayer,
  messages,
  compact,
  display,
  toggleDanmaku
}: {
  detail: DramaDetail
  episode: Episode
  onNext: (episode: Episode) => void
  onClose: () => void
  onSeason?: () => void
  preloader?: Preloader
  onPlayer?: (player: AVPlayer | null) => void
  messages?: Comment[]
  compact?: boolean
  display?: DisplayMode
  toggleDanmaku?: () => void
}) {
  const [player, setPlayer] = useState<AVPlayer | null>(null)
  const [loading, setLoading] = useState(true)
  const [message, setMessage] = useState('正在准备播放…')
  const [route, setRoute] = useState('')
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [qualities, setQualities] = useState<string[]>([])
  const [rate, setRate] = useState(() => library().preferences.rate)
  const clean = display?.mode === 'clean'
  const full = !!display && display.mode !== 'inline'
  const fill = full && !!library().preferences.fillScreen
  const showTools = () => display?.setMode('full')
  const [saving, setSaving] = useState(false)
  const pipStatus = useObservable<PIPStatus>(null)
  const [callbacks] = useState<{
    visible?: boolean
    onSeason?: () => void
    switchTo?: (index: number) => void
    save?: () => Promise<void>
    visibility?: (visible: boolean) => void
  }>(() => ({ onSeason }))
  callbacks.onSeason = onSeason

  useEffect(() => {
    const request = new AbortController()
    const recovery = new PlaybackRecovery()
    const provider = providerFor(detail.drama)
    const saved = library().history.find(item => item.drama.id === detail.drama.id)
    let resume =
      saved?.positions?.[episode.id] ??
      (saved && matchesHistory(episode, saved) && (!saved.duration || saved.position < saved.duration - 2)
        ? saved.position
        : 0)
    let active: AVPlayer | null = null
    let prepared: PreparedMedia | null = null
    let variants: MediaVariant[] = []
    let routeIndex = 0
    let generation = 0
    let ready = false
    let opening = false
    let stopped = false
    let foreground = true
    let lastPosition = 0
    let lastProgress = Date.now()
    let saveErrorReported = false
    let warmed = false
    let triedLocal = false
    let visible = callbacks.visible !== false
    let reachedEnd = false
    let resumeOnAppear = false
    let owned: AVPlayer | null = null
    const claim = (native: AVPlayer) => {
      if (owner && owner !== native) owner.pause()
      owned = owner = native
    }
    async function activate(native: AVPlayer) {
      if (!visible || active !== native || stopped || request.signal.aborted) return
      claim(native)
      try {
        await SharedAudioSession.setCategory('playback', [])
        if (visible && active === native && owner === native && !stopped && !request.signal.aborted)
          await SharedAudioSession.setActive(true)
      } catch {
        /* 保留系统当前音频路由，AVPlayer 仍可尝试播放。 */
      }
    }
    callbacks.visibility = show => {
      const wasVisible = visible
      const nextVisible = show || pipStatus.value === 'didStart' || pipStatus.value === 'willStart'
      if (wasVisible && !nextVisible) save()
      visible = nextVisible
      callbacks.visible = visible
      if (!active || !ready || stopped) return
      if (!visible) {
        if (wasVisible) resumeOnAppear = active.timeControlStatus === TimeControlStatus.playing
        active.pause()
      } else if (resumeOnAppear) {
        resumeOnAppear = false
        void activate(active)
        active.play(library().preferences.rate)
      }
    }
    let deadline: ReturnType<typeof setTimeout> | undefined
    let errorTimer: ReturnType<typeof setTimeout> | undefined
    setPlayer(null)
    setLoading(true)
    setMessage('正在准备播放…')
    setError('')
    setRoute('')

    function save(ended = false) {
      if (!visible || !ready || !active || owner !== active || request.signal.aborted || (reachedEnd && !ended)) return
      try {
        saveProgress(
          detail.drama,
          episode,
          ended && active.duration > 0 ? active.duration : active.currentTime,
          active.duration
        )
      } catch (error) {
        if (!saveErrorReported) {
          saveErrorReported = true
          void Dialog.alert(errorMessage(error))
        }
      }
    }

    function stopNative() {
      clearTimeout(deadline)
      ready = false
      if (!active) return
      onPlayer?.(null)
      active.onReadyToPlay = undefined
      active.onEnded = undefined
      active.onError = undefined
      if (owner === active) owner = null
      active.pause()
      active.dispose()
      active = null
    }

    async function releaseMedia() {
      const previous = prepared
      prepared = null
      if (previous) await previous.release().catch(() => {})
    }

    function terminal(message: string) {
      if (request.signal.aborted) return
      save()
      stopped = true
      stopNative()
      void releaseMedia()
      setPlayer(null)
      setLoading(false)
      setError(message)
    }

    function scheduleRecovery(message: string) {
      if (request.signal.aborted || stopped || errorTimer) return
      const position = active?.currentTime || 0
      const ticket = generation
      errorTimer = setTimeout(() => {
        errorTimer = undefined
        if (request.signal.aborted || stopped || ticket !== generation) return
        if (
          ready &&
          active &&
          active.timeControlStatus === TimeControlStatus.playing &&
          active.currentTime > position + 0.3
        )
          return
        void recover(message)
      }, 900)
    }

    async function install(media: MediaVariant, cached?: PreparedMedia) {
      opening = true
      const ticket = ++generation
      stopNative()
      setPlayer(null)
      await releaseMedia()
      if (request.signal.aborted) {
        opening = false
        await cached?.release()
        return
      }
      setLoading(true)
      setError('')
      setRoute(`线路 ${routeIndex + 1}/${variants.length}${media.quality ? ` · ${media.quality}P` : ''}`)
      try {
        const result =
          cached ||
          (await prepareMedia(media, request.signal, value => {
            if (!request.signal.aborted && ticket === generation) setMessage(value)
          }))
        if (request.signal.aborted || ticket !== generation) {
          await result.release()
          return
        }
        prepared = result
        const native = new AVPlayer()
        active = native
        setPlayer(native)
        native.onReadyToPlay = () => {
          if (request.signal.aborted || ticket !== generation || ready || stopped) return
          clearTimeout(deadline)
          if (resume > 0 && (!native.duration || resume < native.duration - 0.1)) native.currentTime = resume
          ready = true
          onPlayer?.(native)
          lastPosition = native.currentTime
          lastProgress = Date.now()
          setLoading(false)
          if (!visible || (owner && owner !== native)) {
            resumeOnAppear = true
            return
          }
          claim(native)
          if (!native.play(library().preferences.rate)) scheduleRecovery('播放器未能开始播放')
        }
        native.onError = value => scheduleRecovery(`播放失败：${value}`)
        native.onEnded = () => {
          if (request.signal.aborted || ticket !== generation || stopped || !visible || owner !== native || reachedEnd)
            return
          reachedEnd = true
          save(true)
          const next = detail.episodes.find(item => item.number === episode.number + 1)
          const prefs = library().preferences
          if (prefs.autoNext) {
            if (next) onNext(next)
            else if (!compact && prefs.autoNextSeason !== false) callbacks.onSeason?.()
          }
        }
        await activate(native)
        if (request.signal.aborted || ticket !== generation) return
        deadline = setTimeout(() => scheduleRecovery('视频加载超时'), 20000)
        if (!native.setSource(result.url, { headers: result.headers })) scheduleRecovery('播放器无法打开该线路')
      } catch (error) {
        if (!request.signal.aborted) scheduleRecovery(errorMessage(error))
      } finally {
        opening = false
      }
    }

    function selectPlan(plan: MediaSource) {
      variants = [plan, ...(plan.alternatives || [])]
      setQualities(variants.map((item, index) => (item.quality ? item.quality + 'P · ' : '') + '线路 ' + (index + 1)))
      routeIndex = 0
    }

    callbacks.switchTo = index => {
      if (opening || stopped || !variants[index] || routeIndex === index) return
      save()
      resume = active?.currentTime || 0
      routeIndex = index
      void install(variants[index])
    }

    callbacks.save = async () => {
      if (!prepared || !ready) return
      setSaving(true)
      try {
        await saveEpisode(detail, episode, prepared, request.signal)
        if (!request.signal.aborted) await Dialog.alert('已保存到「文件」中的 Scripting / 红果')
      } catch (error) {
        if (!request.signal.aborted) await Dialog.alert(errorMessage(error))
      } finally {
        if (!request.signal.aborted) setSaving(false)
      }
    }

    async function recover(failure: string) {
      if (request.signal.aborted || stopped || opening) return
      save()
      if (active && active.currentTime > 0) resume = active.currentTime
      if (!triedLocal && prepared?.materialize) {
        triedLocal = true
        opening = true
        const prepareFile = prepared.materialize
        stopNative()
        setPlayer(null)
        setLoading(true)
        setMessage('正在缓冲本集…')
        await releaseMedia()
        try {
          const local = await prepareFile(request.signal)
          if (request.signal.aborted) {
            await local.release()
            return
          }
          await install(variants[routeIndex], local)
          return
        } catch (error) {
          if (request.signal.aborted) return
          failure = errorMessage(error)
        } finally {
          opening = false
        }
      }
      const action = recovery.next(routeIndex + 1 < variants.length)
      if (action === 'stop') {
        terminal(`自动恢复未成功，请检查网络后重试，也可换一集。${failure}`)
        return
      }
      setLoading(true)
      if (action === 'alternative') {
        setMessage('正在切换备用线路…')
        routeIndex++
        await install(variants[routeIndex])
      } else {
        setMessage('正在重新获取播放地址…')
        opening = true
        stopNative()
        setPlayer(null)
        try {
          const plan = await provider.resolve(detail.drama, episode, request.signal)
          if (request.signal.aborted) return
          selectPlan(plan)
          await install(variants[0])
        } catch (error) {
          terminal(errorMessage(error))
        } finally {
          opening = false
        }
      }
    }

    const sceneChanged = (phase: ScenePhase) => {
      foreground = phase === 'active'
      lastProgress = Date.now()
      if (!foreground) save()
    }
    AppEvents.scenePhase.addListener(sceneChanged)
    const saveTimer = setInterval(() => {
      if (active?.timeControlStatus === TimeControlStatus.playing) save()
    }, 2000)
    const healthTimer = setInterval(() => {
      if (!ready || !active || stopped || opening) return
      const position = active.currentTime
      if (reachedEnd && active.timeControlStatus === TimeControlStatus.playing && position < active.duration - 2)
        reachedEnd = false
      const now = Date.now()
      if (
        preloader &&
        !warmed &&
        active.duration > 0 &&
        position >= active.duration * 0.75 &&
        library().preferences.autoNext
      ) {
        warmed = true
        const next = detail.episodes.find(item => item.number === episode.number + 1)
        if (next) preloader.warm(detail.drama, next)
      }
      if (!foreground || active.timeControlStatus === TimeControlStatus.paused || position !== lastPosition) {
        lastPosition = position
        lastProgress = now
      } else if (now - lastProgress >= 20000) scheduleRecovery('视频缓冲停滞')
    }, 1000)
    void (async () => {
      try {
        const cached = preloader ? await preloader.take(detail.drama, episode, request.signal) : null
        if (request.signal.aborted) {
          await cached?.prepared.release()
          return
        }
        const plan = cached?.plan || (await provider.resolve(detail.drama, episode, request.signal))
        if (request.signal.aborted) return
        selectPlan(plan)
        await install(variants[0], cached?.prepared)
      } catch (error) {
        terminal(errorMessage(error))
      }
    })()

    return () => {
      save()
      request.abort()
      stopped = true
      generation++
      clearInterval(saveTimer)
      clearInterval(healthTimer)
      clearTimeout(errorTimer)
      AppEvents.scenePhase.removeListener(sceneChanged)
      callbacks.visibility = undefined
      const releaseAudio = owner === owned && owned !== null
      stopNative()
      void releaseMedia()
      if (releaseAudio) void Promise.resolve(SharedAudioSession.setActive(false)).catch(() => {})
    }
  }, [detail.drama.id, episode.id, attempt])

  const next = detail.episodes.find(item => item.number === episode.number + 1)
  const previous = detail.episodes.find(item => item.number === episode.number - 1)
  return (
    <VStack
      spacing={full ? 0 : 10}
      frame={full ? { maxWidth: 'infinity', maxHeight: 'infinity' } : undefined}
      background={full ? 'black' : theme.card}
      foregroundStyle={full ? 'white' : theme.text}
      tint={full ? 'white' : theme.accent}
      onAppear={() => callbacks.visibility?.(true)}
      onDisappear={() => callbacks.visibility?.(false)}
    >
      {player ? (
        <ZStack
          frame={full ? { maxWidth: 'infinity', maxHeight: 'infinity' } : { height: compact ? 330 : 280 }}
          background="black"
          onTapGesture={clean ? showTools : undefined}
        >
          <AVPlayerView
            player={player}
            pipStatus={pipStatus}
            allowsHitTesting={!clean}
            allowsPictureInPicturePlayback
            canStartPictureInPictureAutomaticallyFromInline
            showsPlaybackControls={!clean}
            videoGravity={fill ? 'resizeAspectFill' : 'resizeAspect'}
          />
          {messages?.length ? <Overlay player={player} rows={messages} /> : null}
        </ZStack>
      ) : null}
      {loading ? <Loading title={message} /> : null}
      {error ? <Notice message={error} retry={() => setAttempt(value => value + 1)} /> : null}
      <HStack
        spacing={12}
        padding={clean ? 0 : { leading: 14, trailing: 14, bottom: 8 }}
        frame={clean ? { height: 0 } : undefined}
        opacity={clean ? 0 : 1}
        allowsHitTesting={!clean}
      >
        {!clean ? (
          <Button
            title="上一集"
            labelStyle="iconOnly"
            systemImage="backward.end.fill"
            disabled={!previous}
            action={() => {
              if (previous) onNext(previous)
            }}
          />
        ) : null}
        {!clean ? (
          <Text lineLimit={1} font="subheadline" fontWeight="semibold">
            {episode.title}
          </Text>
        ) : null}
        {!clean ? (
          <Button
            title={next ? '下一集' : '下一季'}
            labelStyle="iconOnly"
            systemImage="forward.end.fill"
            disabled={!next && !onSeason}
            action={() => {
              if (next) onNext(next)
              else onSeason?.()
            }}
          />
        ) : null}
        <Spacer minLength={0} />
        {toggleDanmaku ? (
          <Button
            title={messages ? '关弹幕' : '开弹幕'}
            systemImage={messages ? 'text.bubble.fill' : 'text.bubble'}
            labelStyle="iconOnly"
            keyboardShortcut={shortcut('danmaku')}
            action={toggleDanmaku}
          />
        ) : null}
        {clean ? (
          <Button title="退出清屏" keyboardShortcut={shortcut('clean')} action={showTools} />
        ) : (
          <Menu title={rate + '×'}>
            {[0.75, 1, 1.25, 1.5, 2].map(speed => (
              <Button
                key={speed}
                title={speed + '×'}
                action={() =>
                  perform(() => {
                    setPreferences({ ...library().preferences, rate: speed })
                    setRate(speed)
                    if (player?.timeControlStatus === TimeControlStatus.playing) player.rate = speed
                  })
                }
              />
            ))}
          </Menu>
        )}
        {!clean ? (
          <Menu title="播放选项" labelStyle="iconOnly" systemImage="ellipsis.circle">
            <Button
              title="清屏"
              keyboardShortcut={shortcut('clean')}
              action={() => display?.setMode('clean')}
              disabled={!player}
            />
            {full ? (
              <Button
                title={fill ? '完整画面' : '填满屏幕'}
                action={() => perform(() => setPreferences({ ...library().preferences, fillScreen: !fill }))}
              />
            ) : null}
            <Menu title={route || '清晰度'} disabled={loading || !player || saving}>
              {qualities.map((quality, index) => (
                <Button key={quality} title={quality} action={() => callbacks.switchTo?.(index)} />
              ))}
            </Menu>
            <Button
              title={saving ? '保存中…' : detail.extras?.canDownload ? '下载本集' : '暂不支持下载'}
              systemImage="arrow.down.circle"
              keyboardShortcut={shortcut('download')}
              disabled={loading || !player || saving || !detail.extras?.canDownload}
              action={() => callbacks.save?.()}
            />
            <Button title="重新取流" action={() => setAttempt(value => value + 1)} disabled={loading || saving} />
          </Menu>
        ) : null}
        {display && !clean ? (
          <Button
            title={full ? '退出全屏' : '全屏'}
            systemImage={full ? 'arrow.down.right.and.arrow.up.left' : 'arrow.up.left.and.arrow.down.right'}
            labelStyle="iconOnly"
            action={() => display.setMode(full ? 'inline' : 'full')}
          />
        ) : null}
        {!full ? <Button title="关闭播放器" systemImage="xmark.circle" labelStyle="iconOnly" action={onClose} /> : null}
      </HStack>
      {clean && (error || loading) ? <Button title="退出清屏" action={showTools} /> : null}
    </VStack>
  )
}
