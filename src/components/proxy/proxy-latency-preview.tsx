import { alpha, Box, Tooltip } from '@mui/material'
import { useTheme } from '@mui/material/styles'
import { memo, useMemo } from 'react'

import { useGroupsDelays } from '@/hooks/use-group-delays'
import { useVerge } from '@/hooks/use-verge'
import delayManager from '@/services/delay'
import {
  isInteractableMember,
  type ResolvedProxyMember,
} from '@/types/proxy-view'
import { classifyDelay, DEFAULT_DELAY_TIMEOUT } from '@/utils/delay'

import { memberOccurrenceKey } from './proxy-cards-model'
import type { ResolvedMemberOccurrence } from './use-render-list'

const MAX_DOT_ITEMS = 28

interface Props {
  groupName: string
  members: readonly ResolvedMemberOccurrence[]
  activeName?: string
  selectable?: boolean
  onSelectNode?: (member: ResolvedProxyMember) => void
}

type DelayBucket = 'good' | 'medium' | 'slow' | 'bad' | 'untested'

const classifyBucket = (delay: number, timeout: number): DelayBucket => {
  const state = classifyDelay(delay, timeout)
  if (state === 'timeout' || state === 'error') return 'bad'
  if (state !== 'measured') return 'untested'
  if (delay >= 400) return 'slow'
  if (delay >= 250) return 'medium'
  return 'good'
}

export const ProxyLatencyPreview = memo(function ProxyLatencyPreview({
  groupName,
  members,
  activeName,
  selectable = false,
  onSelectNode,
}: Props) {
  const theme = useTheme()
  const { verge } = useVerge()
  const timeout = verge?.default_latency_timeout || DEFAULT_DELAY_TIMEOUT
  const groupNameList = useMemo(() => [groupName], [groupName])
  const groupDelays = useGroupsDelays(groupNameList)
  const snapshot = groupDelays.get(groupName)

  const bucketColor = useMemo<Record<DelayBucket, string>>(
    () => ({
      good: theme.palette.success.main,
      medium: theme.palette.primary.main,
      slow: theme.palette.warning.main,
      bad: theme.palette.error.main,
      untested: alpha(theme.palette.text.secondary, 0.28),
    }),
    [theme.palette],
  )

  const evaluated = useMemo(
    () =>
      members.map((occurrence) => {
        const delay = snapshot
          ? snapshot.of(occurrence.member)
          : delayManager.getDelayFix(occurrence.member, groupName)
        return {
          occurrence,
          delay,
          bucket: classifyBucket(delay, timeout),
        }
      }),
    [groupName, members, snapshot, timeout],
  )

  const summary = useMemo(() => {
    const counts: Record<DelayBucket, number> = {
      good: 0,
      medium: 0,
      slow: 0,
      bad: 0,
      untested: 0,
    }
    for (const item of evaluated) {
      counts[item.bucket] += 1
    }
    return counts
  }, [evaluated])

  if (members.length === 0) return null

  if (members.length <= MAX_DOT_ITEMS) {
    return (
      <Box
        sx={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          gap: '5px',
          pt: 1.25,
        }}
      >
        {evaluated.map(({ occurrence, delay, bucket }) => {
          const { member } = occurrence
          const isSelected = activeName === member.ref.name
          const canClick =
            selectable && Boolean(onSelectNode) && isInteractableMember(member)
          const formattedDelay = delayManager.formatDelay(delay, timeout)
          const label =
            formattedDelay === '-'
              ? member.ref.name
              : `${member.ref.name} · ${
                  classifyDelay(delay, timeout) === 'measured'
                    ? `${formattedDelay}ms`
                    : formattedDelay
                }`

          return (
            <Tooltip
              key={memberOccurrenceKey(groupName, occurrence)}
              title={label}
              arrow
              enterDelay={150}
            >
              <Box
                component="span"
                onClick={
                  canClick
                    ? (event) => {
                        event.stopPropagation()
                        onSelectNode?.(member)
                      }
                    : undefined
                }
                sx={{
                  width: 11,
                  height: 11,
                  borderRadius: '3px',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  bgcolor: bucketColor[bucket],
                  cursor: canClick ? 'pointer' : 'default',
                  transition: 'transform 120ms ease, box-shadow 120ms ease',
                  boxShadow: isSelected
                    ? `0 0 0 1.5px ${theme.palette.background.paper}, 0 0 0 3px ${theme.palette.primary.main}`
                    : 'none',
                  '&:hover': canClick
                    ? {
                        transform: 'scale(1.22)',
                      }
                    : undefined,
                }}
              >
                {isSelected && (
                  <Box
                    component="span"
                    sx={{
                      width: 4,
                      height: 4,
                      borderRadius: '50%',
                      bgcolor: '#ffffff',
                    }}
                  />
                )}
              </Box>
            </Tooltip>
          )
        })}
      </Box>
    )
  }

  const total = members.length
  const segments: Array<{ key: DelayBucket; count: number }> = [
    { key: 'good', count: summary.good },
    { key: 'medium', count: summary.medium },
    { key: 'slow', count: summary.slow },
    { key: 'bad', count: summary.bad },
    { key: 'untested', count: summary.untested },
  ]

  return (
    <Box sx={{ pt: 1.5, pb: 0.25 }}>
      <Box
        sx={{
          display: 'flex',
          width: '100%',
          height: 7,
          borderRadius: 999,
          overflow: 'hidden',
          bgcolor: alpha(theme.palette.text.secondary, 0.12),
        }}
      >
        {segments.map(({ key, count }) =>
          count > 0 ? (
            <Box
              key={key}
              sx={{
                width: `${(count * 100) / total}%`,
                height: '100%',
                bgcolor: bucketColor[key],
                transition: 'width 200ms ease',
              }}
            />
          ) : null,
        )}
      </Box>
    </Box>
  )
})
