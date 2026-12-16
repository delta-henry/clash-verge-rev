import { useVirtualizer } from '@tanstack/react-virtual'
import {
  memo,
  type Ref,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react'

import type { ResolvedProxyMember } from '@/types/proxy-view'

import { memberOccurrenceKey } from './proxy-cards-model'
import { ProxyNodeCard } from './proxy-node-card'
import type { ResolvedMemberOccurrence } from './use-render-list'

const NODE_MIN_WIDTH = 156
const NODE_GAP = 7
const VIRTUALIZE_THRESHOLD = 36

export interface VirtualNodeGridHandle {
  scrollToNode: (nodeName: string) => void
}

interface Props {
  ref?: Ref<VirtualNodeGridHandle>
  groupName: string
  occurrences: readonly ResolvedMemberOccurrence[]
  selectedName?: string
  fixedName?: string
  fixedTooltip?: string
  showType: boolean
  timeout: number
  checkLabel: string
  onSelect?: (member: ResolvedProxyMember) => void
}

const calcColumns = (width: number) =>
  width > 0
    ? Math.max(1, Math.floor((width + NODE_GAP) / (NODE_MIN_WIDTH + NODE_GAP)))
    : 3

export const VirtualNodeGrid = memo(function VirtualNodeGrid({
  ref,
  groupName,
  occurrences,
  selectedName,
  fixedName,
  fixedTooltip = '',
  showType,
  timeout,
  checkLabel,
  onSelect,
}: Props) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const shouldVirtualize = occurrences.length > VIRTUALIZE_THRESHOLD
  const [columns, setColumns] = useState(3)

  useEffect(() => {
    if (!shouldVirtualize) return
    const element = scrollRef.current
    if (!element || typeof ResizeObserver === 'undefined') return

    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? element.clientWidth
      if (width <= 0) return
      const next = calcColumns(width)
      setColumns((prev) => (prev === next ? prev : next))
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [shouldVirtualize])

  const rowHeight = (showType ? 56 : 38) + NODE_GAP
  const rowCount = shouldVirtualize
    ? Math.ceil(occurrences.length / columns)
    : 0

  const rowVirtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    overscan: 3,
  })

  useEffect(() => {
    if (shouldVirtualize) {
      rowVirtualizer.measure()
    }
  }, [rowHeight, rowVirtualizer, shouldVirtualize])

  useImperativeHandle(
    ref,
    () => ({
      scrollToNode(nodeName: string) {
        if (!nodeName) return
        if (shouldVirtualize) {
          const index = occurrences.findIndex(
            (item) => item.member.ref.name === nodeName,
          )
          if (index >= 0) {
            rowVirtualizer.scrollToIndex(Math.floor(index / columns), {
              align: 'center',
              behavior: 'smooth',
            })
          }
          return
        }
        const container = scrollRef.current
        if (!container) return
        const items =
          container.querySelectorAll<HTMLElement>('[data-node-name]')
        for (const element of items) {
          if (element.dataset.nodeName === nodeName) {
            element.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
            break
          }
        }
      },
    }),
    [columns, occurrences, rowVirtualizer, shouldVirtualize],
  )

  if (!shouldVirtualize) {
    return (
      <div ref={scrollRef} className="cvr-proxy-node-scroll">
        <div className="cvr-proxy-node-grid">
          {occurrences.map((occurrence) => {
            const memberName = occurrence.member.ref.name
            return (
              <ProxyNodeCard
                key={memberOccurrenceKey(groupName, occurrence)}
                groupName={groupName}
                member={occurrence.member}
                timeout={timeout}
                checkLabel={checkLabel}
                selected={selectedName === memberName}
                fixed={Boolean(fixedName && fixedName === memberName)}
                fixedTooltip={fixedTooltip}
                showType={showType}
                onSelect={onSelect}
              />
            )
          })}
        </div>
      </div>
    )
  }

  const virtualRows = rowVirtualizer.getVirtualItems()
  const totalHeight = Math.max(0, rowVirtualizer.getTotalSize() - NODE_GAP)

  return (
    <div ref={scrollRef} className="cvr-proxy-node-scroll">
      <div className="cvr-proxy-node-vlist" style={{ height: totalHeight }}>
        {virtualRows.map((virtualRow) => {
          const start = virtualRow.index * columns
          const end = Math.min(start + columns, occurrences.length)
          const rowItems = occurrences.slice(start, end)
          return (
            <div
              key={virtualRow.key}
              className="cvr-proxy-node-vrow"
              style={{
                transform: `translateY(${virtualRow.start}px)`,
                gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
              }}
            >
              {rowItems.map((occurrence) => {
                const memberName = occurrence.member.ref.name
                return (
                  <ProxyNodeCard
                    key={memberOccurrenceKey(groupName, occurrence)}
                    groupName={groupName}
                    member={occurrence.member}
                    timeout={timeout}
                    checkLabel={checkLabel}
                    selected={selectedName === memberName}
                    fixed={Boolean(fixedName && fixedName === memberName)}
                    fixedTooltip={fixedTooltip}
                    showType={showType}
                    onSelect={onSelect}
                  />
                )
              })}
            </div>
          )
        })}
      </div>
    </div>
  )
})
