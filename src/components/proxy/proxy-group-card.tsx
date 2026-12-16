import ArrowForwardRounded from '@mui/icons-material/ArrowForwardRounded'
import BoltRounded from '@mui/icons-material/BoltRounded'
import ExpandMoreRounded from '@mui/icons-material/ExpandMoreRounded'
import InboxRounded from '@mui/icons-material/InboxRounded'
import {
  alpha,
  Box,
  CircularProgress,
  Collapse,
  Tooltip,
  Typography,
} from '@mui/material'
import { useTheme } from '@mui/material/styles'
import { memo, useCallback, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { useGroupsDelays } from '@/hooks/use-group-delays'
import { useIconCache } from '@/hooks/use-icon-cache'
import { useVerge } from '@/hooks/use-verge'
import delayManager from '@/services/delay'
import {
  findCurrentGroupMember,
  type ProxyGroupView,
  type ProxyViewV1,
  type ResolvedProxyMember,
} from '@/types/proxy-view'
import { classifyDelay, DEFAULT_DELAY_TIMEOUT } from '@/utils/delay'

import { ProxyCardToolbar } from './proxy-card-toolbar'
import {
  formatProxyType,
  memberOccurrenceKey,
  resolveGroupOccurrences,
  resolveSelectedChain,
} from './proxy-cards-model'
import { ProxyLatencyPreview } from './proxy-latency-preview'
import { ProxyNodeCard } from './proxy-node-card'
import { filterSort, isDelayFilter } from './use-filter-sort'
import type { HeadState } from './use-head-state'

interface Props {
  proxyView: ProxyViewV1
  group: ProxyGroupView
  headState: HeadState
  isOpen: boolean
  isTesting: boolean
  globalSearchQuery: string
  onHeadState: (groupName: string, patch: Partial<HeadState>) => void
  onCheckAll: (groupName: string) => void
  onChangeProxy: (group: ProxyGroupView, member: ResolvedProxyMember) => void
}

const SELECTABLE_GROUP_TYPES = new Set(['Selector', 'URLTest', 'Fallback'])

export const ProxyGroupCard = memo(function ProxyGroupCard({
  proxyView,
  group,
  headState,
  isOpen,
  isTesting,
  globalSearchQuery,
  onHeadState,
  onCheckAll,
  onChangeProxy,
}: Props) {
  const { t } = useTranslation()
  const theme = useTheme()
  const isDark = theme.palette.mode === 'dark'
  const { verge } = useVerge()
  const gridContainerRef = useRef<HTMLDivElement>(null)

  const enableGroupIcon = verge?.enable_group_icon ?? true
  const timeout = verge?.default_latency_timeout || DEFAULT_DELAY_TIMEOUT
  const canSelect = SELECTABLE_GROUP_TYPES.has(group.type)

  const iconCachePath = useIconCache({
    icon: group.icon,
    cacheKey: group.name.replaceAll(' ', ''),
    enabled: enableGroupIcon,
  })

  const groupNameList = useMemo(() => [group.name], [group.name])
  const groupDelays = useGroupsDelays(groupNameList)
  const delaySnapshot = groupDelays.get(group.name)

  const allOccurrences = useMemo(
    () => resolveGroupOccurrences(proxyView, group),
    [proxyView, group],
  )

  const selectedChain = useMemo(
    () => resolveSelectedChain(proxyView, group),
    [proxyView, group],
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
  const activeDelayColor = delayManager.formatDelayColor(activeDelay, timeout)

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
    if (!isOpen) return []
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
    isOpen,
    timeout,
  ])

  // Subscribe cleanly when delay sorting or delay filtering is active.
  const needsDelayRefresh =
    isOpen && (headState.sortType === 1 || isDelayFilter(effectiveFilter))
  void needsDelayRefresh

  const handleToggle = () => {
    onHeadState(group.name, { open: !isOpen })
  }

  const handleLocate = useCallback(() => {
    if (!group.now || !gridContainerRef.current) return
    const items =
      gridContainerRef.current.querySelectorAll<HTMLElement>('[data-node-name]')
    for (const element of items) {
      if (element.dataset.nodeName === group.now) {
        element.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
        break
      }
    }
  }, [group.now])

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

  const cardBg = isDark ? '#252734' : '#ffffff'

  return (
    <Box
      data-group-card={group.name}
      sx={{
        borderRadius: '14px',
        bgcolor: cardBg,
        border: '1px solid',
        borderColor: isOpen
          ? alpha(theme.palette.primary.main, isDark ? 0.35 : 0.25)
          : alpha(theme.palette.text.primary, isDark ? 0.1 : 0.08),
        boxShadow: isDark
          ? '0 2px 10px rgba(0, 0, 0, 0.22)'
          : '0 1px 3px rgba(15, 23, 42, 0.04)',
        overflow: 'hidden',
        transition: 'border-color 160ms ease, box-shadow 160ms ease',
        '&:hover': {
          borderColor: alpha(theme.palette.primary.main, isDark ? 0.45 : 0.35),
        },
      }}
    >
      <Box
        onClick={handleToggle}
        onContextMenu={(event) => {
          event.preventDefault()
          event.stopPropagation()
          onCheckAll(group.name)
        }}
        sx={{
          px: 2,
          pt: 1.75,
          pb: isOpen ? 1.25 : 1.75,
          cursor: 'pointer',
          userSelect: 'none',
        }}
      >
        <Box
          sx={{
            display: 'flex',
            alignItems: 'center',
            gap: 1.25,
            minWidth: 0,
          }}
        >
          {iconSrc && (
            <Box
              component="img"
              src={iconSrc}
              alt={group.name}
              sx={{
                width: 28,
                height: 28,
                borderRadius: '7px',
                objectFit: 'contain',
                flexShrink: 0,
              }}
            />
          )}

          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Box
              sx={{
                display: 'flex',
                alignItems: 'baseline',
                gap: 1,
                minWidth: 0,
              }}
            >
              <Tooltip title={group.name} enterDelay={500}>
                <Typography
                  variant="subtitle1"
                  noWrap
                  sx={{
                    fontSize: '15px',
                    fontWeight: 700,
                    lineHeight: 1.35,
                    color: 'text.primary',
                  }}
                >
                  {group.name}
                </Typography>
              </Tooltip>

              <Typography
                variant="caption"
                noWrap
                sx={{
                  fontSize: '11px',
                  fontWeight: 600,
                  letterSpacing: '0.03em',
                  textTransform: 'uppercase',
                  fontVariantNumeric: 'tabular-nums',
                  color: 'text.secondary',
                  opacity: 0.72,
                  flexShrink: 0,
                }}
              >
                {formatProxyType(group.type)} · {group.members.length}
              </Typography>
            </Box>

            {selectedChain.length > 0 && (
              <Box
                sx={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 0.5,
                  mt: 0.4,
                  minWidth: 0,
                  color: 'text.secondary',
                }}
              >
                <Box
                  component="span"
                  sx={{
                    width: 6,
                    height: 6,
                    borderRadius: '50%',
                    bgcolor: 'primary.main',
                    flexShrink: 0,
                  }}
                />
                <Box
                  sx={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 0.4,
                    minWidth: 0,
                    overflow: 'hidden',
                  }}
                >
                  {selectedChain.map((step, index) => (
                    <Box
                      key={`${group.name}-chain-${step}`}
                      sx={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 0.4,
                        minWidth:
                          index === selectedChain.length - 1 ? 0 : undefined,
                      }}
                    >
                      {index > 0 && (
                        <ArrowForwardRounded
                          sx={{ fontSize: 12, opacity: 0.55, flexShrink: 0 }}
                        />
                      )}
                      <Typography
                        variant="caption"
                        noWrap
                        title={selectedChain.join(' -> ')}
                        sx={{
                          fontSize: '12.5px',
                          fontWeight: index === 0 ? 500 : 400,
                          color:
                            index === 0 ? 'text.secondary' : 'text.disabled',
                        }}
                      >
                        {step}
                      </Typography>
                    </Box>
                  ))}
                </Box>
                {group.fixed && (
                  <Tooltip
                    title={
                      group.type === 'URLTest'
                        ? t('proxies.page.labels.delayCheckReset')
                        : group.fixed
                    }
                    arrow
                  >
                    <Box component="span" sx={{ fontSize: 11, flexShrink: 0 }}>
                      📌
                    </Box>
                  </Tooltip>
                )}
              </Box>
            )}
          </Box>

          <Box
            sx={{
              display: 'flex',
              alignItems: 'center',
              gap: 0.5,
              flexShrink: 0,
            }}
          >
            <Tooltip title={t('proxies.page.tooltips.delayCheck')} arrow>
              <Box
                component="button"
                type="button"
                onClick={handleCheckAllClick}
                aria-label={t('proxies.page.tooltips.delayCheck')}
                sx={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 0.35,
                  minWidth: 44,
                  height: 26,
                  px: 1,
                  border: 'none',
                  borderRadius: '999px',
                  cursor: 'pointer',
                  fontSize: '11.5px',
                  fontWeight: 600,
                  fontVariantNumeric: 'tabular-nums',
                  color: activeDelayText
                    ? activeDelayColor || 'text.primary'
                    : 'text.secondary',
                  bgcolor: isDark
                    ? alpha('#ffffff', 0.07)
                    : alpha(theme.palette.text.primary, 0.055),
                  transition: 'background-color 140ms ease',
                  '&:hover': {
                    bgcolor: alpha(
                      theme.palette.primary.main,
                      isDark ? 0.24 : 0.14,
                    ),
                    color: 'primary.main',
                  },
                }}
              >
                {isTesting ? (
                  <CircularProgress size={13} thickness={5} />
                ) : activeDelayText ? (
                  activeDelayText
                ) : (
                  <BoltRounded sx={{ fontSize: 15 }} />
                )}
              </Box>
            </Tooltip>

            <Box
              sx={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 24,
                height: 24,
                color: 'text.secondary',
                transition: 'transform 200ms ease',
                transform: isOpen ? 'rotate(180deg)' : 'rotate(0deg)',
              }}
            >
              <ExpandMoreRounded sx={{ fontSize: 18 }} />
            </Box>
          </Box>
        </Box>

        {!isOpen && (
          <ProxyLatencyPreview
            groupName={group.name}
            members={allOccurrences}
            activeName={group.now}
            selectable={canSelect}
            onSelectNode={canSelect ? handleSelectMember : undefined}
          />
        )}
      </Box>

      <Collapse in={isOpen} timeout={180} unmountOnExit>
        <Box sx={{ px: 2, pb: 1.75 }}>
          <ProxyCardToolbar
            delayGroupName={group.name}
            stateKey={group.name}
            defaultUrl={group.testUrl}
            headState={headState}
            showLocate={Boolean(group.now)}
            onLocate={handleLocate}
            onCheckDelay={() => onCheckAll(group.name)}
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
            <Box
              ref={gridContainerRef}
              sx={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(156px, 1fr))',
                gap: 0.9,
                maxHeight: 380,
                overflowY: 'auto',
                pr: 0.25,
                pt: 0.5,
              }}
            >
              {visibleOccurrences.map((occurrence) => {
                const memberName = occurrence.member.ref.name
                const isSelected = group.now === memberName
                const isFixed = Boolean(
                  group.fixed && group.fixed === memberName,
                )
                return (
                  <ProxyNodeCard
                    key={memberOccurrenceKey(group.name, occurrence)}
                    groupName={group.name}
                    member={occurrence.member}
                    selected={isSelected}
                    fixed={isFixed}
                    fixedTooltip={
                      group.type === 'URLTest'
                        ? t('proxies.page.labels.delayCheckReset')
                        : ''
                    }
                    showType={headState.showType}
                    onSelect={canSelect ? handleSelectMember : undefined}
                  />
                )
              })}
            </Box>
          )}
        </Box>
      </Collapse>
    </Box>
  )
})
