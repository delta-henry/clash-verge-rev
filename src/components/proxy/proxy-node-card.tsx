import {
  alpha,
  Box,
  CircularProgress,
  Tooltip,
  Typography,
} from '@mui/material'
import { useTheme } from '@mui/material/styles'
import { memo } from 'react'
import { useTranslation } from 'react-i18next'

import { useProxyDelayState } from '@/hooks/use-proxy-delay-state'
import delayManager from '@/services/delay'
import {
  isInteractableMember,
  memberDetails,
  type ResolvedProxyMember,
} from '@/types/proxy-view'
import { classifyDelay } from '@/utils/delay'

import { formatProxyType } from './proxy-cards-model'

interface Props {
  groupName: string
  member: ResolvedProxyMember
  selected?: boolean
  fixed?: boolean
  fixedTooltip?: string
  showType?: boolean
  onSelect?: (member: ResolvedProxyMember) => void
}

export const ProxyNodeCard = memo(function ProxyNodeCard({
  groupName,
  member,
  selected = false,
  fixed = false,
  fixedTooltip = '',
  showType = true,
  onSelect,
}: Props) {
  const { t } = useTranslation()
  const theme = useTheme()
  const isDark = theme.palette.mode === 'dark'
  const details = memberDetails(member)
  const unresolved = member.kind === 'unresolved'
  const name = member.ref.name
  const rawType = unresolved ? member.ref.reason : (details?.type ?? '')
  const now = member.kind === 'group' ? member.group.now : undefined

  const { delayValue, isPreset, timeout, onDelay } = useProxyDelayState(
    member,
    groupName,
  )

  const delayState = classifyDelay(delayValue, timeout)
  const formattedDelay = delayManager.formatDelay(delayValue, timeout)
  const delayColor = delayManager.formatDelayColor(delayValue, timeout)

  const capabilityParts: string[] = []
  const formattedType = formatProxyType(rawType)
  if (formattedType) capabilityParts.push(formattedType)
  if (!unresolved && details?.xudp) capabilityParts.push('XUDP')
  else if (!unresolved && details?.udp) capabilityParts.push('UDP')
  if (!unresolved && details?.tfo) capabilityParts.push('TFO')
  if (!unresolved && details?.mptcp) capabilityParts.push('MPTCP')
  if (!unresolved && details?.smux) capabilityParts.push('SMUX')
  const subtitleText = now
    ? `${now} · ${capabilityParts.join(' / ')}`
    : capabilityParts.join(' / ')

  const handleCardClick = () => {
    if (unresolved) return
    if (onSelect) {
      onSelect(member)
      return
    }
    if (!isPreset && isInteractableMember(member)) {
      void onDelay()
    }
  }

  const handleDelayClick = (event: React.MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    if (!unresolved && !isPreset) {
      void onDelay()
    }
  }

  const handleContextMenu = (event: React.MouseEvent) => {
    if (unresolved || isPreset) return
    event.preventDefault()
    event.stopPropagation()
    void onDelay()
  }

  const idleBg = isDark
    ? alpha('#ffffff', 0.045)
    : alpha(theme.palette.text.primary, 0.035)
  const hoverBg = isDark
    ? alpha('#ffffff', 0.085)
    : alpha(theme.palette.text.primary, 0.07)
  const selectedBg = isDark
    ? alpha(theme.palette.primary.main, 0.24)
    : alpha(theme.palette.primary.main, 0.12)
  const selectedHoverBg = isDark
    ? alpha(theme.palette.primary.main, 0.3)
    : alpha(theme.palette.primary.main, 0.17)

  return (
    <Box
      role="button"
      tabIndex={unresolved ? -1 : 0}
      data-node-name={name}
      aria-selected={selected}
      onClick={handleCardClick}
      onContextMenu={handleContextMenu}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          handleCardClick()
        }
      }}
      sx={{
        position: 'relative',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        gap: showType ? 0.5 : 0,
        minHeight: showType ? 56 : 38,
        px: 1.25,
        py: 0.9,
        borderRadius: '9px',
        cursor: unresolved ? 'not-allowed' : 'pointer',
        opacity: unresolved ? 0.55 : 1,
        userSelect: 'none',
        bgcolor: selected ? selectedBg : idleBg,
        border: '1px solid',
        borderColor: selected
          ? alpha(theme.palette.primary.main, isDark ? 0.65 : 0.45)
          : alpha(theme.palette.text.primary, isDark ? 0.08 : 0.07),
        transition:
          'background-color 140ms ease, border-color 140ms ease, box-shadow 140ms ease',
        '&:hover': unresolved
          ? undefined
          : {
              bgcolor: selected ? selectedHoverBg : hoverBg,
              borderColor: selected
                ? theme.palette.primary.main
                : alpha(theme.palette.primary.main, 0.35),
            },
        '&:hover .node-check-action': {
          opacity: 1,
        },
      }}
    >
      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 0.5,
          minWidth: 0,
        }}
      >
        <Tooltip title={now ? `${name} (${now})` : name} enterDelay={450}>
          <Typography
            variant="body2"
            noWrap
            sx={{
              fontSize: '13px',
              fontWeight: selected ? 600 : 500,
              lineHeight: 1.35,
              color: selected
                ? isDark
                  ? theme.palette.primary.light
                  : theme.palette.primary.dark
                : 'text.primary',
              flex: 1,
              minWidth: 0,
            }}
          >
            {name}
          </Typography>
        </Tooltip>

        {!showType && !isPreset && !unresolved && (
          <DelayBadge
            delayState={delayState}
            formattedDelay={formattedDelay}
            delayColor={delayColor}
            checkLabel={t('shared.actions.check')}
            onClick={handleDelayClick}
          />
        )}

        {fixed && (
          <Tooltip title={fixedTooltip} arrow>
            <Box
              component="span"
              sx={{
                fontSize: '11px',
                lineHeight: 1,
                flexShrink: 0,
                filter: selected ? 'none' : 'grayscale(1)',
              }}
            >
              📌
            </Box>
          </Tooltip>
        )}
      </Box>

      {showType && (
        <Box
          sx={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 0.75,
            minWidth: 0,
          }}
        >
          <Typography
            variant="caption"
            noWrap
            title={subtitleText}
            sx={{
              fontSize: '11px',
              lineHeight: 1.25,
              color: 'text.secondary',
              opacity: 0.85,
              flex: 1,
              minWidth: 0,
            }}
          >
            {subtitleText}
          </Typography>

          {!isPreset && !unresolved && (
            <DelayBadge
              delayState={delayState}
              formattedDelay={formattedDelay}
              delayColor={delayColor}
              checkLabel={t('shared.actions.check')}
              onClick={handleDelayClick}
            />
          )}
        </Box>
      )}
    </Box>
  )
})

interface DelayBadgeProps {
  delayState: ReturnType<typeof classifyDelay>
  formattedDelay: string
  delayColor: string
  checkLabel: string
  onClick: (event: React.MouseEvent) => void
}

function DelayBadge({
  delayState,
  formattedDelay,
  delayColor,
  checkLabel,
  onClick,
}: DelayBadgeProps) {
  const theme = useTheme()
  const isDark = theme.palette.mode === 'dark'

  if (delayState === 'testing') {
    return (
      <Box
        sx={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          minWidth: 28,
          height: 18,
          flexShrink: 0,
        }}
      >
        <CircularProgress size={12} thickness={5} />
      </Box>
    )
  }

  if (delayState === 'untested') {
    return (
      <Box
        component="span"
        className="node-check-action"
        onClick={onClick}
        sx={{
          opacity: 0,
          transition: 'opacity 120ms ease, background-color 120ms ease',
          px: 0.65,
          py: '1px',
          borderRadius: '5px',
          fontSize: '11px',
          fontWeight: 500,
          lineHeight: 1.4,
          color: 'primary.main',
          bgcolor: alpha(theme.palette.primary.main, isDark ? 0.18 : 0.1),
          flexShrink: 0,
          '&:hover': {
            bgcolor: alpha(theme.palette.primary.main, isDark ? 0.28 : 0.18),
          },
        }}
      >
        {checkLabel}
      </Box>
    )
  }

  const label =
    delayState === 'measured' ? `${formattedDelay}ms` : formattedDelay

  return (
    <Box
      component="span"
      onClick={onClick}
      sx={{
        px: 0.65,
        py: '1px',
        borderRadius: '5px',
        fontSize: '11px',
        fontWeight: 600,
        fontVariantNumeric: 'tabular-nums',
        lineHeight: 1.4,
        color: delayColor || 'text.secondary',
        bgcolor: isDark
          ? alpha('#ffffff', 0.06)
          : alpha(theme.palette.text.primary, 0.055),
        flexShrink: 0,
        transition: 'background-color 120ms ease',
        '&:hover': {
          bgcolor: alpha(theme.palette.primary.main, 0.16),
        },
      }}
    >
      {label}
    </Box>
  )
}
