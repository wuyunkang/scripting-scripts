import {
  AbortController,
  Button,
  HStack,
  LazyVStack,
  Picker,
  Spacer,
  Text,
  TextField,
  VStack,
  useEffect,
  useState
} from 'scripting'
import type { Comment, CommentTarget } from '../extras'
import { comments, loadTimeline } from '../extras_api'
import { sendDanmaku } from '../account'
import { Loading, Notice, perform } from '../components'
import { errorMessage } from '../parse'
import { timeLabel } from '../store'
import { theme } from '../theme'

function commentAge(timestamp: number) {
  const elapsed = Math.max(0, Date.now() - timestamp)
  if (elapsed < 60000) return '刚刚'
  if (elapsed < 3600000) return Math.floor(elapsed / 60000) + '分钟前'
  if (elapsed < 86400000) return Math.floor(elapsed / 3600000) + '小时前'
  const date = new Date(timestamp)
  const year = date.getFullYear()
  return (year === new Date().getFullYear() ? '' : year + '年') + (date.getMonth() + 1) + '月' + date.getDate() + '日'
}

function Thread({ target }: { target: CommentTarget }) {
  const [rows, setRows] = useState<Comment[]>([])
  const [expanded, setExpanded] = useState('')
  const [page, setPage] = useState({ cursor: '', revision: 0 })
  const [next, setNext] = useState('')
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  useEffect(() => {
    const request = new AbortController()
    setBusy(true)
    setError('')
    comments(target, page.cursor, 0, request.signal)
      .then(result => {
        if (request.signal.aborted) return
        setRows(old => {
          const all = new Map(old.map(row => [row.id, row]))
          for (const row of result.items) all.set(row.id, row)
          return Array.from(all.values())
        })
        setNext(result.cursor)
      })
      .catch(e => {
        if (!request.signal.aborted) setError(errorMessage(e))
      })
      .finally(() => {
        if (!request.signal.aborted) setBusy(false)
      })
    return () => request.abort()
  }, [page])

  return (
    <LazyVStack alignment="leading" spacing={14}>
      {rows.map(row => (
        <VStack
          key={row.id}
          alignment="leading"
          spacing={7}
          padding={12}
          frame={{ maxWidth: 'infinity', alignment: 'leading' }}
          background={target.parent ? theme.background : theme.card}
          clipShape={{ type: 'rect', cornerRadius: 12 }}
        >
          <HStack foregroundStyle={theme.secondary} font="caption">
            <Text lineLimit={1}>{row.replyTo ? row.author + ' 回复 ' + row.replyTo : row.author}</Text>
            {row.score && !target.episode ? <Text foregroundStyle={theme.accent}>{row.score} 分</Text> : null}
            <Spacer />
            {row.createdAt ? <Text lineLimit={1}>{commentAge(row.createdAt)}</Text> : null}
            {row.likes > 0 ? <Text>{row.likes} 赞</Text> : null}
          </HStack>
          <Text font="subheadline">{row.text}</Text>
          {!target.parent && row.replies ? (
            <Button
              title={expanded === row.id ? '收起回复' : row.replies + ' 条回复'}
              font="caption"
              action={() => setExpanded(expanded === row.id ? '' : row.id)}
            />
          ) : null}
          {expanded === row.id ? <Thread key={row.id} target={{ ...target, parent: row.id }} /> : null}
        </VStack>
      ))}
      {busy ? (
        <Loading />
      ) : error ? (
        <Notice message={error} retry={() => setPage({ ...page, revision: page.revision + 1 })} />
      ) : next ? (
        <Button title="查看更多" action={() => setPage({ cursor: next, revision: 0 })} />
      ) : !rows.length ? (
        <Notice message={target.parent ? '暂无回复' : '暂无评论'} />
      ) : null}
    </LazyVStack>
  )
}

export function Discussion({ series, episode }: { series: string; episode?: string }) {
  const [scope, setScope] = useState(episode ? 'episode' : 'series')
  const selected = scope === 'episode' ? episode : undefined
  return (
    <VStack spacing={12}>
      {episode ? (
        <Picker title="评论" value={scope} onChanged={setScope} pickerStyle="segmented">
          <Text tag="episode">本集</Text>
          <Text tag="series">剧评</Text>
        </Picker>
      ) : null}
      <Thread key={selected || series} target={{ series, episode: selected }} />
    </VStack>
  )
}

export function useTimeline(
  series: string,
  episode: string | undefined,
  duration: number | undefined,
  enabled: boolean
) {
  const [rows, setRows] = useState<Comment[]>([])
  const [posted, setPosted] = useState<Comment[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    setRows([])
    setPosted([])
    setError('')
  }, [series, episode])
  useEffect(() => {
    if (!episode || !enabled) return
    const request = new AbortController()
    setBusy(true)
    setError('')
    loadTimeline({ series, episode, duration }, setRows, request.signal)
      .catch(e => {
        if (!request.signal.aborted) setError(errorMessage(e))
      })
      .finally(() => {
        if (!request.signal.aborted) setBusy(false)
      })
    return () => request.abort()
  }, [series, episode, enabled, revision])
  const add = (text: string, seconds: number) =>
    setPosted(old => [
      ...old,
      {
        id: UUID.string(),
        author: '我',
        text,
        at: Math.round(seconds * 1000),
        likes: 0,
        replies: 0,
        score: ''
      }
    ])
  return {
    rows: posted.length ? [...rows, ...posted].sort((a, b) => a.at! - b.at!) : rows,
    busy,
    error,
    retry: () => setRevision(count => count + 1),
    add
  }
}

export function DanmakuPanel({
  series,
  episode,
  player,
  timeline
}: {
  series: string
  episode: string
  player: AVPlayer | null
  timeline: ReturnType<typeof useTimeline>
}) {
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [alive] = useState(() => new AbortController())
  useEffect(() => () => alive.abort(), [])
  const send = async () => {
    const line = text.trim()
    if (!player || !line || sending) return
    const seconds = player.currentTime
    setSending(true)
    try {
      await sendDanmaku(series, episode, seconds, line)
      if (!alive.signal.aborted) {
        timeline.add(line, seconds)
        setText('')
      }
    } finally {
      if (!alive.signal.aborted) setSending(false)
    }
  }
  return (
    <LazyVStack spacing={12} alignment="leading">
      <HStack>
        <TextField title="发条弹幕" value={text} onChanged={setText} disabled={sending} />
        <Button
          title={sending ? '发送中' : '发送'}
          disabled={!player || sending || !text.trim()}
          action={() => perform(send)}
        />
      </HStack>
      {timeline.rows.map(row => (
        <Button
          key={row.id}
          buttonStyle="plain"
          disabled={!player}
          action={() => {
            if (player) player.currentTime = row.at! / 1000
          }}
        >
          <HStack spacing={12}>
            <Text foregroundStyle={theme.accent} font="caption">
              {timeLabel(row.at! / 1000)}
            </Text>
            <Text font="subheadline" lineLimit={2}>
              {row.text}
            </Text>
            <Spacer />
          </HStack>
        </Button>
      ))}
      {timeline.busy ? (
        <Loading title="正在加载弹幕…" />
      ) : timeline.error ? (
        <Notice message={timeline.error} retry={timeline.retry} />
      ) : !timeline.rows.length ? (
        <Notice message="暂无弹幕" />
      ) : null}
    </LazyVStack>
  )
}
