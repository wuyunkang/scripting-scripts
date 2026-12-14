import { Button, List, Menu, NavigationLink, Picker, Section, Text, Toggle, useState } from 'scripting'
import { ShortcutsView } from '../shortcuts'
import { verifyOnline } from '../diagnostics'
import { perform } from '../components'
import { clearSearches, removeHistory, setPreferences, useLibrary } from '../store'
import { currentAccount, login, logout, sync } from '../account'
import { flush, startSync, stopSync, syncEnabled } from '../sync'
import { verifyMediaEngine } from '../tests/device_verify'
import { DownloadsView } from './Downloads'

function AccountSection() {
  const [account, setAccount] = useState(currentAccount)
  const [enabled, setEnabled] = useState(syncEnabled)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState(Storage.get<string>('guo.cloud.warning') || '')
  function run(action: () => Promise<void>) {
    return perform(async () => {
      if (busy) return
      setBusy(true)
      setNote('')
      try {
        await action()
      } finally {
        setBusy(false)
        setAccount(currentAccount())
        setEnabled(syncEnabled())
      }
    })
  }
  async function pull() {
    await flush()
    setNote(await sync())
    Storage.remove('guo.cloud.warning')
  }
  return (
    <Section header={<Text>{account?.name || '红果账号'}</Text>}>
      {!account ? (
        <Button
          title={busy ? '正在登录…' : '登录红果'}
          systemImage="person.crop.circle"
          disabled={busy}
          action={() => run(login)}
        />
      ) : null}
      {account ? (
        <Toggle
          title="双向同步追剧、预约和进度"
          value={enabled}
          disabled={busy}
          onChanged={v =>
            run(async () => {
              if (!Storage.set('guo.cloud.enabled', v)) throw Error('无法更新同步设置')
              if (v) {
                startSync()
                await pull()
              } else stopSync()
            })
          }
        />
      ) : null}
      {account ? (
        <Button
          title={busy ? '同步中…' : '拉取云端记录'}
          systemImage="arrow.triangle.2.circlepath"
          disabled={busy}
          action={() => run(pull)}
        />
      ) : null}
      {account && note ? (
        <Text font="footnote" foregroundStyle="secondaryLabel">
          {note}
        </Text>
      ) : null}
      {account ? (
        <Button
          title="退出登录"
          role="destructive"
          disabled={busy}
          action={() =>
            run(async () => {
              logout()
              stopSync()
              Storage.remove('guo.cloud.warning')
            })
          }
        />
      ) : null}
    </Section>
  )
}

export function SettingsView() {
  const state = useLibrary()
  const [checking, setChecking] = useState(false)
  function check(run: () => Promise<string>) {
    return perform(async () => {
      if (checking) return
      setChecking(true)
      try {
        await Dialog.alert(await run())
      } finally {
        setChecking(false)
      }
    })
  }
  const prefs = state.preferences
  return (
    <List navigationTitle="设置" listStyle="insetGroup">
      <AccountSection />
      <Section header={<Text>播放</Text>}>
        <Picker
          title="默认倍速"
          value={prefs.rate}
          onChanged={(rate: number) => perform(() => setPreferences({ ...prefs, rate }))}
        >
          {[0.75, 1, 1.25, 1.5, 2].map(rate => (
            <Text key={rate} tag={rate}>
              {rate}×
            </Text>
          ))}
        </Picker>
        <Toggle
          title="自动连播"
          value={prefs.autoNext}
          onChanged={autoNext => perform(() => setPreferences({ ...prefs, autoNext }))}
        />
        <Toggle
          title="自动连播下一季"
          disabled={!prefs.autoNext}
          value={prefs.autoNextSeason !== false}
          onChanged={autoNextSeason => perform(() => setPreferences({ ...prefs, autoNextSeason }))}
        />
        <Toggle
          title="显示弹幕"
          value={!!prefs.danmaku}
          onChanged={danmaku => perform(() => setPreferences({ ...prefs, danmaku }))}
        />
        <NavigationLink title="下载管理" destination={<DownloadsView />} />
        <NavigationLink title="快捷键" destination={<ShortcutsView />} />
      </Section>
      <Section header={<Text>本机</Text>}>
        <Button
          title="清空搜索记录"
          disabled={!state.recentSearches.length}
          action={() =>
            perform(async () => {
              if (await Dialog.confirm('清空最近搜索记录？')) clearSearches()
            })
          }
        />
        <Button
          title="清空观看历史"
          disabled={!state.history.length}
          action={() =>
            perform(async () => {
              if (await Dialog.confirm('清空本机观看历史？追剧单会保留。')) removeHistory()
            })
          }
        />
      </Section>
      <Section footer={<Text>红果鉴 2.1.1</Text>}>
        <Menu title={checking ? '正在检查…' : '检查播放器'} systemImage="play.rectangle" disabled={checking}>
          <Button title="在线播放" action={() => check(verifyOnline)} />
          <Button title="本地解码" action={() => check(verifyMediaEngine)} />
        </Menu>
        <Button
          title="重置匿名设备"
          action={() =>
            perform(async () => {
              if (!(await Dialog.confirm('重新生成匿名设备标识？登录和追剧记录会保留。'))) return
              Storage.remove('guo.v1.device')
              Keychain.remove('guo.sdk.guest.1')
            })
          }
        />
      </Section>
    </List>
  )
}
