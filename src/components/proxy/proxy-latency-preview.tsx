import { memo, useMemo } from 'react'

import delayManager, { type DelaySnapshot } from '@/services/delay'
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
  timeout?: number
  delaySnapshot?: DelaySnapshot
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
  timeout = DEFAULT_DELAY_TIMEOUT,
  delaySnapshot,
  onSelectNode,
}: Props) {
  const evaluated = useMemo(
    () =>
      members.map((occurrence) => {
        const delay = delaySnapshot
          ? delaySnapshot.of(occurrence.member)
          : delayManager.getDelayFix(occurrence.member, groupName)
        return {
          occurrence,
          delay,
          bucket: classifyBucket(delay, timeout),
        }
      }),
    [delaySnapshot, groupName, members, timeout],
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
      <div className="cvr-proxy-preview-dots">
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
            <span
              key={memberOccurrenceKey(groupName, occurrence)}
              title={label}
              className={`cvr-proxy-preview-dot is-bucket-${bucket}${
                canClick ? ' is-clickable' : ''
              }${isSelected ? ' is-selected' : ''}`}
              onClick={
                canClick
                  ? (event) => {
                      event.stopPropagation()
                      onSelectNode?.(member)
                    }
                  : undefined
              }
            >
              {isSelected && <span className="cvr-proxy-preview-dot__inner" />}
            </span>
          )
        })}
      </div>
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
    <div className="cvr-proxy-preview-bar-wrap">
      <div className="cvr-proxy-preview-bar">
        {segments.map(({ key, count }) =>
          count > 0 ? (
            <span
              key={key}
              className={`cvr-proxy-preview-bar__seg is-bucket-${key}`}
              style={{ width: `${(count * 100) / total}%` }}
            />
          ) : null,
        )}
      </div>
    </div>
  )
})
