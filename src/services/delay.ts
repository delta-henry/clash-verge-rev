import {
  delayProxyByName,
  healthcheckNodeInProvider,
  type ProxyDelay,
} from 'tauri-plugin-mihomo-api'

import {
  memberDetails,
  providerNameOf,
  type InteractableProxyMember,
  type ResolvedProxyMember,
} from '@/types/proxy-view'
import { debugLog } from '@/utils/debug'
import { classifyDelay, DEFAULT_DELAY_TIMEOUT } from '@/utils/delay'
import { isValidUrl } from '@/utils/network'

export type DelaySnapshot = {
  of: (member: ResolvedProxyMember) => number
}

const hashKey = (name: string, group: string) => `${group ?? ''}::${name}`

export interface DelayUpdate {
  delay: number
  elapsed?: number
  updatedAt: number
}

interface GroupDelayBatchEntry {
  group: string
  proxies: InteractableProxyMember[]
}

interface CheckGroupsDelayOptions {
  concurrency?: number
  onGroupDone?: (group: string) => void
}

const CACHE_TTL = 30 * 60 * 1000
const BATCH_ITEM_FLUSH_MS = 80

class DelayManager {
  private cache = new Map<string, DelayUpdate>()
  private urlMap = new Map<string, string>()

  private listenerMap = new Map<string, (update: DelayUpdate) => void>()
  private itemListeners = new Map<string, Set<() => void>>()

  private groupListenerMap = new Map<string, Set<() => void>>()
  // Consumers compare snapshot identity; replace it only when the group settles.
  private groupSnapshots = new Map<string, DelaySnapshot>()
  private groupSetSnapshots = new Map<
    string,
    ReadonlyMap<string, DelaySnapshot>
  >()
  // Suppress sort notifications until every measurement in a group batch settles.
  private activeBatches = new Map<string, number>()

  private pendingItemUpdates = new Map<string, DelayUpdate>()
  private pendingGroupUpdates = new Set<string>()
  private itemFlushScheduled = false
  private groupFlushScheduled = false

  private hasItemListener(key: string): boolean {
    return (
      this.listenerMap.has(key) || (this.itemListeners.get(key)?.size ?? 0) > 0
    )
  }

  private scheduleOnNextFrame(run: () => void): void {
    if (typeof window !== 'undefined') {
      if (typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(run)
        return
      }
      if (typeof window.setTimeout === 'function') {
        window.setTimeout(run, 0)
        return
      }
    }

    queueMicrotask(run)
  }

  private scheduleItemFlush() {
    if (this.itemFlushScheduled) return
    this.itemFlushScheduled = true

    const flush = () => {
      this.itemFlushScheduled = false
      const updates = this.pendingItemUpdates
      this.pendingItemUpdates = new Map()

      updates.forEach((update, key) => {
        const listener = this.listenerMap.get(key)
        if (listener) {
          try {
            listener(update)
          } catch (error) {
            console.error(
              `[DelayManager] Failed to notify node delay listener: ${key}`,
              error,
            )
          }
        }

        const subscribers = this.itemListeners.get(key)
        if (subscribers) {
          for (const subscriber of [...subscribers]) {
            try {
              subscriber()
            } catch (error) {
              console.error(
                `[DelayManager] Failed to notify node delay subscriber: ${key}`,
                error,
              )
            }
          }
        }
      })
    }

    // Coalesce high-frequency updates during batch delay tests so React commits
    // a bounded number of frames instead of re-rendering every 16ms.
    if (
      this.activeBatches.size > 0 &&
      typeof window !== 'undefined' &&
      typeof window.setTimeout === 'function'
    ) {
      window.setTimeout(flush, BATCH_ITEM_FLUSH_MS)
      return
    }

    this.scheduleOnNextFrame(flush)
  }

  private scheduleGroupFlush() {
    if (this.groupFlushScheduled) return
    this.groupFlushScheduled = true

    this.scheduleOnNextFrame(() => {
      this.groupFlushScheduled = false
      const groups = this.pendingGroupUpdates
      this.pendingGroupUpdates = new Set()

      groups.forEach((group) => {
        const listeners = this.groupListenerMap.get(group)
        if (!listeners) return
        // Copied before iterating: a listener is free to unsubscribe as it runs.
        for (const listener of [...listeners]) {
          try {
            listener()
          } catch (error) {
            console.error(
              `[DelayManager] 通知分组延迟监听器失败: ${group}`,
              error,
            )
          }
        }
      })
    })
  }

  private queueGroupNotification(group: string) {
    if ((this.activeBatches.get(group) ?? 0) > 0) return
    // Invalidate only set wrappers that include the settled group.
    this.groupSnapshots.delete(group)
    for (const [key, snapshots] of this.groupSetSnapshots) {
      if (snapshots.has(group)) {
        this.groupSetSnapshots.delete(key)
      }
    }
    this.pendingGroupUpdates.add(group)
    this.scheduleGroupFlush()
  }

  /** Cached set snapshot for `useSyncExternalStore` identity comparisons. */
  groupsDelays(groupKey: string): ReadonlyMap<string, DelaySnapshot> {
    const cached = this.groupSetSnapshots.get(groupKey)
    if (cached) return cached

    const names: string[] = JSON.parse(groupKey)
    const snapshots = new Map(
      names.map((name) => [name, this.groupDelays(name)]),
    )
    this.groupSetSnapshots.set(groupKey, snapshots)
    return snapshots
  }

  /** Cached group snapshot whose identity changes only when that group settles. */
  groupDelays(group: string): DelaySnapshot {
    const existing = this.groupSnapshots.get(group)
    if (existing) return existing

    const snapshot: DelaySnapshot = {
      of: (member) => this.getDelayFix(member, group),
    }
    this.groupSnapshots.set(group, snapshot)
    return snapshot
  }

  setUrl(group: string, url: string) {
    if (!isValidUrl(url)) {
      debugLog(`[DelayManager] 拒绝无效测试URL，组: ${group}, URL: ${url}`)
      this.urlMap.delete(group)
      return
    }
    debugLog(`[DelayManager] 设置测试URL，组: ${group}, URL: ${url}`)
    this.urlMap.set(group, url)
  }

  getUrl(group: string) {
    const url = this.urlMap.get(group)
    debugLog(
      `[DelayManager] 获取测试URL，组: ${group}, URL: ${url || '未设置'}`,
    )
    return url || 'http://cp.cloudflare.com/generate_204'
  }

  setListener(
    name: string,
    group: string,
    listener: (update: DelayUpdate) => void,
  ) {
    const key = hashKey(name, group)
    this.listenerMap.set(key, listener)
  }

  removeListener(name: string, group: string) {
    const key = hashKey(name, group)
    this.listenerMap.delete(key)
  }

  /** Multi-subscriber item listener for `useSyncExternalStore` consumers. */
  subscribeItem(name: string, group: string, listener: () => void): () => void {
    const key = hashKey(name, group)
    let listeners = this.itemListeners.get(key)
    if (!listeners) {
      listeners = new Set()
      this.itemListeners.set(key, listeners)
    }
    listeners.add(listener)

    return () => {
      const current = this.itemListeners.get(key)
      if (!current) return
      current.delete(listener)
      if (current.size === 0) this.itemListeners.delete(key)
    }
  }

  /** Multiple views may subscribe independently; notifications occur only after settle. */
  addGroupListener(group: string, listener: () => void): () => void {
    const listeners = this.groupListenerMap.get(group) ?? new Set()
    listeners.add(listener)
    this.groupListenerMap.set(group, listeners)

    return () => {
      const current = this.groupListenerMap.get(group)
      if (!current) return
      current.delete(listener)
      if (current.size === 0) this.groupListenerMap.delete(group)
    }
  }

  setDelay(
    name: string,
    group: string,
    delay: number,
    meta?: { elapsed?: number },
  ): DelayUpdate {
    const key = hashKey(name, group)
    debugLog(
      `[DelayManager] 设置延迟，代理: ${name}, 组: ${group}, 延迟: ${delay}`,
    )
    const update: DelayUpdate = {
      delay,
      elapsed: meta?.elapsed,
      updatedAt: Date.now(),
    }

    this.cache.set(key, update)

    if (this.hasItemListener(key)) {
      this.pendingItemUpdates.set(key, update)
      this.scheduleItemFlush()
    }

    return update
  }

  getDelayUpdate(name: string, group: string) {
    const key = hashKey(name, group)
    const entry = this.cache.get(key)
    if (!entry) return undefined

    if (Date.now() - entry.updatedAt > CACHE_TTL) {
      this.cache.delete(key)
      return undefined
    }

    // Entries are replaced, never mutated, so the cached object is shared
    // directly; readers treat it as immutable.
    return entry
  }

  getDelay(name: string, group: string) {
    const update = this.getDelayUpdate(name, group)
    return update ? update.delay : -1
  }

  getDelayFix(member: ResolvedProxyMember, group: string) {
    if (member.kind === 'unresolved') return -1
    const details = memberDetails(member)
    const name = member.ref.name
    const update = this.getDelayUpdate(name, group)
    if (update && (update.delay >= 0 || update.delay === -2)) {
      return update.delay
    }

    if (details?.history && details.history.length > 0) {
      return details.history[details.history.length - 1].delay || 1e6
    }
    return -1
  }

  async unifiedDelayCheck(
    name: string,
    url: string,
    timeout: number,
    providerName?: string,
  ) {
    if (providerName)
      return healthcheckNodeInProvider(providerName, name, url, timeout)
    return delayProxyByName(name, url, timeout)
  }

  /** A single test may notify immediately; a batch defers notification until it settles. */
  async checkDelay(
    member: InteractableProxyMember,
    group: string,
    timeout: number,
  ): Promise<DelayUpdate> {
    // Entry points own the pending mark; measureDelay only writes results.
    this.setDelay(member.ref.name, group, -2)
    const update = await this.measureDelay(member, group, timeout)
    this.queueGroupNotification(group)
    return update
  }

  private async probeMemberDelay(
    member: InteractableProxyMember,
    url: string,
    timeout: number,
    onRetry?: () => void,
    minDurationMs = 500,
  ): Promise<{ delay: number; elapsed: number }> {
    const name = member.ref.name
    const providerName =
      member.kind === 'node' ? providerNameOf(member.node) : undefined
    const apiName =
      member.kind === 'node' && member.node.source.kind === 'provider'
        ? member.node.source.proxyName
        : name

    const startTime = Date.now()

    try {
      const attempt = () =>
        Promise.race([
          this.unifiedDelayCheck(apiName, url, timeout, providerName),
          new Promise<ProxyDelay>((resolve) => {
            setTimeout(() => resolve({ delay: 0 }), timeout)
          }),
        ])

      let result = await attempt()
      // Retried once before anything is published, so a transient failure never surfaces.
      if (classifyDelay(result.delay, timeout) === 'timeout') {
        onRetry?.()
        result = await attempt()
      }

      const elapsedTime = Date.now() - startTime
      if (minDurationMs > 0 && elapsedTime < minDurationMs) {
        await new Promise((resolve) =>
          setTimeout(resolve, minDurationMs - elapsedTime),
        )
      }

      return { delay: result.delay, elapsed: elapsedTime }
    } catch (error) {
      if (minDurationMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, minDurationMs))
      }
      console.error(
        `[DelayManager] Delay check failed for proxy: ${name}`,
        error,
      )
      return { delay: 1e6, elapsed: Date.now() - startTime }
    }
  }

  private async measureDelay(
    member: InteractableProxyMember,
    group: string,
    timeout: number,
    onRetry?: () => void,
  ): Promise<DelayUpdate> {
    const name = member.ref.name
    const url = this.getUrl(group)
    const { delay, elapsed } = await this.probeMemberDelay(
      member,
      url,
      timeout,
      onRetry,
      500,
    )
    return this.setDelay(name, group, delay, { elapsed })
  }

  async checkListDelay(
    proxies: InteractableProxyMember[],
    group: string,
    timeout: number,
    concurrency = 36,
  ) {
    debugLog(
      `[DelayManager] 批量测试延迟开始，组: ${group}, 数量: ${proxies.length}, 并发数: ${concurrency}`,
    )
    const names = proxies.map((member) => member.ref.name)
    this.activeBatches.set(group, (this.activeBatches.get(group) ?? 0) + 1)
    names.forEach((name) => {
      this.setDelay(name, group, -2)
    })

    let index = 0
    let detached = 0
    const startTime = Date.now()

    const help = async (): Promise<void> => {
      const currMember = proxies[index++]
      if (!currMember) return
      const currName = currMember.ref.name
      // A retry frees its slot so dead nodes do not halve the throughput.
      let next: Promise<void> | undefined

      try {
        // Stagger requests so a batch does not hit the core at once.
        if (index > 1) {
          await new Promise((resolve) =>
            setTimeout(resolve, Math.random() * 200),
          )
        }

        // Do not reorder a list around the pointer while batch results are arriving.
        await this.measureDelay(currMember, group, timeout, () => {
          // Bounds a batch to twice its concurrency.
          if (detached >= actualConcurrency) return
          detached++
          next = help()
        })
      } catch (error) {
        console.error(
          `[DelayManager] 批量测试单个代理出错，代理: ${currName}`,
          error,
        )
        this.setDelay(currName, group, 1e6)
      }

      if (next) detached--
      return next ?? help()
    }

    const actualConcurrency = Math.min(concurrency, names.length, 10)
    debugLog(`[DelayManager] 实际并发数: ${actualConcurrency}`)

    const promiseList: Promise<void>[] = []
    for (let i = 0; i < actualConcurrency; i++) {
      promiseList.push(help())
    }

    try {
      await Promise.all(promiseList)
    } finally {
      // Always release the batch and notify; otherwise failures leave stale sort state.
      const remaining = (this.activeBatches.get(group) ?? 1) - 1
      if (remaining > 0) {
        this.activeBatches.set(group, remaining)
      } else {
        this.activeBatches.delete(group)
        this.queueGroupNotification(group)
      }
    }
    const totalTime = Date.now() - startTime
    debugLog(
      `[DelayManager] 批量测试延迟完成，组: ${group}, 总耗时: ${totalTime}ms`,
    )
  }

  /**
   * Batch-tests multiple groups under one bounded worker pool, deduplicating
   * identical `(url, provider, proxy)` probes across groups so shared nodes are
   * measured once and fanned out to every participating group.
   */
  async checkGroupsDelay(
    entries: readonly GroupDelayBatchEntry[],
    timeout: number,
    options?: CheckGroupsDelayOptions,
  ) {
    interface ProbeTarget {
      group: string
      name: string
    }
    interface ProbeTask {
      member: InteractableProxyMember
      url: string
      targets: ProbeTarget[]
      groups: Set<string>
    }

    const probeTasksByKey = new Map<string, ProbeTask>()
    const pendingByGroup = new Map<string, number>()
    const activeGroups: string[] = []

    for (const entry of entries) {
      if (entry.proxies.length === 0) {
        options?.onGroupDone?.(entry.group)
        continue
      }
      const url = this.getUrl(entry.group)
      const seenTargetsInGroup = new Set<string>()
      let groupTaskCount = 0

      for (const member of entry.proxies) {
        const name = member.ref.name
        const providerName =
          member.kind === 'node' ? providerNameOf(member.node) : undefined
        const apiName =
          member.kind === 'node' && member.node.source.kind === 'provider'
            ? member.node.source.proxyName
            : name
        const probeKey = `${url}\0${providerName ?? ''}\0${apiName}`

        let task = probeTasksByKey.get(probeKey)
        if (!task) {
          task = {
            member,
            url,
            targets: [],
            groups: new Set(),
          }
          probeTasksByKey.set(probeKey, task)
        }

        if (!seenTargetsInGroup.has(name)) {
          seenTargetsInGroup.add(name)
          task.targets.push({ group: entry.group, name })
        }

        if (!task.groups.has(entry.group)) {
          task.groups.add(entry.group)
          groupTaskCount += 1
        }
      }

      if (groupTaskCount === 0) {
        options?.onGroupDone?.(entry.group)
        continue
      }

      activeGroups.push(entry.group)
      pendingByGroup.set(entry.group, groupTaskCount)
      this.activeBatches.set(
        entry.group,
        (this.activeBatches.get(entry.group) ?? 0) + 1,
      )
    }

    const probeTasks = [...probeTasksByKey.values()]
    if (probeTasks.length === 0) return

    for (const task of probeTasks) {
      for (const target of task.targets) {
        this.setDelay(target.name, target.group, -2)
      }
    }

    const releasedGroups = new Set<string>()
    const releaseGroup = (group: string) => {
      if (releasedGroups.has(group)) return
      releasedGroups.add(group)
      const remaining = (this.activeBatches.get(group) ?? 1) - 1
      if (remaining > 0) {
        this.activeBatches.set(group, remaining)
      } else {
        this.activeBatches.delete(group)
        this.queueGroupNotification(group)
      }
      options?.onGroupDone?.(group)
    }

    const actualConcurrency = Math.min(
      Math.max(1, options?.concurrency ?? 16),
      probeTasks.length,
    )
    let index = 0
    let detached = 0

    const worker = async (): Promise<void> => {
      const task = probeTasks[index++]
      if (!task) return
      let next: Promise<void> | undefined

      try {
        const { delay, elapsed } = await this.probeMemberDelay(
          task.member,
          task.url,
          timeout,
          () => {
            if (detached >= actualConcurrency) return
            detached++
            next = worker()
          },
          0,
        )

        for (const target of task.targets) {
          this.setDelay(target.name, target.group, delay, { elapsed })
        }
      } catch (error) {
        console.error(
          `[DelayManager] Multi-group delay probe failed for proxy: ${task.member.ref.name}`,
          error,
        )
        for (const target of task.targets) {
          this.setDelay(target.name, target.group, 1e6)
        }
      } finally {
        for (const group of task.groups) {
          const left = (pendingByGroup.get(group) ?? 1) - 1
          pendingByGroup.set(group, left)
          if (left <= 0) {
            releaseGroup(group)
          }
        }
      }

      if (next) detached--
      return next ?? worker()
    }

    try {
      const workers: Promise<void>[] = []
      for (let i = 0; i < actualConcurrency; i++) {
        workers.push(worker())
      }
      await Promise.all(workers)
    } finally {
      for (const group of activeGroups) {
        releaseGroup(group)
      }
    }
  }

  formatDelay(delay: number, timeout = DEFAULT_DELAY_TIMEOUT) {
    switch (classifyDelay(delay, timeout)) {
      case 'untested':
        return '-'
      case 'testing':
        return 'testing'
      case 'timeout':
        return 'Timeout'
      case 'error':
        return 'Error'
      case 'measured':
        return `${delay}`
    }
  }

  formatDelayColor(delay: number, timeout = DEFAULT_DELAY_TIMEOUT) {
    switch (classifyDelay(delay, timeout)) {
      case 'untested':
      case 'testing':
        return ''
      case 'timeout':
      case 'error':
        return 'error.main'
      case 'measured':
        // Colour and signal bars intentionally use different grading thresholds.
        if (delay >= 400) return 'warning.main'
        if (delay >= 250) return 'primary.main'
        return 'success.main'
    }
  }
}

export default new DelayManager()
