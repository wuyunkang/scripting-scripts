import { Button, List, Picker, Section, Text, useState } from 'scripting'
import { perform } from './components'

const storageKey = 'guo.keyboard'
const bindings = {
  previous: ['上一个', 'w'],
  next: ['下一个', 's'],
  change: ['换一部', 'n'],
  follow: ['追剧', 'c'],
  episodes: ['选集', 'e'],
  season: ['下一季', 'e'],
  comments: ['评论', 'x'],
  download: ['下载本集', 'v'],
  clean: ['清屏', 'j'],
  danmaku: ['弹幕', 'b']
} as const
type Command = keyof typeof bindings
type Key =
  | 'a'
  | 'b'
  | 'c'
  | 'd'
  | 'e'
  | 'f'
  | 'g'
  | 'h'
  | 'i'
  | 'j'
  | 'k'
  | 'l'
  | 'm'
  | 'n'
  | 'o'
  | 'p'
  | 'q'
  | 'r'
  | 's'
  | 't'
  | 'u'
  | 'v'
  | 'w'
  | 'x'
  | 'y'
  | 'z'
type Preferences = Partial<Record<Command, Key>>
const commands = Object.keys(bindings) as Command[]
const letters = Array.from('abcdefghijklmnopqrstuvwxyz') as Key[]

function readKeys() {
  return Storage.get<Preferences>(storageKey) || {}
}

export function shortcut(command: Command, preferences = readKeys()) {
  const value = preferences[command]
  const key = value && letters.includes(value) ? value : bindings[command][1]
  const modifiers: 'shift'[] = command === 'season' ? ['shift'] : []
  return { key, modifiers }
}

function save(preferences: Preferences) {
  if (!Storage.set(storageKey, preferences)) throw Error('无法保存快捷键')
  return preferences
}

export function assignKey(command: Command, key: Key) {
  if (!letters.includes(key)) throw Error('请选择英文字母')
  const prefs = readKeys()
  const conflict = commands.find(
    other => command !== other && (other === 'season') === (command === 'season') && shortcut(other, prefs).key === key
  )
  if (conflict) throw Error(key.toUpperCase() + ' 已用于「' + bindings[conflict][0] + '」')
  return save({ ...prefs, [command]: key })
}

export function resetKeys() {
  return save({})
}

export function moveCursor(index: number, distance: number, count: number) {
  return Math.max(0, Math.min(index + distance, count - 1))
}

export function ShortcutsView() {
  const [prefs, setPrefs] = useState(readKeys)
  return (
    <List navigationTitle="快捷键" listStyle="insetGroup">
      <Section>
        {commands.map(command => (
          <Picker
            key={command}
            title={bindings[command][0]}
            pickerStyle="menu"
            value={shortcut(command, prefs).key}
            onChanged={(key: string) => perform(() => setPrefs(assignKey(command, key as Key)))}
          >
            {letters.map(key => (
              <Text key={key} tag={key}>
                {(command === 'season' ? '⇧ ' : '') + key.toUpperCase()}
              </Text>
            ))}
          </Picker>
        ))}
      </Section>
      <Button title="恢复默认快捷键" action={() => perform(() => setPrefs(resetKeys()))} />
    </List>
  )
}
