import type {
  ProxyChain_Serialize as SavedChain,
  ProxyProviderVehicleType,
  ProxySubscriptionInfo,
} from '@/services/bindings'
import {
  generatedChainNodeNames,
  getRecord,
  resolveMember,
  type ProxyGroupView,
  type ProxyNodeView,
  type ProxyViewV1,
} from '@/types/proxy-view'
import { classifyDelay } from '@/utils/delay'

import type { ResolvedMemberOccurrence } from './use-render-list'

export type ProxyViewTab = 'groups' | 'providers'
export type ProxyGroupFolder = 'all' | 'policy' | 'node'

/**
 * Collects every group name known to the core (including hidden groups) so
 * policy-group vs node-group classification matches zashboard's `groupSet`.
 */
export function buildGroupNameSet(
  proxyView: ProxyViewV1 | undefined,
): Set<string> {
  const names = new Set<string>()
  if (!proxyView) return names
  if (proxyView.global) names.add(proxyView.global.name)
  for (const group of proxyView.groups) {
    names.add(group.name)
  }
  return names
}

/**
 * Matches zashboard `isNodeOnly(group)`:
 * `g.all.length > 0 && !g.all.some((member) => groupSet.has(member))`.
 * Groups backed by `use` proxy-providers only contain concrete nodes (not in
 * `groupNameSet`) and therefore classify as node groups.
 */
function isNodeOnlyGroup(
  group: ProxyGroupView,
  groupNameSet: ReadonlySet<string>,
): boolean {
  if (group.members.length === 0) return false
  return !group.members.some(
    (member) => member.kind === 'group' || groupNameSet.has(member.name),
  )
}

export function partitionProxyGroups(
  groups: readonly ProxyGroupView[],
  groupNameSet: ReadonlySet<string>,
): {
  all: readonly ProxyGroupView[]
  policyGroups: ProxyGroupView[]
  nodeGroups: ProxyGroupView[]
} {
  const policyGroups: ProxyGroupView[] = []
  const nodeGroups: ProxyGroupView[] = []
  for (const group of groups) {
    if (isNodeOnlyGroup(group, groupNameSet)) {
      nodeGroups.push(group)
    } else {
      policyGroups.push(group)
    }
  }
  return {
    all: groups,
    policyGroups,
    nodeGroups,
  }
}

export function estimateExpandedBodyHeight(
  memberCount: number,
  showType: boolean,
  approxColumns = 3,
): number {
  const toolbarHeight = 46
  if (memberCount === 0) return toolbarHeight + 92
  const cols = Math.max(1, approxColumns)
  const rows = Math.ceil(memberCount / cols)
  const rowHeight = showType ? 56 : 38
  const gap = 7
  const gridHeight = Math.min(
    380,
    rows * rowHeight + Math.max(0, rows - 1) * gap + 6,
  )
  return toolbarHeight + gridHeight
}

const PRESET_PROXY_NAMES = new Set([
  'DIRECT',
  'REJECT',
  'REJECT-DROP',
  'PASS',
  'COMPATIBLE',
])

const BUILTIN_NODES_KEY = '__builtin_nodes__'
const BUILTIN_NODES_DELAY_GROUP = 'provider::__builtin_nodes__'

export type ProviderCardEntry =
  | {
      kind: 'provider'
      key: string
      delayGroup: string
      name: string
      vehicleType: ProxyProviderVehicleType
      updatedAt?: string
      subscriptionInfo?: ProxySubscriptionInfo
      members: ResolvedMemberOccurrence[]
    }
  | {
      kind: 'builtin'
      key: string
      delayGroup: string
      vehicleType: 'Inline'
      members: ResolvedMemberOccurrence[]
    }

const toNodeOccurrence = (
  node: ProxyNodeView,
  memberIndex: number,
): ResolvedMemberOccurrence => ({
  memberIndex,
  member: {
    kind: 'node',
    ref: {
      kind: 'node',
      name: node.name,
      recordId: node.recordId,
    },
    node,
  },
})

export function buildProviderCardEntries(
  proxyView: ProxyViewV1 | undefined,
  chains: Record<string, SavedChain> = {},
): ProviderCardEntry[] {
  if (!proxyView) return []

  if (proxyView.providers.length > 0) {
    return proxyView.providers.map((provider) => {
      const members: ResolvedMemberOccurrence[] = []
      for (const recordId of provider.proxyRecordIds) {
        const node = getRecord(proxyView, recordId)
        if (!node) continue
        members.push(toNodeOccurrence(node, members.length))
      }
      return {
        kind: 'provider',
        key: `provider:${provider.name}`,
        delayGroup: `provider::${provider.name}`,
        name: provider.name,
        vehicleType: provider.vehicleType,
        updatedAt: provider.updatedAt,
        subscriptionInfo: provider.subscriptionInfo,
        members,
      }
    })
  }

  // Fallback for single-file subscriptions without proxy-providers: surface
  // inline core nodes so the Node Groups tab remains useful.
  const generatedNames = generatedChainNodeNames(chains)
  const collected: ProxyNodeView[] = []
  const seenRecordIds = new Set<string>()
  const pushIfValid = (node: ProxyNodeView | undefined) => {
    if (!node || seenRecordIds.has(node.recordId)) return
    if (PRESET_PROXY_NAMES.has(node.name) || generatedNames.has(node.name))
      return
    seenRecordIds.add(node.recordId)
    collected.push(node)
  }

  for (const recordId of proxyView.standalone) {
    pushIfValid(getRecord(proxyView, recordId))
  }

  if (collected.length === 0) {
    for (const node of Object.values(proxyView.records)) {
      if (node.source.kind === 'core') {
        pushIfValid(node)
      }
    }
  }

  if (collected.length === 0) return []

  return [
    {
      kind: 'builtin',
      key: BUILTIN_NODES_KEY,
      delayGroup: BUILTIN_NODES_DELAY_GROUP,
      vehicleType: 'Inline',
      members: collected.map((node, index) => toNodeOccurrence(node, index)),
    },
  ]
}

export function getCardGridColumnCount(
  containerWidth: number,
  itemCount: number,
): number {
  if (itemCount <= 1) return 1
  if (containerWidth >= 1400) return 3
  if (containerWidth >= 720) return 2
  return 1
}

export function distributeIntoColumns<T>(
  items: readonly T[],
  columnCount: number,
): T[][] {
  if (items.length === 0) return []
  const count = Math.max(1, Math.min(columnCount, items.length))
  const columns: T[][] = Array.from({ length: count }, () => [])
  items.forEach((item, index) => {
    columns[index % count].push(item)
  })
  return columns
}

export function resolveSelectedChain(
  proxyView: ProxyViewV1,
  group: ProxyGroupView,
  groupByName?: ReadonlyMap<string, ProxyGroupView>,
): string[] {
  const chain: string[] = []
  const visited = new Set<string>([group.name])
  let current: ProxyGroupView | undefined = group

  while (current?.now && chain.length < 4) {
    const nextName: string = current.now
    chain.push(nextName)
    if (visited.has(nextName)) break
    visited.add(nextName)
    if (groupByName) {
      current = groupByName.get(nextName)
    } else {
      current =
        proxyView.global && proxyView.global.name === nextName
          ? proxyView.global
          : proxyView.groups.find((item) => item.name === nextName)
    }
  }

  return chain
}

export function resolveGroupOccurrences(
  proxyView: ProxyViewV1,
  group: ProxyGroupView,
): ResolvedMemberOccurrence[] {
  return group.members.map((member, memberIndex) => ({
    memberIndex,
    member: resolveMember(proxyView, member),
  }))
}

export function matchesGroupSearch(
  group: ProxyGroupView,
  query: string,
): boolean {
  const normalized = query.trim().toLowerCase()
  if (!normalized) return true
  if (group.name.toLowerCase().includes(normalized)) return true
  if (group.type.toLowerCase().includes(normalized)) return true
  if (group.now?.toLowerCase().includes(normalized)) return true
  return group.members.some((member) =>
    member.name.toLowerCase().includes(normalized),
  )
}

export function matchesProviderSearch(
  entry: ProviderCardEntry,
  displayName: string,
  query: string,
): boolean {
  const normalized = query.trim().toLowerCase()
  if (!normalized) return true
  if (displayName.toLowerCase().includes(normalized)) return true
  if (entry.vehicleType.toLowerCase().includes(normalized)) return true
  return entry.members.some(({ member }) =>
    member.ref.name.toLowerCase().includes(normalized),
  )
}

export function formatProxyType(type: string): string {
  const normalized = type.trim()
  if (!normalized) return ''
  const lower = normalized.toLowerCase()
  if (lower === 'shadowsocks') return 'SS'
  if (lower === 'shadowsocksr') return 'SSR'
  if (lower === 'hysteria2') return 'HY2'
  if (lower === 'hysteria') return 'HY'
  if (lower === 'wireguard') return 'WG'
  if (lower === 'urltest') return 'URLTest'
  if (lower === 'loadbalance') return 'LB'
  return normalized
}

export function getDelayColorClass(delay: number, timeout: number): string {
  switch (classifyDelay(delay, timeout)) {
    case 'untested':
    case 'testing':
      return ''
    case 'timeout':
    case 'error':
      return 'is-delay-bad'
    case 'measured':
      if (delay >= 400) return 'is-delay-slow'
      if (delay >= 250) return 'is-delay-medium'
      return 'is-delay-good'
  }
}

export function memberOccurrenceKey(
  scope: string,
  occurrence: ResolvedMemberOccurrence,
): string {
  const { memberIndex, member } = occurrence
  const identity =
    member.kind === 'node' ? member.node.recordId : member.ref.name
  return `${scope}:${memberIndex}:${identity}`
}
