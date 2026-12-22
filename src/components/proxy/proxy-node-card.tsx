import { memo, useCallback, useRef, useSyncExternalStore } from 'react'

import delayManager from '@/services/delay'
import {
  isIdleChain,
  isInteractableMember,
  memberDetails,
  type ResolvedProxyMember,
} from '@/types/proxy-view'
import { classifyDelay, DEFAULT_DELAY_TIMEOUT } from '@/utils/delay'

import { formatProxyType, getDelayColorClass } from './proxy-cards-model'

const PRESET_PROXY_NAMES = new Set([
  'DIRECT',
  'REJECT',
  'REJECT-DROP',
  'PASS',
  'COMPATIBLE',
])

const NOOP_SUBSCRIBE = () => () => {}

interface Props {
  groupName: string
  member: ResolvedProxyMember
  timeout?: number
  checkLabel: string
  selected?: boolean
  fixed?: boolean
  fixedTooltip?: string
  showType?: boolean
  onSelect?: (member: ResolvedProxyMember) => void
}

export const ProxyNodeCard = memo(function ProxyNodeCard({
  groupName,
  member,
  timeout = DEFAULT_DELAY_TIMEOUT,
  checkLabel,
  selected = false,
  fixed = false,
  fixedTooltip = '',
  showType = true,
  onSelect,
}: Props) {
  const testingRef = useRef(false)
  const details = memberDetails(member)
  const unresolved = member.kind === 'unresolved'
  const name = member.ref.name
  const isPreset =
    unresolved || isIdleChain(member) || PRESET_PROXY_NAMES.has(name)
  const rawType = unresolved ? member.ref.reason : (details?.type ?? '')
  const now = member.kind === 'group' ? member.group.now : undefined

  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      isPreset
        ? NOOP_SUBSCRIBE()
        : delayManager.subscribeItem(name, groupName, onStoreChange),
    [groupName, isPreset, name],
  )

  const getSnapshot = useCallback(
    () => (isPreset ? -1 : delayManager.getDelayFix(member, groupName)),
    [groupName, isPreset, member],
  )

  const delayValue = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)

  const delayState = classifyDelay(delayValue, timeout)
  const formattedDelay = delayManager.formatDelay(delayValue, timeout)
  const delayColorClass = getDelayColorClass(delayValue, timeout)

  let subtitleText = ''
  if (showType) {
    const capabilityParts: string[] = []
    const formattedType = formatProxyType(rawType)
    if (formattedType) capabilityParts.push(formattedType)
    if (!unresolved && details?.xudp) capabilityParts.push('XUDP')
    else if (!unresolved && details?.udp) capabilityParts.push('UDP')
    if (!unresolved && details?.tfo) capabilityParts.push('TFO')
    if (!unresolved && details?.mptcp) capabilityParts.push('MPTCP')
    if (!unresolved && details?.smux) capabilityParts.push('SMUX')
    subtitleText = now
      ? `${now} · ${capabilityParts.join(' / ')}`
      : capabilityParts.join(' / ')
  }

  const runDelayCheck = () => {
    if (testingRef.current || unresolved || isPreset) return
    if (!isInteractableMember(member)) return
    testingRef.current = true
    void delayManager.checkDelay(member, groupName, timeout).finally(() => {
      testingRef.current = false
    })
  }

  const handleCardClick = () => {
    if (unresolved) return
    if (onSelect) {
      onSelect(member)
      return
    }
    runDelayCheck()
  }

  const handleDelayClick = (event: React.MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    runDelayCheck()
  }

  const handleContextMenu = (event: React.MouseEvent) => {
    if (unresolved || isPreset) return
    event.preventDefault()
    event.stopPropagation()
    runDelayCheck()
  }

  const cardClass = `cvr-proxy-node${selected ? ' is-selected' : ''}${
    unresolved ? ' is-unresolved' : ''
  }${showType ? '' : ' is-compact'}`

  const renderDelayBadge = () => {
    if (isPreset || unresolved) return null
    if (delayState === 'testing') {
      return (
        <span className="cvr-proxy-node__testing">
          <span className="cvr-proxy-spinner" />
        </span>
      )
    }
    if (delayState === 'untested') {
      return (
        <span className="cvr-proxy-node__check" onClick={handleDelayClick}>
          {checkLabel}
        </span>
      )
    }
    const label =
      delayState === 'measured' ? `${formattedDelay}ms` : formattedDelay
    return (
      <span
        className={`cvr-proxy-node__delay${delayColorClass ? ` ${delayColorClass}` : ''}`}
        onClick={handleDelayClick}
      >
        {label}
      </span>
    )
  }

  return (
    <div
      role="button"
      tabIndex={unresolved ? -1 : 0}
      data-node-name={name}
      aria-selected={selected}
      className={cardClass}
      onClick={handleCardClick}
      onContextMenu={handleContextMenu}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          handleCardClick()
        }
      }}
    >
      <div className="cvr-proxy-node__top">
        <span
          className="cvr-proxy-node__name"
          title={now ? `${name} (${now})` : name}
        >
          {name}
        </span>

        {!showType && renderDelayBadge()}

        {fixed && (
          <span
            className="cvr-proxy-node__pin"
            title={fixedTooltip || undefined}
          >
            📌
          </span>
        )}
      </div>

      {showType && (
        <div className="cvr-proxy-node__bottom">
          <span className="cvr-proxy-node__sub" title={subtitleText}>
            {subtitleText}
          </span>
          {renderDelayBadge()}
        </div>
      )}
    </div>
  )
})
