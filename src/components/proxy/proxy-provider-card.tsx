import BoltRounded from '@mui/icons-material/BoltRounded'
import ExpandMoreRounded from '@mui/icons-material/ExpandMoreRounded'
import InboxRounded from '@mui/icons-material/InboxRounded'
import RefreshRounded from '@mui/icons-material/RefreshRounded'
import {
  alpha,
  Box,
  CircularProgress,
  Collapse,
  IconButton,
  LinearProgress,
  Tooltip,
  Typography,
} from '@mui/material'
import { useTheme } from '@mui/material/styles'
import dayjs from 'dayjs'
import { memo, useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import { useGroupsDelays } from '@/hooks/use-group-delays'
import { useVerge } from '@/hooks/use-verge'
import { DEFAULT_DELAY_TIMEOUT } from '@/utils/delay'
import parseTraffic from '@/utils/parse-traffic'

import { ProxyCardToolbar } from './proxy-card-toolbar'
import {
  memberOccurrenceKey,
  type ProviderCardEntry,
} from './proxy-cards-model'
import { ProxyLatencyPreview } from './proxy-latency-preview'
import { ProxyNodeCard } from './proxy-node-card'
import { filterSort } from './use-filter-sort'
import type { HeadState } from './use-head-state'

interface Props {
  entry: ProviderCardEntry
  displayName: string
  headState: HeadState
  isOpen: boolean
  isUpdating: boolean
  isTesting: boolean
  globalSearchQuery: string
  onHeadState: (key: string, patch: Partial<HeadState>) => void
  onUpdateProvider?: (providerName: string) => void
  onCheckProviderDelay: (entry: ProviderCardEntry) => void
}

const parseExpire = (expire?: number) => {
  if (!expire) return '-'
  return dayjs(expire * 1000).format('YYYY-MM-DD')
}

const formatTraffic = (bytes: number) => parseTraffic(bytes).join(' ')

export const ProxyProviderCard = memo(function ProxyProviderCard({
  entry,
  displayName,
  headState,
  isOpen,
  isUpdating,
  isTesting,
  globalSearchQuery,
  onHeadState,
  onUpdateProvider,
  onCheckProviderDelay,
}: Props) {
  const { t } = useTranslation()
  const theme = useTheme()
  const isDark = theme.palette.mode === 'dark'
  const { verge } = useVerge()
  const timeout = verge?.default_latency_timeout || DEFAULT_DELAY_TIMEOUT

  const delayGroupList = useMemo(() => [entry.delayGroup], [entry.delayGroup])
  const groupDelays = useGroupsDelays(delayGroupList)
  const delaySnapshot = groupDelays.get(entry.delayGroup)

  const subscription =
    entry.kind === 'provider' ? entry.subscriptionInfo : undefined
  const updatedAt =
    entry.kind === 'provider' && entry.updatedAt ? dayjs(entry.updatedAt) : null

  const trafficInfo = useMemo(() => {
    if (!subscription) return null
    const upload = subscription.upload || 0
    const download = subscription.download || 0
    const total = subscription.total || 0
    const expire = subscription.expire || 0
    if (upload === 0 && download === 0 && total === 0 && expire === 0) {
      return null
    }
    const used = upload + download
    const percent =
      total > 0 ? Math.min(Math.round((used * 100) / total), 100) : 0
    return {
      used,
      total,
      expire,
      percent,
      barColor: percent >= 90 ? 'error' : percent >= 70 ? 'warning' : 'primary',
    } as const
  }, [subscription])

  const effectiveFilter = useMemo(() => {
    const localFilter = headState.filterText.trim()
    if (localFilter) return headState.filterText
    const globalTrimmed = globalSearchQuery.trim()
    if (!globalTrimmed) return ''
    const lower = globalTrimmed.toLowerCase()
    const matchesHeader =
      displayName.toLowerCase().includes(lower) ||
      entry.vehicleType.toLowerCase().includes(lower)
    return matchesHeader ? '' : globalTrimmed
  }, [displayName, entry.vehicleType, globalSearchQuery, headState.filterText])

  const visibleOccurrences = useMemo(() => {
    if (!isOpen) return []
    void delaySnapshot
    return filterSort(
      entry.members,
      entry.delayGroup,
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
    delaySnapshot,
    effectiveFilter,
    entry.delayGroup,
    entry.members,
    headState.filterMatchCase,
    headState.filterMatchWholeWord,
    headState.filterText,
    headState.filterUseRegularExpression,
    headState.sortType,
    isOpen,
    timeout,
  ])

  const cardBg = isDark ? '#252734' : '#ffffff'

  return (
    <Box
      data-provider-card={entry.key}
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
        onClick={() => onHeadState(entry.key, { open: !isOpen })}
        onContextMenu={(event) => {
          event.preventDefault()
          event.stopPropagation()
          onCheckProviderDelay(entry)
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
            justifyContent: 'space-between',
            gap: 1,
            minWidth: 0,
          }}
        >
          <Box
            sx={{
              display: 'flex',
              alignItems: 'baseline',
              gap: 1,
              flex: 1,
              minWidth: 0,
            }}
          >
            <Tooltip title={displayName} enterDelay={500}>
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
                {displayName}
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
              {entry.vehicleType} · {entry.members.length}
            </Typography>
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
              <IconButton
                size="small"
                onClick={(event) => {
                  event.stopPropagation()
                  onCheckProviderDelay(entry)
                }}
                disabled={isTesting}
                aria-label={t('proxies.page.tooltips.delayCheck')}
                sx={{
                  width: 28,
                  height: 28,
                  color: 'text.secondary',
                  bgcolor: isDark
                    ? alpha('#ffffff', 0.06)
                    : alpha(theme.palette.text.primary, 0.05),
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
                ) : (
                  <BoltRounded sx={{ fontSize: 16 }} />
                )}
              </IconButton>
            </Tooltip>

            {entry.kind === 'provider' && onUpdateProvider && (
              <Tooltip title={t('proxies.page.provider.actions.update')} arrow>
                <IconButton
                  size="small"
                  onClick={(event) => {
                    event.stopPropagation()
                    onUpdateProvider(entry.name)
                  }}
                  disabled={isUpdating}
                  aria-label={t('proxies.page.provider.actions.update')}
                  sx={{
                    width: 28,
                    height: 28,
                    color: 'text.secondary',
                    bgcolor: isDark
                      ? alpha('#ffffff', 0.06)
                      : alpha(theme.palette.text.primary, 0.05),
                    animation: isUpdating ? 'spin 1s linear infinite' : 'none',
                    '@keyframes spin': {
                      '0%': { transform: 'rotate(0deg)' },
                      '100%': { transform: 'rotate(360deg)' },
                    },
                    '&:hover': {
                      bgcolor: alpha(
                        theme.palette.primary.main,
                        isDark ? 0.24 : 0.14,
                      ),
                      color: 'primary.main',
                    },
                  }}
                >
                  <RefreshRounded sx={{ fontSize: 16 }} />
                </IconButton>
              </Tooltip>
            )}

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

        {(trafficInfo || updatedAt) && (
          <Box
            sx={{
              mt: 1.25,
              display: 'flex',
              flexDirection: 'column',
              gap: 0.65,
            }}
          >
            {trafficInfo && (
              <>
                <LinearProgress
                  variant="determinate"
                  color={trafficInfo.barColor}
                  value={trafficInfo.total > 0 ? trafficInfo.percent : 0}
                  sx={{
                    height: 5,
                    borderRadius: 999,
                    bgcolor: alpha(theme.palette.text.secondary, 0.14),
                  }}
                />
                <Box
                  sx={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 1,
                    fontSize: '12px',
                    color: 'text.secondary',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  <span title={t('shared.labels.usedTotal')}>
                    {formatTraffic(trafficInfo.used)}
                    {trafficInfo.total > 0
                      ? ` / ${formatTraffic(trafficInfo.total)} (${trafficInfo.percent}%)`
                      : ''}
                  </span>
                  <span title={t('shared.labels.expireTime')}>
                    {parseExpire(trafficInfo.expire)}
                  </span>
                </Box>
              </>
            )}

            {updatedAt && (
              <Typography
                variant="caption"
                color="text.secondary"
                sx={{ fontSize: '11.5px', opacity: 0.78 }}
              >
                {t('shared.labels.updateAt')}: {updatedAt.fromNow()}
              </Typography>
            )}
          </Box>
        )}

        {!isOpen && (
          <ProxyLatencyPreview
            groupName={entry.delayGroup}
            members={entry.members}
          />
        )}
      </Box>

      <Collapse in={isOpen} timeout={180} unmountOnExit>
        <Box sx={{ px: 2, pb: 1.75 }}>
          <ProxyCardToolbar
            delayGroupName={entry.delayGroup}
            stateKey={entry.key}
            headState={headState}
            onCheckDelay={() => onCheckProviderDelay(entry)}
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
              {visibleOccurrences.map((occurrence) => (
                <ProxyNodeCard
                  key={memberOccurrenceKey(entry.delayGroup, occurrence)}
                  groupName={entry.delayGroup}
                  member={occurrence.member}
                  showType={headState.showType}
                />
              ))}
            </Box>
          )}
        </Box>
      </Collapse>
    </Box>
  )
})
