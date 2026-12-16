import BoltRounded from '@mui/icons-material/BoltRounded'
import ExpandMoreRounded from '@mui/icons-material/ExpandMoreRounded'
import InboxRounded from '@mui/icons-material/InboxRounded'
import RefreshRounded from '@mui/icons-material/RefreshRounded'
import {
  alpha,
  Box,
  IconButton,
  LinearProgress,
  Typography,
} from '@mui/material'
import { useTheme } from '@mui/material/styles'
import dayjs from 'dayjs'
import { memo, useCallback, useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import { useGroupDelaySnapshot } from '@/hooks/use-group-delays'
import parseTraffic from '@/utils/parse-traffic'

import { ProxyCardToolbar } from './proxy-card-toolbar'
import {
  estimateExpandedBodyHeight,
  type ProviderCardEntry,
} from './proxy-cards-model'
import { ProxyLatencyPreview } from './proxy-latency-preview'
import { filterSort } from './use-filter-sort'
import type { HeadState } from './use-head-state'
import { VirtualNodeGrid } from './virtual-node-grid'

interface Props {
  entry: ProviderCardEntry
  displayName: string
  headState: HeadState
  isOpen: boolean
  isNearViewport: boolean
  isUpdating: boolean
  isTesting: boolean
  globalSearchQuery: string
  timeout: number
  defaultLatencyUrl: string
  checkLabel: string
  registerCardElement: (key: string, element: HTMLDivElement | null) => void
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
  isNearViewport,
  isUpdating,
  isTesting,
  globalSearchQuery,
  timeout,
  defaultLatencyUrl,
  checkLabel,
  registerCardElement,
  onHeadState,
  onUpdateProvider,
  onCheckProviderDelay,
}: Props) {
  const { t } = useTranslation()
  const theme = useTheme()
  const isDark = theme.palette.mode === 'dark'

  const delaySnapshot = useGroupDelaySnapshot(entry.delayGroup)
  const shouldRenderBody = isOpen && isNearViewport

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
    if (!shouldRenderBody) return []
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
    shouldRenderBody,
    timeout,
  ])

  const cardRefCallback = useCallback(
    (node: HTMLDivElement | null) => {
      registerCardElement(entry.key, node)
    },
    [entry.key, registerCardElement],
  )

  const handleCheckDelay = useCallback(() => {
    onCheckProviderDelay(entry)
  }, [entry, onCheckProviderDelay])

  const delayCheckLabel = t('proxies.page.tooltips.delayCheck')
  const updateLabel = t('proxies.page.provider.actions.update')

  return (
    <div
      ref={cardRefCallback}
      data-provider-card={entry.key}
      className={`cvr-proxy-card${isOpen ? ' is-open' : ''}`}
    >
      <div
        className="cvr-proxy-card__header"
        onClick={() => onHeadState(entry.key, { open: !isOpen })}
        onContextMenu={(event) => {
          event.preventDefault()
          event.stopPropagation()
          onCheckProviderDelay(entry)
        }}
      >
        <div className="cvr-proxy-card__row">
          <div className="cvr-proxy-card__meta">
            <div className="cvr-proxy-card__title-line">
              <span className="cvr-proxy-card__title" title={displayName}>
                {displayName}
              </span>
              <span className="cvr-proxy-card__type">
                {entry.vehicleType} · {entry.members.length}
              </span>
            </div>
          </div>

          <div className="cvr-proxy-card__actions">
            <IconButton
              size="small"
              onClick={(event) => {
                event.stopPropagation()
                onCheckProviderDelay(entry)
              }}
              disabled={isTesting}
              aria-label={delayCheckLabel}
              title={delayCheckLabel}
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
                <span className="cvr-proxy-spinner cvr-proxy-spinner--md" />
              ) : (
                <BoltRounded sx={{ fontSize: 16 }} />
              )}
            </IconButton>

            {entry.kind === 'provider' && onUpdateProvider && (
              <IconButton
                size="small"
                onClick={(event) => {
                  event.stopPropagation()
                  onUpdateProvider(entry.name)
                }}
                disabled={isUpdating}
                aria-label={updateLabel}
                title={updateLabel}
                sx={{
                  width: 28,
                  height: 28,
                  color: 'text.secondary',
                  bgcolor: isDark
                    ? alpha('#ffffff', 0.06)
                    : alpha(theme.palette.text.primary, 0.05),
                  animation: isUpdating
                    ? 'cvr-proxy-spin 1s linear infinite'
                    : 'none',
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
            )}

            <span
              className={`cvr-proxy-card__chevron${isOpen ? ' is-open' : ''}`}
            >
              <ExpandMoreRounded sx={{ fontSize: 18 }} />
            </span>
          </div>
        </div>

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
            timeout={timeout}
            delaySnapshot={delaySnapshot}
          />
        )}
      </div>

      {isOpen &&
        (shouldRenderBody ? (
          <div className="cvr-proxy-card__body">
            <ProxyCardToolbar
              delayGroupName={entry.delayGroup}
              stateKey={entry.key}
              defaultLatencyUrl={defaultLatencyUrl}
              headState={headState}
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
                groupName={entry.delayGroup}
                occurrences={visibleOccurrences}
                showType={headState.showType}
                timeout={timeout}
                checkLabel={checkLabel}
              />
            )}
          </div>
        ) : (
          <div
            className="cvr-proxy-card__body cvr-proxy-card__placeholder"
            style={{
              height: estimateExpandedBodyHeight(
                entry.members.length,
                headState.showType,
              ),
            }}
          />
        ))}
    </div>
  )
})
