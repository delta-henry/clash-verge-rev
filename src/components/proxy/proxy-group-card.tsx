import BoltRounded from '@mui/icons-material/BoltRounded'
import ExpandMoreRounded from '@mui/icons-material/ExpandMoreRounded'
import InboxRounded from '@mui/icons-material/InboxRounded'
import LinkRounded from '@mui/icons-material/LinkRounded'
import { Box, Typography } from '@mui/material'
import { memo, useCallback, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { useGroupDelaySnapshot } from '@/hooks/use-group-delays'
import { useIconCache } from '@/hooks/use-icon-cache'
import type { ProxyChain_Serialize as SavedChain } from '@/services/bindings'
import delayManager from '@/services/delay'
import {
  findCurrentGroupMember,
  isChainActive,
  type ProxyGroupView,
  type ProxyViewV1,
  type ResolvedProxyMember,
} from '@/types/proxy-view'
import { classifyDelay } from '@/utils/delay'

import { ProxyCardToolbar } from './proxy-card-toolbar'
import {
  estimateExpandedBodyHeight,
  formatProxyType,
  getDelayColorClass,
  resolveGroupOccurrences,
  resolveSelectedChain,
} from './proxy-cards-model'
import { ProxyLatencyPreview } from './proxy-latency-preview'
import { filterSort } from './use-filter-sort'
import type { HeadState } from './use-head-state'
import {
  VirtualNodeGrid,
  type VirtualNodeGridHandle,
} from './virtual-node-grid'

interface Props {
  proxyView: ProxyViewV1
  group: ProxyGroupView
  chain?: SavedChain
  groupByName: ReadonlyMap<string, ProxyGroupView>
  headState: HeadState
  isOpen: boolean
  isNearViewport: boolean
  isTesting: boolean
  globalSearchQuery: string
  timeout: number
  enableGroupIcon: boolean
  defaultLatencyUrl: string
  checkLabel: string
  registerCardElement: (key: string, element: HTMLDivElement | null) => void
  onHeadState: (groupName: string, patch: Partial<HeadState>) => void
  onCheckAll: (groupName: string) => void
  onChangeProxy: (group: ProxyGroupView, member: ResolvedProxyMember) => void
}

const SELECTABLE_GROUP_TYPES = new Set(['Selector', 'URLTest', 'Fallback'])

export const ProxyGroupCard = memo(function ProxyGroupCard({
  proxyView,
  group,
  chain,
  groupByName,
  headState,
  isOpen,
  isNearViewport,
  isTesting,
  globalSearchQuery,
  timeout,
  enableGroupIcon,
  defaultLatencyUrl,
  checkLabel,
  registerCardElement,
  onHeadState,
  onCheckAll,
  onChangeProxy,
}: Props) {
  const { t } = useTranslation()
  const gridRef = useRef<VirtualNodeGridHandle>(null)
  const canSelect = SELECTABLE_GROUP_TYPES.has(group.type)

  const iconCachePath = useIconCache({
    icon: group.icon,
    cacheKey: group.name.replaceAll(' ', ''),
    enabled: enableGroupIcon,
  })

  const delaySnapshot = useGroupDelaySnapshot(group.name)

  const shouldRenderBody = isOpen && isNearViewport

  const allOccurrences = useMemo(
    () => resolveGroupOccurrences(proxyView, group),
    [proxyView, group],
  )

  const activeChain = chain && isChainActive(group, chain) ? chain : undefined
  const selectedChain = useMemo(
    () =>
      activeChain?.nodes ?? resolveSelectedChain(proxyView, group, groupByName),
    [activeChain, proxyView, group, groupByName],
  )

  const activeMember = useMemo(
    () => findCurrentGroupMember(proxyView, group)?.member,
    [proxyView, group],
  )

  const activeDelay = useMemo(() => {
    if (!activeMember) return -1
    return delaySnapshot
      ? delaySnapshot.of(activeMember)
      : delayManager.getDelayFix(activeMember, group.name)
  }, [activeMember, delaySnapshot, group.name])

  const activeDelayState = classifyDelay(activeDelay, timeout)
  const activeDelayText =
    activeDelayState === 'measured'
      ? `${delayManager.formatDelay(activeDelay, timeout)}ms`
      : activeDelayState === 'timeout' || activeDelayState === 'error'
        ? delayManager.formatDelay(activeDelay, timeout)
        : null
  const activeDelayColorClass = getDelayColorClass(activeDelay, timeout)

  // If the top bar search matched members rather than the group title itself,
  // narrow the expanded node grid to the matching members as well.
  const effectiveFilter = useMemo(() => {
    const localFilter = headState.filterText.trim()
    if (localFilter) return headState.filterText
    const globalTrimmed = globalSearchQuery.trim()
    if (!globalTrimmed) return ''
    const lower = globalTrimmed.toLowerCase()
    const matchesHeader =
      group.name.toLowerCase().includes(lower) ||
      group.type.toLowerCase().includes(lower)
    return matchesHeader ? '' : globalTrimmed
  }, [globalSearchQuery, group.name, group.type, headState.filterText])

  const visibleOccurrences = useMemo(() => {
    if (!shouldRenderBody) return []
    // Reading delaySnapshot keeps delay-sorted or delay-filtered lists fresh.
    void delaySnapshot
    return filterSort(
      allOccurrences,
      group.name,
      effectiveFilter,
      headState.sortType,
      timeout,
      headState.filterText.trim()
        ? {
            matchCase: headState.filterMatchCase,
            matchWholeWord: headState.filterMatchWholeWord,
            useRegularExpression: headState.filterUseRegularExpression,
          }
        : undefined,
    )
  }, [
    allOccurrences,
    delaySnapshot,
    effectiveFilter,
    group.name,
    headState.filterMatchCase,
    headState.filterMatchWholeWord,
    headState.filterText,
    headState.filterUseRegularExpression,
    headState.sortType,
    shouldRenderBody,
    timeout,
  ])

  const cardRefCallback = useCallback(
    (node: HTMLDivElement | null) => {
      registerCardElement(group.name, node)
    },
    [group.name, registerCardElement],
  )

  const handleToggle = () => {
    onHeadState(group.name, { open: !isOpen })
  }

  const handleLocate = useCallback(() => {
    if (!group.now) return
    gridRef.current?.scrollToNode(group.now)
  }, [group.now])

  const handleCheckDelay = useCallback(() => {
    onCheckAll(group.name)
  }, [group.name, onCheckAll])

  const handleCheckAllClick = (event: React.MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    onCheckAll(group.name)
  }

  const handleSelectMember = useCallback(
    (member: ResolvedProxyMember) => {
      onChangeProxy(group, member)
    },
    [group, onChangeProxy],
  )

  const iconSrc = useMemo(() => {
    if (!enableGroupIcon || !group.icon) return null
    const trimmed = group.icon.trim()
    if (trimmed.startsWith('http')) {
      return iconCachePath === '' ? group.icon : iconCachePath
    }
    if (trimmed.startsWith('data')) return group.icon
    if (trimmed.startsWith('<svg')) {
      return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(group.icon)}`
    }
    return null
  }, [enableGroupIcon, group.icon, iconCachePath])

  const fixedTooltip =
    group.type === 'URLTest' ? t('proxies.page.labels.delayCheckReset') : ''
  const delayCheckLabel = t('proxies.page.tooltips.delayCheck')

  return (
    <div
      ref={cardRefCallback}
      data-group-card={group.name}
      className={`cvr-proxy-card${isOpen ? ' is-open' : ''}`}
    >
      <div
        className="cvr-proxy-card__header"
        onClick={handleToggle}
        onContextMenu={(event) => {
          event.preventDefault()
          event.stopPropagation()
          onCheckAll(group.name)
        }}
      >
        <div className="cvr-proxy-card__row">
          {iconSrc && (
            <img
              src={iconSrc}
              alt={group.name}
              className="cvr-proxy-card__icon"
              loading="lazy"
            />
          )}

          <div className="cvr-proxy-card__meta">
            <div className="cvr-proxy-card__title-line">
              <span className="cvr-proxy-card__title" title={group.name}>
                {group.name}
              </span>
              {activeChain && (
                <LinkRounded
                  color="primary"
                  sx={{ fontSize: 16, flexShrink: 0 }}
                  titleAccess={t('proxies.page.actions.toggleChain')}
                />
              )}
              <span className="cvr-proxy-card__type">
                {formatProxyType(group.type)} · {group.members.length}
              </span>
            </div>

            {selectedChain.length > 0 && (
              <div className="cvr-proxy-card__chain">
                <span className="cvr-proxy-card__chain-dot" />
                <div
                  className="cvr-proxy-card__chain-steps"
                  title={selectedChain.join(' -> ')}
                >
                  {selectedChain.map((step, index) => (
                    <span
                      key={`${group.name}-chain-${step}`}
                      className="cvr-proxy-card__chain-step"
                    >
                      {index > 0 && (
                        <span className="cvr-proxy-card__chain-arrow">→</span>
                      )}
                      <span
                        className={`cvr-proxy-card__chain-text${
                          index === 0 ? ' is-first' : ''
                        }`}
                      >
                        {step}
                      </span>
                    </span>
                  ))}
                </div>
                {group.fixed && (
                  <span
                    className="cvr-proxy-card__pin"
                    title={fixedTooltip || group.fixed}
                  >
                    📌
                  </span>
                )}
              </div>
            )}
          </div>

          <div className="cvr-proxy-card__actions">
            <button
              type="button"
              onClick={handleCheckAllClick}
              aria-label={delayCheckLabel}
              title={delayCheckLabel}
              className={`cvr-proxy-card__delay-btn${
                activeDelayText && activeDelayColorClass
                  ? ` ${activeDelayColorClass}`
                  : ''
              }`}
            >
              {isTesting ? (
                <span className="cvr-proxy-spinner cvr-proxy-spinner--md" />
              ) : activeDelayText ? (
                activeDelayText
              ) : (
                <BoltRounded sx={{ fontSize: 15 }} />
              )}
            </button>

            <span
              className={`cvr-proxy-card__chevron${isOpen ? ' is-open' : ''}`}
            >
              <ExpandMoreRounded sx={{ fontSize: 18 }} />
            </span>
          </div>
        </div>

        {!isOpen && (
          <ProxyLatencyPreview
            groupName={group.name}
            members={allOccurrences}
            activeName={group.now}
            selectable={canSelect}
            timeout={timeout}
            delaySnapshot={delaySnapshot}
            onSelectNode={canSelect ? handleSelectMember : undefined}
          />
        )}
      </div>

      {isOpen &&
        (shouldRenderBody ? (
          <div className="cvr-proxy-card__body">
            <ProxyCardToolbar
              delayGroupName={group.name}
              stateKey={group.name}
              defaultUrl={group.testUrl}
              defaultLatencyUrl={defaultLatencyUrl}
              headState={headState}
              showLocate={Boolean(group.now)}
              onLocate={handleLocate}
              onCheckDelay={handleCheckDelay}
              onHeadState={onHeadState}
            />

            {visibleOccurrences.length === 0 ? (
              <Box
                sx={{
                  py: 3,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: 'text.secondary',
                  gap: 0.5,
                }}
              >
                <InboxRounded sx={{ fontSize: 28, opacity: 0.6 }} />
                <Typography variant="caption">
                  {t('proxies.page.empty.noProxies')}
                </Typography>
              </Box>
            ) : (
              <VirtualNodeGrid
                ref={gridRef}
                groupName={group.name}
                occurrences={visibleOccurrences}
                selectedName={group.now}
                fixedName={group.fixed}
                fixedTooltip={fixedTooltip}
                showType={headState.showType}
                timeout={timeout}
                checkLabel={checkLabel}
                onSelect={canSelect ? handleSelectMember : undefined}
              />
            )}
          </div>
        ) : (
          <div
            className="cvr-proxy-card__body cvr-proxy-card__placeholder"
            style={{
              height: estimateExpandedBodyHeight(
                group.members.length,
                headState.showType,
              ),
            }}
          />
        ))}
    </div>
  )
})
