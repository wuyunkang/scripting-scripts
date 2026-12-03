import {
  AppEvents,
  NavigationStack,
  Notification,
  Picker,
  Rectangle,
  Script,
  Tab,
  TabView,
  Text,
  VStack,
  Widget,
  useEffect,
  useRef,
  useState
} from 'scripting'
import { i18n } from '../i18n'
import { AccountList } from './AccountList'
import { GiftCardWallet } from './GiftCardWallet'
import { FavoriteList } from './FavoriteList'
import {
  loadAccounts,
  loadEntries,
  loadFavorites,
  loadGiftCards,
  loadSettings,
  loadTFItems,
  getCurrentAccountId,
  saveAccounts,
  saveEntries,
  saveFavorites,
  saveGiftCards,
  saveSettings,
  saveTFItems,
  setCurrentAccountId
} from '../store'
import { clearGiftCode, clearPassword } from '../credentials'
import { advanceEntry, isBillable } from '../billing'
import { rescheduleAll } from '../notifications'
import { renderReminder } from '../notify_text'
import { newFavorite, unlinkAccount, unlinkEntry } from '../favorites'
import { loadAppRefs, saveAppRefs } from '../store'
import type { EntryDraft } from './EntryEditor'
import type {
  Account,
  AppRef,
  Entry,
  Favorite,
  GiftCard,
  Settings,
  TFItem
} from '../types'

type AppMode = 'standalone' | 'homeTab'
type HomeSection = 'accounts' | 'favorites' | 'wallet'

function replaceIfChanged<T>(
  setter: (updater: (prev: T) => T) => void,
  next: T
) {
  setter((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
}

/**
 * Owns all persisted state. Following the repo convention, state lives in one
 * top-level `useState` per collection and flows down as props — no Context, no
 * store singleton — with `useEffect` mirroring each change into `Storage` and
 * refreshing the widget.
 */
export function App({
  mode = Script.env === 'home_screen' ? 'homeTab' : 'standalone'
}: {
  mode?: AppMode
} = {}) {
  const isHomeTab = mode === 'homeTab'
  const [homeSection, setHomeSection] = useState<HomeSection>('accounts')
  const [accounts, setAccounts] = useState<Account[]>(() => loadAccounts())
  /**
   * FR-SUB-05: a billing date in the past means the charge already happened, so
   * it is rolled forward at launch rather than lingering as a false "overdue".
   * Done in the initializer so nothing ever renders the stale date.
   */
  const [entries, setEntries] = useState<Entry[]>(() =>
    loadEntries().map((entry) => advanceEntry(entry))
  )
  const [appRefs, setAppRefs] = useState<Record<string, AppRef>>(() => loadAppRefs())
  const [tfItems, setTFItems] = useState<TFItem[]>(() => loadTFItems())
  const [giftCards, setGiftCards] = useState<GiftCard[]>(() => loadGiftCards())
  const [favorites, setFavorites] = useState<Favorite[]>(() => loadFavorites())
  const [settings, setSettings] = useState<Settings>(() => loadSettings())
  const [currentId, setCurrentId] = useState<string | null>(() =>
    getCurrentAccountId()
  )

  useEffect(() => {
    saveAccounts(accounts)
    Widget.reloadAll()
  }, [accounts])

  useEffect(() => {
    saveEntries(entries)
    // The widget shows the next charge and the alert level, both of which are
    // derived from entries — not just from accounts.
    Widget.reloadAll()
  }, [entries])

  useEffect(() => {
    saveAppRefs(appRefs)
  }, [appRefs])

  useEffect(() => {
    saveTFItems(tfItems)
  }, [tfItems])

  useEffect(() => {
    saveGiftCards(giftCards)
  }, [giftCards])

  useEffect(() => {
    saveFavorites(favorites)
  }, [favorites])

  useEffect(() => {
    saveSettings(settings)
  }, [settings])

  useEffect(() => {
    setCurrentAccountId(currentId)
    Widget.reloadAll()
  }, [currentId])

  /**
   * FR-ALERT-07: rebuild the whole pending set whenever anything a reminder is
   * derived from moves. Balances, billing dates and the lead time all feed the
   * text and the timing, so a surviving stale reminder would state a number
   * that is no longer true.
   *
   * Runs strictly one at a time. `rescheduleAll` clears before it schedules, so
   * two overlapping runs would let the second one's clear wipe what the first
   * had already laid down and leave a partial set behind. A pending edit is
   * remembered and replayed once the run in flight finishes.
   */
  const rescheduling = useRef(false)
  const rescheduleQueued = useRef(false)

  const runReschedule = async (): Promise<number> => {
    if (rescheduling.current) {
      rescheduleQueued.current = true
      return -1
    }
    rescheduling.current = true
    let outcome
    try {
      outcome = await rescheduleAll(
        accounts,
        entries,
        settings.reminderLeadDays,
        (plan) => renderReminder(plan, accounts)
      )
    } finally {
      rescheduling.current = false
    }
    if (rescheduleQueued.current) {
      rescheduleQueued.current = false
      return runReschedule()
    }
    return outcome.scheduled
  }

  useEffect(() => {
    runReschedule()
  }, [accounts, entries, settings.reminderLeadDays])

  /**
   * `intent.tsx`, `widget.tsx`, and a separate run of `index.tsx` from the
   * Scripts tab all write to the same `Storage`. Re-reading on foreground and
   * when switching back to the Home tab keeps a resident instance from going
   * stale or overwriting external edits, while skipping unchanged collections
   * so plain tab switches do not churn Storage, widgets or reminders.
   */
  const syncFromStorage = () => {
    replaceIfChanged(setAccounts, loadAccounts())
    replaceIfChanged(
      setEntries,
      loadEntries().map((entry) => advanceEntry(entry))
    )
    replaceIfChanged(setAppRefs, loadAppRefs())
    replaceIfChanged(setTFItems, loadTFItems())
    replaceIfChanged(setGiftCards, loadGiftCards())
    replaceIfChanged(setFavorites, loadFavorites())
    replaceIfChanged(setSettings, loadSettings())
    replaceIfChanged(setCurrentId, getCurrentAccountId())
  }

  useEffect(() => {
    const listener = (phase: 'active' | 'inactive' | 'background') => {
      if (phase !== 'active') return
      syncFromStorage()
    }
    AppEvents.scenePhase.addListener(listener)
    return () => AppEvents.scenePhase.removeListener(listener)
  }, [])

  useEffect(() => {
    if (!isHomeTab || typeof Script.onHomeTabEvent !== 'function') return
    return Script.onHomeTabEvent((event) => {
      if (event === 'selected') {
        syncFromStorage()
      } else if (event === 'reselected') {
        setHomeSection('accounts')
      }
    })
  }, [isHomeTab])

  /**
   * FR-ALERT-06. A tapped reminder launches the script, and `Notification.current`
   * carries the ids we attached when scheduling, so the account that is about to
   * be charged is the one that opens.
   */
  const [launchAccountId] = useState<string | null>(() => {
    if (isHomeTab) return null
    const info = Notification.current
    const accountId = info?.request.content.userInfo?.accountId
    return typeof accountId === 'string' ? accountId : null
  })

  const upsertAccount = (account: Account) => {
    setAccounts((prev) => {
      const index = prev.findIndex((a) => a.id === account.id)
      if (index < 0) {
        return [...prev, { ...account, sortIndex: prev.length }]
      }
      const next = [...prev]
      next[index] = { ...account, sortIndex: prev[index].sortIndex }
      return next
    })
  }

  /**
   * Entries are deleted with their account: an entry records which account paid
   * for something, so it is meaningless once that account is gone. TestFlight
   * items only reference an account optionally, so they are unlinked instead,
   * and so are gift cards that were redeemed into it — the card is still spent.
   */
  const deleteAccount = (accountId: string) => {
    clearPassword(accountId)
    setAccounts((prev) => prev.filter((a) => a.id !== accountId))
    setEntries((prev) => prev.filter((e) => e.accountId !== accountId))
    setTFItems((prev) =>
      prev.map((t) => (t.accountId === accountId ? { ...t, accountId: undefined } : t))
    )
    setGiftCards((prev) =>
      prev.map((c) =>
        c.redeemedAccountId === accountId ? { ...c, redeemedAccountId: undefined } : c
      )
    )
    setFavorites((prev) => unlinkAccount(prev, accountId))
    setCurrentId((prev) => (prev === accountId ? null : prev))
  }

  const saveEntry = ({ entry, appRef }: EntryDraft) => {
    setEntries((prev) => {
      const index = prev.findIndex((e) => e.id === entry.id)
      if (index < 0) return [...prev, entry]
      const next = [...prev]
      next[index] = entry
      return next
    })
    // Cache the app's name and icon once, keyed by app id, so every list can
    // render it without another lookup.
    if (appRef != null) {
      setAppRefs((prev) => ({ ...prev, [appRef.appId]: appRef }))
    }
  }

  const deleteEntry = (entryId: string) => {
    setEntries((prev) => prev.filter((e) => e.id !== entryId))
    setFavorites((prev) => unlinkEntry(prev, entryId))
  }

  /** The app ref rides along so the favorite has a name and icon to show. */
  const saveFavorite = (favorite: Favorite, appRef?: AppRef) => {
    setFavorites((prev) => {
      const index = prev.findIndex((f) => f.appId === favorite.appId)
      if (index < 0) return [...prev, favorite]
      const next = [...prev]
      next[index] = favorite
      return next
    })
    if (appRef != null) {
      setAppRefs((prev) => ({ ...prev, [appRef.appId]: appRef }))
    }
  }

  const deleteFavorite = (appId: string) => {
    setFavorites((prev) => prev.filter((f) => f.appId !== appId))
  }

  /** The star on the price comparison: add with defaults, or remove. */
  const toggleFavorite = (on: boolean, appRef: AppRef) => {
    if (!on) {
      deleteFavorite(appRef.appId)
      return
    }
    setFavorites((prev) =>
      prev.some((f) => f.appId === appRef.appId)
        ? prev
        : [...prev, newFavorite(appRef.appId)]
    )
    setAppRefs((prev) => ({ ...prev, [appRef.appId]: appRef }))
  }

  /** After a restore, Storage is the truth and every in-memory copy is stale. */
  const reloadFromStorage = () => {
    setAccounts(loadAccounts())
    setEntries(loadEntries().map((entry) => advanceEntry(entry)))
    setAppRefs(loadAppRefs())
    setTFItems(loadTFItems())
    setGiftCards(loadGiftCards())
    setFavorites(loadFavorites())
    setSettings(loadSettings())
    setCurrentId(getCurrentAccountId())
  }

  const saveTFItem = (item: TFItem) => {
    setTFItems((prev) => {
      const index = prev.findIndex((t) => t.id === item.id)
      if (index < 0) return [...prev, item]
      const next = [...prev]
      next[index] = item
      return next
    })
  }

  const deleteTFItem = (id: string) => {
    setTFItems((prev) => prev.filter((t) => t.id !== id))
  }

  const saveGiftCard = (card: GiftCard) => {
    setGiftCards((prev) => {
      const index = prev.findIndex((c) => c.id === card.id)
      if (index < 0) return [...prev, card]
      const next = [...prev]
      next[index] = card
      return next
    })
  }

  /** The code goes with the card: an orphaned Keychain entry is still money. */
  const deleteGiftCards = (ids: string[]) => {
    for (const id of ids) clearGiftCode(id)
    const gone = new Set(ids)
    setGiftCards((prev) => prev.filter((c) => !gone.has(c.id)))
  }

  const reorderAccounts = (ids: string[]) => {
    setAccounts((prev) => {
      const byId = new Map(prev.map((a) => [a.id, a]))
      const ordered: Account[] = []
      ids.forEach((id, index) => {
        const account = byId.get(id)
        if (account != null) {
          ordered.push({ ...account, sortIndex: index })
          byId.delete(id)
        }
      })
      // Anything the drag did not mention keeps its relative order at the end.
      for (const leftover of byId.values()) {
        ordered.push({ ...leftover, sortIndex: ordered.length })
      }
      return ordered
    })
  }

  const renderAccounts = (embedded: boolean) => (
    <AccountList
      key={embedded ? 'accounts' : undefined}
      accounts={accounts}
      entries={entries}
      appRefs={appRefs}
      tfItems={tfItems}
      currentAccountId={currentId}
      settings={settings}
      onUpsert={upsertAccount}
      onDelete={deleteAccount}
      onReorder={reorderAccounts}
      onSetCurrent={(id) => setCurrentId(id)}
      onSettingsChange={setSettings}
      onSaveEntry={saveEntry}
      onDeleteEntry={deleteEntry}
      onReschedule={runReschedule}
      hasUpcoming={entries.some(isBillable)}
      launchAccountId={launchAccountId}
      onSaveTFItem={saveTFItem}
      onDeleteTFItem={deleteTFItem}
      onSaveGiftCard={saveGiftCard}
      onDeleteGiftCards={deleteGiftCards}
      onRestored={reloadFromStorage}
      onSaveFavorite={saveFavorite}
      onDeleteFavorite={deleteFavorite}
      onToggleFavorite={toggleFavorite}
      embedded={embedded}
    />
  )

  const renderFavorites = (embedded: boolean) => (
    <FavoriteList
      key={embedded ? 'favorites' : undefined}
      favorites={favorites}
      accounts={accounts}
      entries={entries}
      appRefs={appRefs}
      onSave={saveFavorite}
      onRemove={deleteFavorite}
      onSaveEntry={saveEntry}
      embedded={embedded}
    />
  )

  const renderWallet = (embedded: boolean) => (
    <GiftCardWallet
      key={embedded ? 'wallet' : undefined}
      cards={giftCards}
      accounts={accounts}
      currentId={currentId}
      introSeen={settings.switchGuideIntroSeen}
      onSaveCard={saveGiftCard}
      onDeleteCards={deleteGiftCards}
      onUpsertAccount={upsertAccount}
      onSetCurrent={(id) => setCurrentId(id)}
      onIntroSeen={() =>
        setSettings((prev) => ({ ...prev, switchGuideIntroSeen: true }))
      }
      embedded={embedded}
    />
  )

  if (isHomeTab) {
    return (
      <NavigationStack>
        <VStack
          spacing={0}
          navigationTitle={i18n.appTitle}
          navigationBarTitleDisplayMode="inline"
          background={<Rectangle fill="systemGroupedBackground" ignoresSafeArea />}
          safeAreaInset={{
            top: {
              spacing: 0,
              content: (
                <VStack
                  padding={{ horizontal: 16, top: 6, bottom: 8 }}
                  background="systemGroupedBackground"
                >
                  <Picker
                    title={i18n.appTitle}
                    value={homeSection}
                    onChanged={(value: string) => {
                      if (
                        value === 'accounts' ||
                        value === 'favorites' ||
                        value === 'wallet'
                      ) {
                        setHomeSection(value)
                      }
                    }}
                    pickerStyle="segmented"
                  >
                    <Text tag="accounts">{i18n.accountsTitle}</Text>
                    <Text tag="favorites">{i18n.favoritesTab}</Text>
                    <Text tag="wallet">{i18n.walletTab}</Text>
                  </Picker>
                </VStack>
              )
            }
          }}
        >
          {homeSection === 'accounts'
            ? renderAccounts(true)
            : homeSection === 'favorites'
              ? renderFavorites(true)
              : renderWallet(true)}
        </VStack>
      </NavigationStack>
    )
  }

  return (
    <TabView>
      <Tab title={i18n.accountsTitle} systemImage="person.crop.circle">
        <NavigationStack>{renderAccounts(false)}</NavigationStack>
      </Tab>

      <Tab title={i18n.favoritesTab} systemImage="star">
        <NavigationStack>{renderFavorites(false)}</NavigationStack>
      </Tab>

      {/* Its own tab, fed straight from this state, so it is current whichever
          tab the last edit came from. */}
      <Tab title={i18n.walletTab} systemImage="giftcard">
        <NavigationStack>{renderWallet(false)}</NavigationStack>
      </Tab>
    </TabView>
  )
}
