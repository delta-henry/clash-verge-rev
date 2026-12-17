import './proxy-cards.scss'

import BoltRounded from '@mui/icons-material/BoltRounded'
import CloseRounded from '@mui/icons-material/CloseRounded'
import InboxRounded from '@mui/icons-material/InboxRounded'
import RefreshRounded from '@mui/icons-material/RefreshRounded'
import SearchRounded from '@mui/icons-material/SearchRounded'
import UnfoldLessRounded from '@mui/icons-material/UnfoldLessRounded'
import UnfoldMoreRounded from '@mui/icons-material/UnfoldMoreRounded'
import {
  Alert,
  alpha,
  Box,
  Button,
  CircularProgress,
  IconButton,
  InputAdornment,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material'
import { useTheme } from '@mui/material/styles'
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual'
import { useLockFn } from 'ahooks'
import { throttle } from 'lodash-es'
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useTranslation } from 'react-i18next'
import { updateProxyProvider } from 'tauri-plugin-mihomo-api'

import { BaseEmpty, BaseLoading } from '@/components/base'
import { useProfiles } from '@/hooks/use-profiles'
import { useProxySelection } from '@/hooks/use-proxy-selection'
import { useVerge } from '@/hooks/use-verge'
import {
  useAppRefreshers,
  useProxiesData,
  useSystemData,
} from '@/providers/app-data-context'
import { syncRuntimeProviders } from '@/services/cmds'
import delayManager from '@/services/delay'
import { mutate } from '@/services/mutate'
import { showNotice } from '@/services/notice-service'
import {
  findCurrentGroupMember,
  isInteractableMember,
  resolveMember,
  type ProxyGroupView,
  type ResolvedProxyMember,
} from '@/types/proxy-view'
import { debugLog } from '@/utils/debug'

import {
  buildGroupNameSet,
  buildProviderCardEntries,
  distributeIntoColumns,
  getCardGridColumnCount,
  matchesGroupSearch,
  matchesProviderSearch,
  partitionProxyGroups,
  type ProviderCardEntry,
  type ProxyGroupFolder,
  type ProxyViewTab,
} from './proxy-cards-model'
import type { ProxyChainItem } from './proxy-chain-model'
import { ProxyEmptyState } from './proxy-empty-state'
import {
  resolveEmptyListReason,
  resolveProxyListState,
} from './proxy-empty-state-model'
import { ProxyGroupCard } from './proxy-group-card'
import {
  DEFAULT_HOVER_DELAY,
  ProxyGroupNavigator,
} from './proxy-group-navigator'
import { ProxyProviderCard } from './proxy-provider-card'
import {
  DEFAULT_STATE,
  useHeadStateNew,
  type HeadState,
} from './use-head-state'
import { hasRenderableItems, useRenderList } from './use-render-list'

const ProxyGroupsChain = lazy(() =>
  import('./proxy-groups-chain').then((m) => ({
    default: m.ProxyGroupsChain,
  })),
)

const SCROLL_POSITIONS_KEY = 'proxy-scroll-positions'
const ACTIVE_TAB_KEY = 'proxy-active-tab'
const ACTIVE_FOLDER_KEY = 'proxy-active-folder'
const DEFAULT_LATENCY_TEST_URL = 'http://cp.cloudflare.com/generate_204'

type ScrollPositions = Record<string, number>
let scrollPositionsCache: ScrollPositions | undefined

// Scroll handling runs per frame and is throttled to 500ms writes; keep the
// parsed object so saves do not re-read and re-parse localStorage each time.
const readScrollPositions = (): ScrollPositions | undefined => {
  if (scrollPositionsCache) return scrollPositionsCache
  try {
    const raw = localStorage.getItem(SCROLL_POSITIONS_KEY)
    if (raw) scrollPositionsCache = JSON.parse(raw) as ScrollPositions
  } catch (e) {
    console.error('Error restoring scroll position:', e)
  }
  return scrollPositionsCache
}

const readInitialTab = (): ProxyViewTab => {
  try {
    const saved = localStorage.getItem(ACTIVE_TAB_KEY)
    if (saved === 'groups' || saved === 'providers') return saved
  } catch {
    // Ignore storage read errors in restricted environments.
  }
  return 'groups'
}

const readInitialFolder = (): ProxyGroupFolder => {
  try {
    const saved = localStorage.getItem(ACTIVE_FOLDER_KEY)
    if (saved === 'all' || saved === 'policy' || saved === 'node') return saved
  } catch {
    // Ignore storage read errors in restricted environments.
  }
  return 'all'
}

function useStableCallback<T extends (...args: any[]) => any>(fn: T): T {
  const ref = useRef(fn)
  ref.current = fn
  return useCallback((...args: Parameters<T>) => ref.current(...args), []) as T
}

interface Props {
  mode: string
  isChainMode?: boolean
  chainConfigItems?: ProxyChainItem[] | null
  onExitChainMode: () => void
}

function useEmptyRenderList() {
  const { isProxyViewError } = useProxiesData()
  const { runningMode } = useSystemData()

  return (
    <ProxyEmptyState
      reason={resolveEmptyListReason({ runningMode, isProxyViewError })}
    />
  )
}

function useProxyRenderState(
  mode: string,
  isChainMode: boolean,
  activeSelectedGroup: string | null,
) {
  const { verge } = useVerge()
  const { proxyView } = useProxiesData()
  const {
    renderList,
    onProxies,
    onHeadState: setListHeadState,
  } = useRenderList(mode, isChainMode, activeSelectedGroup)
  const scrollPositionKey = useMemo(
    () =>
      isChainMode
        ? `${mode}:chain:${activeSelectedGroup ?? 'all'}`
        : `${mode}:normal`,
    [activeSelectedGroup, isChainMode, mode],
  )

  const onHeadState = useCallback(
    (groupName: string, patch: Partial<HeadState>) => {
      if (patch.open) onProxies().catch(console.error)
      setListHeadState(groupName, patch)
    },
    [onProxies, setListHeadState],
  )

  const timeout = verge?.default_latency_timeout || 10000

  const handleCheckAll = useStableCallback(
    useLockFn(async (groupName: string) => {
      debugLog(`[ProxyGroups] 开始测试所有延迟，组: ${groupName}`)

      const group =
        proxyView?.groups.find(({ name }) => name === groupName) ??
        (proxyView?.global?.name === groupName ? proxyView.global : undefined)
      const occurrences =
        proxyView && group
          ? group.members.map((member, memberIndex) => ({
              memberIndex,
              member: resolveMember(proxyView, member),
            }))
          : []
      const interactable = occurrences
        .map(({ member }) => member)
        .filter(isInteractableMember)

      debugLog(`[ProxyGroups] 找到代理数量: ${interactable.length}`)

      const url = delayManager.getUrl(groupName)
      debugLog(`[ProxyGroups] 测试URL: ${url}, 超时: ${timeout}ms`)

      try {
        await delayManager.checkListDelay(interactable, groupName, timeout)
        debugLog(`[ProxyGroups] 延迟测试完成，组: ${groupName}`)
      } catch (error) {
        console.error(`[ProxyGroups] 延迟测试出错，组: ${groupName}`, error)
      } finally {
        onProxies().catch(console.error)
      }
    }),
  )

  const saveScrollPosition = useCallback(
    (scrollTop: number) => {
      const scrollPositions = readScrollPositions() ?? {}
      scrollPositions[scrollPositionKey] = scrollTop
      scrollPositionsCache = scrollPositions
      try {
        localStorage.setItem(
          SCROLL_POSITIONS_KEY,
          JSON.stringify(scrollPositions),
        )
      } catch (e) {
        console.error('Error saving scroll position:', e)
      }
    },
    [scrollPositionKey],
  )

  const getScrollPosition = useCallback(() => {
    const savedPositions = readScrollPositions()
    if (savedPositions) {
      const savedPosition = savedPositions[scrollPositionKey]
      return savedPosition ?? 0
    }
  }, [scrollPositionKey])

  return {
    verge,
    renderList,
    onProxies,
    onHeadState,
    setHeadState: setListHeadState,
    handleCheckAll,
    saveScrollPosition,
    getScrollPosition,
  }
}

function ChainProxyGroups(props: {
  mode: string
  chainConfigItems?: ProxyChainItem[] | null
  onExitChainMode: () => void
}) {
  const { mode, chainConfigItems, onExitChainMode } = props
  const { proxyView } = useProxiesData()
  const [selectedGroup, setSelectedGroup] = useState<string | null>(null)

  const availableGroups = useMemo(() => {
    const groups = proxyView?.groups
    if (!groups) return []
    return groups.filter(
      (group) => group.type === 'Selector' || group.type === 'URLTest',
    )
  }, [proxyView?.groups])

  const defaultRuleGroup = useMemo(() => {
    if (mode === 'rule' && availableGroups.length > 0) {
      return availableGroups[0].name
    }
    return null
  }, [availableGroups, mode])

  const activeSelectedGroup = selectedGroup ?? defaultRuleGroup
  const {
    renderList,
    onHeadState,
    handleCheckAll,
    getScrollPosition,
    saveScrollPosition,
  } = useProxyRenderState(mode, true, activeSelectedGroup)
  const emptyList = useEmptyRenderList()

  const parentRef = useRef<HTMLDivElement>(null)
  const scrollTopRef = useRef(0)
  const showScrollTopRef = useRef(false)
  const activeStickyIndexRef = useRef<number | null>(null)
  const [showScrollTop, setShowScrollTop] = useState(false)
  const stickyGroupIndexes = useMemo(
    () =>
      renderList.flatMap((item, index) =>
        item.type === 0 && !item.group.hidden ? [index] : [],
      ),
    [renderList],
  )

  const rangeExtractor = useCallback(
    (range: Parameters<typeof defaultRangeExtractor>[0]) => {
      let activeStickyIndex: number | undefined
      for (let i = stickyGroupIndexes.length - 1; i >= 0; i--) {
        if (stickyGroupIndexes[i] <= range.startIndex) {
          activeStickyIndex = stickyGroupIndexes[i]
          break
        }
      }
      activeStickyIndexRef.current = activeStickyIndex ?? null

      const indexes = defaultRangeExtractor(range)
      return activeStickyIndex == null || indexes.includes(activeStickyIndex)
        ? indexes
        : [activeStickyIndex, ...indexes]
    },
    [stickyGroupIndexes],
  )

  const virtualizer = useVirtualizer({
    count: renderList.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 56,
    overscan: 15,
    getItemKey: (index) => renderList[index]?.key ?? index,
    rangeExtractor,
  })
  const virtualItems = virtualizer.getVirtualItems()
  const activeStickyIndex = activeStickyIndexRef.current

  useLayoutEffect(() => {
    if (renderList.length === 0) return
    const node = parentRef.current
    if (!node) return

    const savedPosition = getScrollPosition()
    if (savedPosition !== undefined) {
      node.scrollTop = savedPosition
      scrollTopRef.current = savedPosition
      const nextShowScrollTop = savedPosition > 100
      showScrollTopRef.current = nextShowScrollTop
      queueMicrotask(() => setShowScrollTop(nextShowScrollTop))
    }
  }, [renderList.length, getScrollPosition])

  const saveScrollPositionThrottled = useMemo(
    () => throttle(saveScrollPosition, 500),
    [saveScrollPosition],
  )

  const handleScroll = useCallback(
    (event: Event) => {
      const target = event.target as HTMLElement | null
      const nextScrollTop = target?.scrollTop ?? 0
      const nextShowScrollTop = nextScrollTop > 100
      scrollTopRef.current = nextScrollTop

      if (showScrollTopRef.current !== nextShowScrollTop) {
        showScrollTopRef.current = nextShowScrollTop
        setShowScrollTop(nextShowScrollTop)
      }

      saveScrollPositionThrottled(nextScrollTop)
    },
    [saveScrollPositionThrottled],
  )

  useEffect(() => {
    const node = parentRef.current
    if (!node) return

    const listener = handleScroll as EventListener
    const options: AddEventListenerOptions = { passive: true }

    node.addEventListener('scroll', listener, options)

    return () => {
      saveScrollPosition(scrollTopRef.current)
      node.removeEventListener('scroll', listener, options)
    }
  }, [handleScroll, saveScrollPosition])

  const scrollToTop = useCallback(() => {
    parentRef.current?.scrollTo?.({
      top: 0,
      behavior: 'smooth',
    })
    scrollTopRef.current = 0
  }, [])

  const handleLocation = useStableCallback((groupName: string) => {
    // Flat (type 1) headers such as GLOBAL carry the same live group.
    const headerIndex = renderList.findIndex(
      (e) => (e.type === 0 || e.type === 1) && e.group?.name === groupName,
    )
    const now = renderList[headerIndex]?.group?.now
    if (!now) return

    const index = renderList.findIndex(
      (e) =>
        e.group?.name === groupName &&
        ((e.type === 2 && e.member?.member.ref.name === now) ||
          (e.type === 4 &&
            e.memberCol?.some(({ member }) => member.ref.name === now))),
    )

    if (index >= 0) {
      virtualizer.scrollToIndex(index, {
        align: 'center',
        behavior: 'smooth',
      })
    }
  })

  if (!hasRenderableItems(renderList)) return emptyList

  return (
    <Suspense fallback={<BaseLoading />}>
      <ProxyGroupsChain
        mode={mode}
        chainConfigItems={chainConfigItems}
        onExitChainMode={onExitChainMode}
        availableGroups={availableGroups}
        activeSelectedGroup={activeSelectedGroup}
        showScrollTop={showScrollTop}
        parentRef={parentRef}
        totalSize={virtualizer.getTotalSize()}
        virtualItems={virtualItems}
        renderList={renderList}
        activeStickyIndex={activeStickyIndex}
        measureElement={virtualizer.measureElement}
        onCheckAll={handleCheckAll}
        onHeadState={onHeadState}
        onLocation={handleLocation}
        onGroupSelect={setSelectedGroup}
        onScrollToTop={scrollToTop}
      />
    </Suspense>
  )
}

function NormalProxyGroups(props: { mode: string }) {
  const { mode } = props
  const { t } = useTranslation()
  const theme = useTheme()
  const isDark = theme.palette.mode === 'dark'
  const { verge } = useVerge()
  const { proxyView } = useProxiesData()
  const { refreshProxy } = useAppRefreshers()
  const [headStates, setListHeadState, setBatchHeadState] = useHeadStateNew()
  const emptyList = useEmptyRenderList()

  const [activeTab, setActiveTab] = useState<ProxyViewTab>(readInitialTab)
  const [activeFolder, setActiveFolder] =
    useState<ProxyGroupFolder>(readInitialFolder)
  const [searchQuery, setSearchQuery] = useState('')
  const [testingKeys, setTestingKeys] = useState<Record<string, boolean>>({})
  const [isTestingAll, setIsTestingAll] = useState(false)
  const [updatingProviders, setUpdatingProviders] = useState<
    Record<string, boolean>
  >({})
  const [isUpdatingAllProviders, setIsUpdatingAllProviders] = useState(false)
  const [maxColumnCount, setMaxColumnCount] = useState(() =>
    getCardGridColumnCount(
      typeof window !== 'undefined' ? window.innerWidth : 1024,
      3,
    ),
  )

  const scrollRef = useRef<HTMLDivElement>(null)
  const pendingRevealRef = useRef<string | null>(null)
  const cardElementsRef = useRef(new Map<string, HTMLDivElement>())
  const visibleCardKeysRef = useRef(new Set<string>())
  const [visibleCardKeys, setVisibleCardKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  )
  const observerRef = useRef<IntersectionObserver | null>(null)
  const hasIntersectionObserver = typeof IntersectionObserver !== 'undefined'

  const timeout = verge?.default_latency_timeout || 10000
  const enableGroupIcon = verge?.enable_group_icon ?? true
  const defaultLatencyUrl =
    verge?.default_latency_test?.trim() || DEFAULT_LATENCY_TEST_URL
  const checkLabel = t('shared.actions.check')
  const globalGroupName = proxyView?.global?.name
  const hasProxyView = Boolean(proxyView)

  const handleTabChange = useCallback((nextTab: ProxyViewTab) => {
    setActiveTab(nextTab)
    try {
      localStorage.setItem(ACTIVE_TAB_KEY, nextTab)
    } catch {
      // Ignore storage write errors in restricted environments.
    }
  }, [])

  const handleFolderChange = useCallback((nextFolder: ProxyGroupFolder) => {
    setActiveFolder(nextFolder)
    try {
      localStorage.setItem(ACTIVE_FOLDER_KEY, nextFolder)
    } catch {
      // Ignore storage write errors in restricted environments.
    }
  }, [])

  const registerCardElement = useCallback(
    (key: string, element: HTMLDivElement | null) => {
      const elements = cardElementsRef.current
      const previous = elements.get(key)
      if (previous === element) return
      if (previous) {
        observerRef.current?.unobserve(previous)
        elements.delete(key)
        visibleCardKeysRef.current.delete(key)
      }
      if (element) {
        element.dataset.visKey = key
        elements.set(key, element)
        observerRef.current?.observe(element)
      }
    },
    [],
  )

  useEffect(() => {
    if (!hasProxyView) return
    const root = scrollRef.current
    if (!root || typeof IntersectionObserver === 'undefined') return

    let rafId: number | null = null
    const flushVisible = () => {
      rafId = null
      setVisibleCardKeys(new Set(visibleCardKeysRef.current))
    }

    const observer = new IntersectionObserver(
      (entries) => {
        let changed = false
        const visible = visibleCardKeysRef.current
        for (const entry of entries) {
          // Never un-mark a card: swapping its body back to the estimated-height
          // placeholder shifts the cards that are still on screen.
          const key = (entry.target as HTMLElement).dataset.visKey
          if (!key || !entry.isIntersecting || visible.has(key)) continue
          visible.add(key)
          changed = true
        }
        if (changed && rafId === null) {
          rafId = requestAnimationFrame(flushVisible)
        }
      },
      {
        root,
        rootMargin: '350px 0px',
      },
    )

    observerRef.current = observer
    for (const element of cardElementsRef.current.values()) {
      observer.observe(element)
    }

    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId)
      observer.disconnect()
      if (observerRef.current === observer) {
        observerRef.current = null
      }
    }
  }, [hasProxyView])

  useEffect(() => {
    if (!hasProxyView) return
    const element = scrollRef.current
    if (!element || typeof ResizeObserver === 'undefined') return

    const observer = new ResizeObserver((entries) => {
      const next = entries[0]?.contentRect.width ?? element.clientWidth
      if (next <= 0) return
      const cols = getCardGridColumnCount(next, 3)
      setMaxColumnCount((prev) => (prev === cols ? prev : cols))
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [hasProxyView])

  const scrollPositionKey =
    activeTab === 'groups' && mode === 'rule'
      ? `${mode}:cards:${activeTab}:${activeFolder}`
      : `${mode}:cards:${activeTab}`

  const saveScrollPosition = useCallback(
    (scrollTop: number) => {
      const scrollPositions = readScrollPositions() ?? {}
      scrollPositions[scrollPositionKey] = scrollTop
      scrollPositionsCache = scrollPositions
      try {
        localStorage.setItem(
          SCROLL_POSITIONS_KEY,
          JSON.stringify(scrollPositions),
        )
      } catch (e) {
        console.error('Error saving scroll position:', e)
      }
    },
    [scrollPositionKey],
  )

  const saveScrollPositionThrottled = useMemo(
    () => throttle(saveScrollPosition, 500),
    [saveScrollPosition],
  )

  useLayoutEffect(() => {
    const element = scrollRef.current
    if (!element) return
    const saved = readScrollPositions()?.[scrollPositionKey] ?? 0
    element.scrollTop = saved
  }, [scrollPositionKey])

  useEffect(() => {
    const element = scrollRef.current
    if (!element) return

    // On a tab switch the element already holds the next tab's position by the
    // time this effect cleans up, so track the last one belonging to this tab.
    let lastScrollTop = element.scrollTop
    const handleScroll = () => {
      lastScrollTop = element.scrollTop
      saveScrollPositionThrottled(lastScrollTop)
    }

    element.addEventListener('scroll', handleScroll, { passive: true })
    return () => {
      saveScrollPositionThrottled.cancel()
      saveScrollPosition(lastScrollTop)
      element.removeEventListener('scroll', handleScroll)
    }
  }, [saveScrollPosition, saveScrollPositionThrottled])

  const onHeadState = useCallback(
    (groupName: string, patch: Partial<HeadState>) => {
      setListHeadState(groupName, patch)
    },
    [setListHeadState],
  )

  const groupNameSet = useMemo(() => buildGroupNameSet(proxyView), [proxyView])

  const groupByName = useMemo(() => {
    const map = new Map<string, ProxyGroupView>()
    if (!proxyView) return map
    if (proxyView.global) map.set(proxyView.global.name, proxyView.global)
    for (const group of proxyView.groups) {
      map.set(group.name, group)
    }
    return map
  }, [proxyView])

  const allPolicyGroups = useMemo(() => {
    if (!proxyView) return []
    if (mode === 'rule') {
      const groups =
        proxyView.groups.length || !proxyView.global
          ? proxyView.groups
          : [proxyView.global]
      return groups.filter((group) => !group.hidden)
    }
    const { global } = proxyView
    if (!global) return []
    const current = findCurrentGroupMember(proxyView, global)?.member
    return current?.kind === 'group' ? [global, current.group] : [global]
  }, [mode, proxyView])

  const partitionedGroups = useMemo(
    () => partitionProxyGroups(allPolicyGroups, groupNameSet),
    [allPolicyGroups, groupNameSet],
  )

  const folderPolicyGroups = useMemo(() => {
    if (mode !== 'rule') return allPolicyGroups
    if (activeFolder === 'policy') return partitionedGroups.policyGroups
    if (activeFolder === 'node') return partitionedGroups.nodeGroups
    return partitionedGroups.all
  }, [activeFolder, allPolicyGroups, mode, partitionedGroups])

  const allProviderEntries = useMemo(
    () => buildProviderCardEntries(proxyView),
    [proxyView],
  )

  const visiblePolicyGroups = useMemo(() => {
    if (!searchQuery.trim()) return folderPolicyGroups
    return folderPolicyGroups.filter((group) =>
      matchesGroupSearch(group, searchQuery),
    )
  }, [folderPolicyGroups, searchQuery])

  const getProviderDisplayName = useCallback(
    (entry: ProviderCardEntry) =>
      entry.kind === 'provider'
        ? entry.name
        : t('proxies.page.provider.builtinNodes'),
    [t],
  )

  const visibleProviderEntries = useMemo(() => {
    if (!searchQuery.trim()) return allProviderEntries
    return allProviderEntries.filter((entry) =>
      matchesProviderSearch(entry, getProviderDisplayName(entry), searchQuery),
    )
  }, [allProviderEntries, getProviderDisplayName, searchQuery])

  const isGroupOpen = useCallback(
    (group: ProxyGroupView) => {
      const saved = headStates[group.name]
      if (saved?.open !== undefined) return saved.open
      // Keep GLOBAL open by default in Global mode so nodes are immediately accessible.
      return Boolean(proxyView?.global && group.name === proxyView.global.name)
    },
    [headStates, proxyView?.global],
  )

  const isProviderOpen = useCallback(
    (entry: ProviderCardEntry) => {
      const saved = headStates[entry.key]
      if (saved?.open !== undefined) return saved.open
      // Auto-expand when there is only a single node collection card.
      return allProviderEntries.length === 1
    },
    [allProviderEntries.length, headStates],
  )

  const syncGroupDelayUrl = useCallback(
    (delayGroupName: string, stateKey: string, groupTestUrl?: string) => {
      const customUrl = headStates[stateKey]?.testUrl?.trim()
      delayManager.setUrl(
        delayGroupName,
        customUrl || groupTestUrl || defaultLatencyUrl,
      )
    },
    [defaultLatencyUrl, headStates],
  )

  const handleCheckGroup = useCallback(
    async (groupName: string) => {
      if (!proxyView) return
      const group = groupByName.get(groupName)
      if (!group) return

      syncGroupDelayUrl(groupName, groupName, group.testUrl)
      const interactable = group.members
        .map((member) => resolveMember(proxyView, member))
        .filter(isInteractableMember)

      setTestingKeys((prev) => ({ ...prev, [groupName]: true }))
      try {
        await delayManager.checkListDelay(interactable, groupName, timeout)
      } catch (error) {
        console.error(
          `[ProxyGroups] Delay test failed for group: ${groupName}`,
          error,
        )
      } finally {
        setTestingKeys((prev) => ({ ...prev, [groupName]: false }))
        refreshProxy().catch(console.error)
      }
    },
    [groupByName, proxyView, refreshProxy, syncGroupDelayUrl, timeout],
  )

  const handleCheckGroupStable = useCallback(
    (groupName: string) => {
      void handleCheckGroup(groupName)
    },
    [handleCheckGroup],
  )

  const handleCheckProvider = useCallback(
    async (entry: ProviderCardEntry) => {
      syncGroupDelayUrl(entry.delayGroup, entry.key)
      const interactable = entry.members
        .map(({ member }) => member)
        .filter(isInteractableMember)

      setTestingKeys((prev) => ({ ...prev, [entry.key]: true }))
      try {
        await delayManager.checkListDelay(
          interactable,
          entry.delayGroup,
          timeout,
        )
      } catch (error) {
        console.error(
          `[ProxyGroups] Provider delay test failed: ${entry.key}`,
          error,
        )
      } finally {
        setTestingKeys((prev) => ({ ...prev, [entry.key]: false }))
        refreshProxy().catch(console.error)
      }
    },
    [refreshProxy, syncGroupDelayUrl, timeout],
  )

  const handleCheckProviderStable = useCallback(
    (entry: ProviderCardEntry) => {
      void handleCheckProvider(entry)
    },
    [handleCheckProvider],
  )

  const handleCheckAllVisible = useLockFn(async () => {
    if (isTestingAll) return

    const batchEntries: Array<{
      testingKey: string
      group: string
      proxies: ReturnType<typeof resolveMember>[]
    }> = []

    if (activeTab === 'groups') {
      if (!proxyView) return
      for (const group of visiblePolicyGroups) {
        syncGroupDelayUrl(group.name, group.name, group.testUrl)
        batchEntries.push({
          testingKey: group.name,
          group: group.name,
          proxies: group.members.map((member) =>
            resolveMember(proxyView, member),
          ),
        })
      }
    } else {
      for (const entry of visibleProviderEntries) {
        syncGroupDelayUrl(entry.delayGroup, entry.key)
        batchEntries.push({
          testingKey: entry.key,
          group: entry.delayGroup,
          proxies: entry.members.map(({ member }) => member),
        })
      }
    }

    if (batchEntries.length === 0) return

    const groupToTestingKey = new Map(
      batchEntries.map((item) => [item.group, item.testingKey]),
    )

    setIsTestingAll(true)
    setTestingKeys((prev) => {
      const next = { ...prev }
      for (const item of batchEntries) next[item.testingKey] = true
      return next
    })

    const pendingDone = new Set<string>()
    let flushTimer: ReturnType<typeof setTimeout> | null = null
    const flushDone = () => {
      flushTimer = null
      if (pendingDone.size === 0) return
      const doneKeys = [...pendingDone]
      pendingDone.clear()
      setTestingKeys((prev) => {
        const next = { ...prev }
        for (const key of doneKeys) next[key] = false
        return next
      })
    }

    try {
      await delayManager.checkGroupsDelay(
        batchEntries.map((item) => ({
          group: item.group,
          proxies: item.proxies.filter(isInteractableMember),
        })),
        timeout,
        {
          concurrency: 16,
          onGroupDone: (group) => {
            const testingKey = groupToTestingKey.get(group)
            if (!testingKey) return
            pendingDone.add(testingKey)
            if (flushTimer === null) {
              flushTimer = setTimeout(flushDone, 120)
            }
          },
        },
      )
    } finally {
      if (flushTimer !== null) clearTimeout(flushTimer)
      pendingDone.clear()
      setTestingKeys((prev) => {
        const next = { ...prev }
        for (const item of batchEntries) next[item.testingKey] = false
        return next
      })
      setIsTestingAll(false)
      refreshProxy().catch(console.error)
    }
  })

  const handleUpdateProvider = useLockFn(async (name: string) => {
    try {
      setUpdatingProviders((prev) => ({ ...prev, [name]: true }))

      await mutate(() => updateProxyProvider(name), {
        id: `update-proxy-provider-${name}`,
        errorNotice: false,
      })

      await refreshProxy()
      mutate(() => syncRuntimeProviders(), {
        id: 'sync-runtime-providers',
        errorNotice: false,
      }).catch(console.error)

      showNotice.success(
        'proxies.feedback.notifications.provider.updateSuccess',
        { name },
      )
    } catch (err) {
      showNotice.error('proxies.feedback.notifications.provider.updateFailed', {
        name,
        message: String(err),
      })
    } finally {
      setUpdatingProviders((prev) => ({ ...prev, [name]: false }))
    }
  })

  const realProviders = proxyView?.providers ?? []

  const handleUpdateAllProviders = useLockFn(async () => {
    if (isUpdatingAllProviders) return
    const allProviderNames = realProviders.map(({ name }) => name)
    if (allProviderNames.length === 0) {
      showNotice.info('proxies.feedback.notifications.provider.none')
      return
    }

    setIsUpdatingAllProviders(true)
    try {
      const nextUpdating: Record<string, boolean> = {}
      for (const name of allProviderNames) nextUpdating[name] = true
      setUpdatingProviders(nextUpdating)

      for (const name of allProviderNames) {
        try {
          await mutate(() => updateProxyProvider(name), {
            id: `update-proxy-provider-${name}`,
            errorNotice: false,
          })
          setUpdatingProviders((prev) => ({ ...prev, [name]: false }))
        } catch (err) {
          console.error(`Failed to update provider ${name}:`, err)
        }
      }

      await refreshProxy()
      void mutate(() => syncRuntimeProviders(), {
        id: 'sync-runtime-providers',
        errorNotice: false,
      })

      showNotice.success('proxies.feedback.notifications.provider.allUpdated')
    } catch (err) {
      showNotice.error('proxies.feedback.notifications.provider.genericError', {
        message: String(err),
      })
    } finally {
      setUpdatingProviders({})
      setIsUpdatingAllProviders(false)
    }
  })

  const onSelectionError = useCallback(
    (error: unknown) => {
      console.error('代理切换失败', error)
      refreshProxy().catch(console.error)
    },
    [refreshProxy],
  )
  const { select } = useProxySelection({ onError: onSelectionError })

  const handleChangeProxy = useCallback(
    (group: ProxyGroupView, member: ResolvedProxyMember) => {
      if (!['Selector', 'URLTest', 'Fallback'].includes(group.type)) return
      if (!isInteractableMember(member)) return

      if (group.name === globalGroupName) {
        pendingRevealRef.current =
          member.kind === 'group' ? member.ref.name : null
        if (member.kind === 'group') {
          setListHeadState(member.ref.name, { open: true })
        }
      }
      select(group.name, member.ref.name, group.fixed)
    },
    [globalGroupName, select, setListHeadState],
  )

  const handleGroupLocationByName = useCallback((groupName: string) => {
    const container = scrollRef.current
    if (!container) return
    const cards = container.querySelectorAll<HTMLElement>('[data-group-card]')
    for (const card of cards) {
      if (card.dataset.groupCard === groupName) {
        card.scrollIntoView({ block: 'start', behavior: 'smooth' })
        break
      }
    }
  }, [])

  const policyGroupNames = useMemo(
    () => visiblePolicyGroups.map((group) => group.name),
    [visiblePolicyGroups],
  )

  useEffect(() => {
    if (mode !== 'global') {
      pendingRevealRef.current = null
      return
    }
    const groupName = pendingRevealRef.current
    if (!groupName || !policyGroupNames.includes(groupName)) return
    pendingRevealRef.current = null
    handleGroupLocationByName(groupName)
  }, [handleGroupLocationByName, mode, policyGroupNames])

  const anyExpanded = useMemo(() => {
    if (activeTab === 'groups') {
      return visiblePolicyGroups.some((group) => isGroupOpen(group))
    }
    return visibleProviderEntries.some((entry) => isProviderOpen(entry))
  }, [
    activeTab,
    isGroupOpen,
    isProviderOpen,
    visiblePolicyGroups,
    visibleProviderEntries,
  ])

  const handleUpdateProviderStable = useCallback(
    (providerName: string) => {
      void handleUpdateProvider(providerName)
    },
    [handleUpdateProvider],
  )

  const handleToggleExpandAll = useCallback(() => {
    const nextOpen = !anyExpanded
    if (activeTab === 'groups') {
      setBatchHeadState(
        visiblePolicyGroups.map((group) => group.name),
        { open: nextOpen },
      )
    } else {
      setBatchHeadState(
        visibleProviderEntries.map((entry) => entry.key),
        { open: nextOpen },
      )
    }
  }, [
    activeTab,
    anyExpanded,
    setBatchHeadState,
    visiblePolicyGroups,
    visibleProviderEntries,
  ])

  const providerUnavailable = proxyView?.providerState === 'unavailable'

  const groupColumnCount = visiblePolicyGroups.length <= 1 ? 1 : maxColumnCount
  const providerColumnCount =
    visibleProviderEntries.length <= 1 ? 1 : maxColumnCount

  const groupColumns = useMemo(
    () => distributeIntoColumns(visiblePolicyGroups, groupColumnCount),
    [visiblePolicyGroups, groupColumnCount],
  )
  const providerColumns = useMemo(
    () => distributeIntoColumns(visibleProviderEntries, providerColumnCount),
    [visibleProviderEntries, providerColumnCount],
  )

  const proxyCssVars = useMemo(
    () =>
      ({
        '--cvr-proxy-primary': theme.palette.primary.main,
        '--cvr-proxy-text-primary': theme.palette.text.primary,
        '--cvr-proxy-text-secondary': theme.palette.text.secondary,
        '--cvr-proxy-text-disabled': theme.palette.text.disabled,
        '--cvr-proxy-card-bg': isDark ? '#252734' : '#ffffff',
        '--cvr-proxy-card-border': alpha(
          theme.palette.text.primary,
          isDark ? 0.1 : 0.08,
        ),
        '--cvr-proxy-card-open-border': alpha(
          theme.palette.primary.main,
          isDark ? 0.35 : 0.25,
        ),
        '--cvr-proxy-card-hover-border': alpha(
          theme.palette.primary.main,
          isDark ? 0.45 : 0.35,
        ),
        '--cvr-proxy-card-shadow': isDark
          ? '0 2px 10px rgba(0, 0, 0, 0.22)'
          : '0 1px 3px rgba(15, 23, 42, 0.04)',
        '--cvr-proxy-pill-bg': isDark
          ? alpha('#ffffff', 0.07)
          : alpha(theme.palette.text.primary, 0.055),
        '--cvr-proxy-pill-hover-bg': alpha(
          theme.palette.primary.main,
          isDark ? 0.24 : 0.14,
        ),
        '--cvr-proxy-node-bg': isDark
          ? alpha('#ffffff', 0.045)
          : alpha(theme.palette.text.primary, 0.035),
        '--cvr-proxy-node-hover-bg': isDark
          ? alpha('#ffffff', 0.085)
          : alpha(theme.palette.text.primary, 0.07),
        '--cvr-proxy-node-selected-bg': isDark
          ? alpha(theme.palette.primary.main, 0.24)
          : alpha(theme.palette.primary.main, 0.12),
        '--cvr-proxy-node-selected-hover-bg': isDark
          ? alpha(theme.palette.primary.main, 0.3)
          : alpha(theme.palette.primary.main, 0.17),
        '--cvr-proxy-node-border': alpha(
          theme.palette.text.primary,
          isDark ? 0.08 : 0.07,
        ),
        '--cvr-proxy-node-hover-border': alpha(
          theme.palette.primary.main,
          0.35,
        ),
        '--cvr-proxy-node-selected-border': alpha(
          theme.palette.primary.main,
          isDark ? 0.65 : 0.45,
        ),
        '--cvr-proxy-node-selected-text': isDark
          ? theme.palette.primary.light
          : theme.palette.primary.dark,
        '--cvr-proxy-badge-bg': isDark
          ? alpha('#ffffff', 0.06)
          : alpha(theme.palette.text.primary, 0.055),
        '--cvr-proxy-badge-hover-bg': alpha(theme.palette.primary.main, 0.16),
        '--cvr-proxy-check-bg': alpha(
          theme.palette.primary.main,
          isDark ? 0.18 : 0.1,
        ),
        '--cvr-proxy-check-hover-bg': alpha(
          theme.palette.primary.main,
          isDark ? 0.28 : 0.18,
        ),
        '--cvr-proxy-delay-good': theme.palette.success.main,
        '--cvr-proxy-delay-medium': theme.palette.primary.main,
        '--cvr-proxy-delay-slow': theme.palette.warning.main,
        '--cvr-proxy-delay-bad': theme.palette.error.main,
        '--cvr-proxy-delay-untested': alpha(theme.palette.text.secondary, 0.28),
        '--cvr-proxy-bar-track': alpha(theme.palette.text.secondary, 0.12),
        '--cvr-proxy-spinner-track': alpha(theme.palette.primary.main, 0.22),
      }) as React.CSSProperties,
    [isDark, theme],
  )

  if (
    !proxyView ||
    (allPolicyGroups.length === 0 &&
      allProviderEntries.length === 0 &&
      !providerUnavailable)
  ) {
    return emptyList
  }

  const tabs: Array<{ value: ProxyViewTab; label: string; count: number }> = [
    {
      value: 'groups',
      label: t('proxies.page.tabs.proxies'),
      count: allPolicyGroups.length,
    },
    {
      value: 'providers',
      label: t('proxies.page.tabs.providers'),
      count: allProviderEntries.length,
    },
  ]

  const folderTabs: Array<{
    value: ProxyGroupFolder
    label: string
    count: number
  }> = [
    {
      value: 'all',
      label: t('proxies.page.tabs.all'),
      count: partitionedGroups.all.length,
    },
    {
      value: 'policy',
      label: t('proxies.page.tabs.policyGroups'),
      count: partitionedGroups.policyGroups.length,
    },
    {
      value: 'node',
      label: t('proxies.page.tabs.nodeGroups'),
      count: partitionedGroups.nodeGroups.length,
    },
  ]

  const toolbarBg = isDark ? alpha('#1e1f27', 0.92) : alpha('#f5f5f5', 0.92)

  return (
    <Box
      style={proxyCssVars}
      sx={{
        position: 'relative',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
      }}
    >
      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 1.25,
          px: 2,
          py: 1.25,
          bgcolor: toolbarBg,
          backdropFilter: 'blur(10px)',
          borderBottom: '1px solid',
          borderColor: 'divider',
          flexShrink: 0,
        }}
      >
        <Box
          role="tablist"
          aria-label={t('proxies.page.title.default')}
          sx={{
            display: 'inline-flex',
            alignItems: 'center',
            p: '3px',
            borderRadius: '10px',
            bgcolor: isDark
              ? alpha('#ffffff', 0.06)
              : alpha(theme.palette.text.primary, 0.06),
            border: '1px solid',
            borderColor: alpha(theme.palette.text.primary, isDark ? 0.1 : 0.08),
          }}
        >
          {tabs.map((tab) => {
            const active = activeTab === tab.value
            return (
              <Box
                key={tab.value}
                component="button"
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => handleTabChange(tab.value)}
                sx={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 0.75,
                  px: 1.5,
                  py: 0.6,
                  border: 'none',
                  borderRadius: '8px',
                  cursor: 'pointer',
                  fontFamily: 'inherit',
                  fontSize: '13px',
                  fontWeight: active ? 600 : 500,
                  color: active ? 'text.primary' : 'text.secondary',
                  bgcolor: active
                    ? isDark
                      ? '#2c2f3f'
                      : '#ffffff'
                    : 'transparent',
                  boxShadow: active
                    ? isDark
                      ? '0 1px 4px rgba(0, 0, 0, 0.35)'
                      : '0 1px 3px rgba(15, 23, 42, 0.1)'
                    : 'none',
                  transition:
                    'background-color 150ms ease, color 150ms ease, box-shadow 150ms ease',
                  '&:hover': active
                    ? undefined
                    : {
                        color: 'text.primary',
                      },
                }}
              >
                <span>{tab.label}</span>
                <Box
                  component="span"
                  sx={{
                    px: 0.65,
                    py: '1px',
                    borderRadius: '999px',
                    fontSize: '11px',
                    fontWeight: 600,
                    fontVariantNumeric: 'tabular-nums',
                    lineHeight: 1.4,
                    color: active ? 'primary.main' : 'text.secondary',
                    bgcolor: active
                      ? alpha(theme.palette.primary.main, isDark ? 0.22 : 0.12)
                      : isDark
                        ? alpha('#ffffff', 0.08)
                        : alpha(theme.palette.text.primary, 0.07),
                  }}
                >
                  {tab.count}
                </Box>
              </Box>
            )
          })}
        </Box>

        <TextField
          size="small"
          value={searchQuery}
          onChange={(event) => setSearchQuery(event.target.value)}
          placeholder={
            activeTab === 'groups'
              ? t('proxies.page.placeholders.searchGroups')
              : t('proxies.page.placeholders.searchProviders')
          }
          slotProps={{
            input: {
              startAdornment: (
                <InputAdornment position="start">
                  <SearchRounded
                    sx={{ fontSize: 17, color: 'text.secondary' }}
                  />
                </InputAdornment>
              ),
              endAdornment: searchQuery ? (
                <InputAdornment position="end">
                  <IconButton
                    size="small"
                    edge="end"
                    onClick={() => setSearchQuery('')}
                    aria-label={t('shared.actions.close')}
                  >
                    <CloseRounded sx={{ fontSize: 15 }} />
                  </IconButton>
                </InputAdornment>
              ) : null,
            },
          }}
          sx={{
            flex: '1 1 200px',
            maxWidth: 360,
            '& .MuiOutlinedInput-root': {
              borderRadius: '10px',
              bgcolor: isDark ? '#252734' : '#ffffff',
              fontSize: '13px',
              height: 34,
            },
          }}
        />

        <Box
          sx={{
            display: 'flex',
            alignItems: 'center',
            gap: 0.75,
            ml: 'auto',
          }}
        >
          {activeTab === 'providers' && realProviders.length > 0 && (
            <Button
              size="small"
              variant="outlined"
              disabled={isUpdatingAllProviders}
              onClick={() => {
                void handleUpdateAllProviders()
              }}
              startIcon={
                <RefreshRounded
                  sx={{
                    fontSize: 16,
                    animation: isUpdatingAllProviders
                      ? 'spin 1s linear infinite'
                      : 'none',
                    '@keyframes spin': {
                      '0%': { transform: 'rotate(0deg)' },
                      '100%': { transform: 'rotate(360deg)' },
                    },
                  }}
                />
              }
              sx={{
                borderRadius: '9px',
                textTransform: 'none',
                height: 34,
                px: 1.25,
                fontSize: '12.5px',
              }}
            >
              {t('proxies.page.provider.actions.updateAll')}
            </Button>
          )}

          <Tooltip
            title={
              anyExpanded
                ? t('proxies.page.tooltips.collapseAll')
                : t('proxies.page.tooltips.expandAll')
            }
            arrow
          >
            <IconButton
              size="small"
              onClick={handleToggleExpandAll}
              aria-label={
                anyExpanded
                  ? t('proxies.page.tooltips.collapseAll')
                  : t('proxies.page.tooltips.expandAll')
              }
              sx={{
                width: 34,
                height: 34,
                borderRadius: '9px',
                border: '1px solid',
                borderColor: alpha(
                  theme.palette.text.primary,
                  isDark ? 0.12 : 0.1,
                ),
                bgcolor: isDark ? '#252734' : '#ffffff',
                color: 'text.secondary',
                '&:hover': {
                  color: 'primary.main',
                  borderColor: alpha(theme.palette.primary.main, 0.4),
                },
              }}
            >
              {anyExpanded ? (
                <UnfoldLessRounded sx={{ fontSize: 18 }} />
              ) : (
                <UnfoldMoreRounded sx={{ fontSize: 18 }} />
              )}
            </IconButton>
          </Tooltip>

          <Tooltip title={t('proxies.page.tooltips.delayCheckAll')} arrow>
            <span>
              <IconButton
                size="small"
                disabled={
                  isTestingAll ||
                  (activeTab === 'groups'
                    ? visiblePolicyGroups.length === 0
                    : visibleProviderEntries.length === 0)
                }
                onClick={() => {
                  void handleCheckAllVisible()
                }}
                aria-label={t('proxies.page.tooltips.delayCheckAll')}
                sx={{
                  width: 34,
                  height: 34,
                  borderRadius: '9px',
                  border: '1px solid',
                  borderColor: alpha(
                    theme.palette.text.primary,
                    isDark ? 0.12 : 0.1,
                  ),
                  bgcolor: isDark ? '#252734' : '#ffffff',
                  color: 'text.secondary',
                  '&:hover': {
                    color: 'primary.main',
                    borderColor: alpha(theme.palette.primary.main, 0.4),
                  },
                }}
              >
                {isTestingAll ? (
                  <CircularProgress size={15} thickness={5} />
                ) : (
                  <BoltRounded sx={{ fontSize: 18 }} />
                )}
              </IconButton>
            </span>
          </Tooltip>
        </Box>
      </Box>

      {activeTab === 'groups' &&
        mode === 'rule' &&
        allPolicyGroups.length > 0 && (
          <Box
            role="tablist"
            aria-label={t('proxies.page.tabs.proxies')}
            sx={{
              display: 'flex',
              alignItems: 'center',
              gap: 0.75,
              px: 2,
              py: 0.85,
              bgcolor: toolbarBg,
              borderBottom: '1px solid',
              borderColor: 'divider',
              flexShrink: 0,
              overflowX: 'auto',
            }}
          >
            {folderTabs.map((folder) => {
              const active = activeFolder === folder.value
              return (
                <Box
                  key={folder.value}
                  component="button"
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-folder-tab={folder.value}
                  onClick={() => handleFolderChange(folder.value)}
                  sx={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 0.65,
                    px: 1.35,
                    py: 0.45,
                    border: '1px solid',
                    borderColor: active
                      ? alpha(theme.palette.primary.main, isDark ? 0.55 : 0.35)
                      : alpha(theme.palette.text.primary, isDark ? 0.1 : 0.08),
                    borderRadius: '999px',
                    cursor: 'pointer',
                    fontFamily: 'inherit',
                    fontSize: '12.5px',
                    fontWeight: active ? 600 : 500,
                    color: active ? 'primary.main' : 'text.secondary',
                    bgcolor: active
                      ? alpha(theme.palette.primary.main, isDark ? 0.18 : 0.1)
                      : isDark
                        ? alpha('#ffffff', 0.04)
                        : '#ffffff',
                    transition:
                      'background-color 140ms ease, border-color 140ms ease, color 140ms ease',
                    flexShrink: 0,
                    '&:hover': active
                      ? undefined
                      : {
                          color: 'text.primary',
                          borderColor: alpha(theme.palette.primary.main, 0.3),
                        },
                  }}
                >
                  <span>{folder.label}</span>
                  <Box
                    component="span"
                    sx={{
                      px: 0.6,
                      py: '1px',
                      borderRadius: '999px',
                      fontSize: '11px',
                      fontWeight: 600,
                      fontVariantNumeric: 'tabular-nums',
                      lineHeight: 1.35,
                      color: active ? 'primary.main' : 'text.secondary',
                      bgcolor: active
                        ? alpha(
                            theme.palette.primary.main,
                            isDark ? 0.22 : 0.14,
                          )
                        : isDark
                          ? alpha('#ffffff', 0.08)
                          : alpha(theme.palette.text.primary, 0.07),
                    }}
                  >
                    {folder.count}
                  </Box>
                </Box>
              )
            })}
          </Box>
        )}

      <Box
        ref={scrollRef}
        sx={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          px: 2,
          py: 1.75,
          pr:
            activeTab === 'groups' &&
            mode === 'rule' &&
            policyGroupNames.length > 0
              ? 4.5
              : 2,
        }}
      >
        {activeTab === 'groups' ? (
          visiblePolicyGroups.length === 0 ? (
            <Box
              sx={{
                py: 8,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                color: 'text.secondary',
                gap: 1,
              }}
            >
              <InboxRounded sx={{ fontSize: 40, opacity: 0.5 }} />
              <Typography variant="body2">
                {searchQuery.trim()
                  ? t('proxies.page.empty.noProxies')
                  : t('proxies.page.empty.noAvailableGroups')}
              </Typography>
            </Box>
          ) : (
            <Box
              sx={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: 1.75,
              }}
            >
              {groupColumns.map((columnGroups) => (
                <Box
                  key={columnGroups[0]?.name ?? 'empty-col'}
                  sx={{
                    flex: 1,
                    minWidth: 0,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 1.75,
                  }}
                >
                  {columnGroups.map((group) => (
                    <ProxyGroupCard
                      key={group.name}
                      proxyView={proxyView}
                      group={group}
                      groupByName={groupByName}
                      headState={headStates[group.name] ?? DEFAULT_STATE}
                      isOpen={isGroupOpen(group)}
                      isNearViewport={
                        !hasIntersectionObserver ||
                        visibleCardKeys.has(group.name)
                      }
                      isTesting={Boolean(testingKeys[group.name])}
                      globalSearchQuery={searchQuery}
                      timeout={timeout}
                      enableGroupIcon={enableGroupIcon}
                      defaultLatencyUrl={defaultLatencyUrl}
                      checkLabel={checkLabel}
                      registerCardElement={registerCardElement}
                      onHeadState={onHeadState}
                      onCheckAll={handleCheckGroupStable}
                      onChangeProxy={handleChangeProxy}
                    />
                  ))}
                </Box>
              ))}
            </Box>
          )
        ) : (
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.75 }}>
            {providerUnavailable && (
              <Alert severity="warning" sx={{ borderRadius: '12px' }}>
                {t('proxies.page.provider.unavailable')}
              </Alert>
            )}

            {visibleProviderEntries.length === 0 ? (
              <Box
                sx={{
                  py: 8,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: 'text.secondary',
                  gap: 1,
                }}
              >
                <InboxRounded sx={{ fontSize: 40, opacity: 0.5 }} />
                <Typography variant="body2">
                  {searchQuery.trim()
                    ? t('proxies.page.empty.noProxies')
                    : t('proxies.page.provider.empty')}
                </Typography>
              </Box>
            ) : (
              <Box
                sx={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 1.75,
                }}
              >
                {providerColumns.map((columnEntries) => (
                  <Box
                    key={columnEntries[0]?.key ?? 'empty-provider-col'}
                    sx={{
                      flex: 1,
                      minWidth: 0,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 1.75,
                    }}
                  >
                    {columnEntries.map((entry) => (
                      <ProxyProviderCard
                        key={entry.key}
                        entry={entry}
                        displayName={getProviderDisplayName(entry)}
                        headState={headStates[entry.key] ?? DEFAULT_STATE}
                        isOpen={isProviderOpen(entry)}
                        isNearViewport={
                          !hasIntersectionObserver ||
                          visibleCardKeys.has(entry.key)
                        }
                        isUpdating={
                          entry.kind === 'provider'
                            ? Boolean(updatingProviders[entry.name])
                            : false
                        }
                        isTesting={Boolean(testingKeys[entry.key])}
                        globalSearchQuery={searchQuery}
                        timeout={timeout}
                        defaultLatencyUrl={defaultLatencyUrl}
                        checkLabel={checkLabel}
                        registerCardElement={registerCardElement}
                        onHeadState={onHeadState}
                        onUpdateProvider={
                          entry.kind === 'provider'
                            ? handleUpdateProviderStable
                            : undefined
                        }
                        onCheckProviderDelay={handleCheckProviderStable}
                      />
                    ))}
                  </Box>
                ))}
              </Box>
            )}
          </Box>
        )}
      </Box>

      {activeTab === 'groups' && mode === 'rule' && (
        <ProxyGroupNavigator
          proxyGroupNames={policyGroupNames}
          onGroupLocation={handleGroupLocationByName}
          enableHoverJump={verge?.enable_hover_jump_navigator ?? true}
          hoverDelay={verge?.hover_jump_navigator_delay ?? DEFAULT_HOVER_DELAY}
        />
      )}
    </Box>
  )
}

export const ProxyGroups = (props: Props) => {
  const { mode, isChainMode = false, chainConfigItems, onExitChainMode } = props
  const { profiles, isLoading: isProfilesLoading } = useProfiles()
  const { isProxyViewPending } = useProxiesData()
  const { isRunningModePending } = useSystemData()

  const listState = resolveProxyListState({
    mode,
    profiles,
    isProfilesPending: !profiles && isProfilesLoading,
    isProxyViewPending,
    isRunningModePending,
  })

  switch (listState.kind) {
    case 'direct':
      return <BaseEmpty textKey="proxies.page.messages.directMode" />
    case 'loading':
      return <BaseLoading />
    case 'empty':
      return <ProxyEmptyState reason={listState.reason} />
    case 'render':
      return isChainMode ? (
        <ChainProxyGroups
          mode={mode}
          chainConfigItems={chainConfigItems}
          onExitChainMode={onExitChainMode}
        />
      ) : (
        <NormalProxyGroups mode={mode} />
      )
  }
}
