import {
  AppEvents,
  Label,
  Navigation,
  NavigationStack,
  Notification,
  Script,
  Spacer,
  TabView,
  useEffect,
  useState
} from 'scripting'
import { DiscoverView } from './views/Discover'
import { LibraryView } from './views/Library'
import { SearchView } from './views/Search'
import { SettingsView } from './views/Settings'
import { errorMessage, numericID } from './parse'
import { theme } from './theme'
import { verifyMediaEngine } from './tests/device_verify'
import { verifyOnline } from './diagnostics'
import { BingeView, openLink } from './binge'
import { sync } from './account'
import { flush, startSync, stopSync, syncEnabled } from './sync'
import { refreshReservations } from './reminders'
import { pauseAll } from './downloads'
import { checkFollowUpdates, startFollowUpdates, useFollowUpdates } from './follow_updates'

function App() {
  const notice = Notification.current?.request.content.userInfo
  const [tab, setTab] = useState(notice?.library ? 3 : Script.queryParameters.binge === '1' ? 2 : 0)
  const { unread } = useFollowUpdates()
  useEffect(() => {
    const stopUpdates = startFollowUpdates()
    let last = 0
    const check = async () => {
      if (Date.now() - last < 5 * 60 * 1000) return
      last = Date.now()
      await refreshReservations().catch(() => {})
      if (syncEnabled()) await sync().catch(e => Storage.set('guo.cloud.warning', errorMessage(e)))
    }
    const phase = (state: string) => {
      if (state === 'active') {
        void check()
        void checkFollowUpdates().catch(() => {})
      }
      if (state === 'background') void flush()
    }
    AppEvents.scenePhase.addListener(phase)
    void check()
    return () => {
      stopUpdates()
      AppEvents.scenePhase.removeListener(phase)
    }
  }, [])
  return (
    <TabView tint={theme.accent} tabIndex={tab} onTabIndexChanged={setTab}>
      <NavigationStack tabItem={<Label title="发现" systemImage="square.grid.2x2" />}>
        <DiscoverView />
      </NavigationStack>
      <NavigationStack tabItem={<Label title="搜索" systemImage="magnifyingglass" />}>
        <SearchView />
      </NavigationStack>
      <NavigationStack tabItem={<Label title="刷剧" systemImage="play.rectangle.fill" />}>
        {tab === 2 ? <BingeView seed={[]} start={0} close={() => setTab(0)} /> : <Spacer />}
      </NavigationStack>
      <NavigationStack badge={unread || undefined} tabItem={<Label title="追剧" systemImage="heart" />}>
        <LibraryView reservationsFirst={!!notice?.library} />
      </NavigationStack>
      <NavigationStack tabItem={<Label title="设置" systemImage="gearshape" />}>
        <SettingsView />
      </NavigationStack>
    </TabView>
  )
}

async function main() {
  try {
    if (Script.queryParameters.verifyMedia === '1') return await Dialog.alert(await verifyMediaEngine())
    if (Script.queryParameters.verifyLive === '1') return await Dialog.alert(await verifyOnline())
    startSync()
    const series = String(Notification.current?.request.content.userInfo?.series || '')
    const url = numericID(series) ? 'https://hongguoduanju.com/detail?series_id=' + series : Script.queryParameters.url
    if (url && (await openLink(url))) return
    await Navigation.present({ element: <App /> })
  } catch (error) {
    await Dialog.alert(errorMessage(error))
  } finally {
    pauseAll()
    await flush().catch(() => {})
    stopSync()
    Script.exit()
  }
}
void main()
