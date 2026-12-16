import { afterEach, describe, expect, test, vi } from 'vitest'

import delayManager from '@/services/delay'
import type { InteractableProxyMember } from '@/types/proxy-view'

const makeMember = (
  name: string,
  providerName?: string,
): InteractableProxyMember => ({
  kind: 'node',
  ref: { kind: 'node', name, recordId: `${providerName ?? 'core'}:${name}` },
  node: {
    recordId: `${providerName ?? 'core'}:${name}`,
    name,
    type: 'Shadowsocks',
    udp: true,
    xudp: false,
    tfo: false,
    mptcp: false,
    smux: false,
    history: [],
    source: providerName
      ? { kind: 'provider', providerName, proxyName: name }
      : { kind: 'core', proxyName: name },
  },
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('DelayManager.checkGroupsDelay', () => {
  test('deduplicates shared nodes across groups sharing the same test URL and isolates custom URLs', async () => {
    const sharedA = makeMember('HK-01', 'AirportA')
    const sharedB = makeMember('JP-01')

    delayManager.setUrl('GroupA', 'http://cp.cloudflare.com/generate_204')
    delayManager.setUrl('GroupB', 'http://cp.cloudflare.com/generate_204')
    delayManager.setUrl('GroupCustom', 'http://www.gstatic.com/generate_204')

    const calls: Array<{ name: string; url: string; provider?: string }> = []
    vi.spyOn(delayManager, 'unifiedDelayCheck').mockImplementation(
      async (name, url, _timeout, providerName) => {
        calls.push({ name, url, provider: providerName })
        return { delay: url.includes('gstatic') ? 188 : 64 }
      },
    )

    const settled: string[] = []
    await delayManager.checkGroupsDelay(
      [
        { group: 'GroupA', proxies: [sharedA, sharedB] },
        { group: 'GroupB', proxies: [sharedA, sharedB] },
        { group: 'GroupCustom', proxies: [sharedA] },
      ],
      3000,
      {
        concurrency: 2,
        onGroupDone: (group) => settled.push(group),
      },
    )

    // GroupA + GroupB share the same URL -> HK-01 and JP-01 probed once;
    // GroupCustom uses a different URL -> HK-01 probed separately for gstatic.
    expect(calls).toHaveLength(3)
    expect(delayManager.getDelay('HK-01', 'GroupA')).toBe(64)
    expect(delayManager.getDelay('HK-01', 'GroupB')).toBe(64)
    expect(delayManager.getDelay('JP-01', 'GroupB')).toBe(64)
    expect(delayManager.getDelay('HK-01', 'GroupCustom')).toBe(188)
    expect(new Set(settled)).toEqual(
      new Set(['GroupA', 'GroupB', 'GroupCustom']),
    )
  })

  test('respects bounded concurrency across multiple groups', async () => {
    let active = 0
    let peak = 0
    vi.spyOn(delayManager, 'unifiedDelayCheck').mockImplementation(async () => {
      active += 1
      peak = Math.max(peak, active)
      await new Promise((resolve) => setTimeout(resolve, 10))
      active -= 1
      return { delay: 42 }
    })

    const entries = Array.from({ length: 6 }, (_, g) => ({
      group: `ConcurrencyGroup-${g}`,
      proxies: Array.from({ length: 5 }, (_, n) =>
        makeMember(`Node-${g}-${n}`),
      ),
    }))

    await delayManager.checkGroupsDelay(entries, 3000, { concurrency: 4 })
    expect(peak).toBeLessThanOrEqual(4)
    expect(peak).toBeGreaterThan(1)
  })
})
