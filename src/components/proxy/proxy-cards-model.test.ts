import { describe, expect, test } from 'vitest'

import type { ProxyViewV1 } from '@/types/proxy-view'

import {
  buildProviderCardEntries,
  distributeIntoColumns,
  getCardGridColumnCount,
  resolveSelectedChain,
} from './proxy-cards-model'

const baseCaps = {
  udp: true,
  xudp: false,
  tfo: false,
  mptcp: false,
  smux: false,
}

const makeNode = (
  recordId: string,
  name: string,
  source:
    | { kind: 'core'; proxyName: string }
    | { kind: 'provider'; providerName: string; proxyName: string },
) => ({
  recordId,
  name,
  type: 'Shadowsocks',
  history: [],
  source,
  ...baseCaps,
})

describe('proxy-cards-model', () => {
  test('builds provider entries when proxy-providers exist and falls back to built-in nodes otherwise', () => {
    const providerView: ProxyViewV1 = {
      schemaVersion: 1,
      orderSource: 'runtime',
      providerState: 'ready',
      global: null,
      direct: 'DIRECT',
      groups: [],
      records: {
        'p:0:0': makeNode('p:0:0', 'HK-01', {
          kind: 'provider',
          providerName: 'AirportA',
          proxyName: 'HK-01',
        }),
      },
      standalone: [],
      providers: [
        {
          name: 'AirportA',
          vehicleType: 'HTTP',
          updatedAt: '2026-01-01T00:00:00Z',
          proxyRecordIds: ['p:0:0'],
        },
      ],
    }

    const providerEntries = buildProviderCardEntries(providerView)
    expect(providerEntries).toHaveLength(1)
    expect(providerEntries[0].kind).toBe('provider')
    expect(providerEntries[0].members).toHaveLength(1)

    const inlineOnlyView: ProxyViewV1 = {
      schemaVersion: 1,
      orderSource: 'runtime',
      providerState: 'ready',
      global: null,
      direct: 'DIRECT',
      groups: [],
      records: {
        'c:0': makeNode('c:0', 'DIRECT', { kind: 'core', proxyName: 'DIRECT' }),
        'c:1': makeNode('c:1', 'JP-01', { kind: 'core', proxyName: 'JP-01' }),
        'c:2': makeNode('c:2', 'US-01', { kind: 'core', proxyName: 'US-01' }),
      },
      standalone: ['c:0', 'c:1', 'c:2'],
      providers: [],
    }

    const fallbackEntries = buildProviderCardEntries(inlineOnlyView)
    expect(fallbackEntries).toHaveLength(1)
    expect(fallbackEntries[0].kind).toBe('builtin')
    expect(fallbackEntries[0].members.map((m) => m.member.ref.name)).toEqual([
      'JP-01',
      'US-01',
    ])
  })

  test('computes responsive column counts and round-robin column distribution', () => {
    expect(getCardGridColumnCount(1600, 1)).toBe(1)
    expect(getCardGridColumnCount(600, 4)).toBe(1)
    expect(getCardGridColumnCount(1000, 4)).toBe(2)
    expect(getCardGridColumnCount(1500, 4)).toBe(3)

    expect(distributeIntoColumns(['a', 'b', 'c', 'd', 'e'], 2)).toEqual([
      ['a', 'c', 'e'],
      ['b', 'd'],
    ])
    expect(distributeIntoColumns(['a', 'b', 'c', 'd'], 3)).toEqual([
      ['a', 'd'],
      ['b'],
      ['c'],
    ])
  })

  test('resolves nested group selection chains with cycle protection', () => {
    const view: ProxyViewV1 = {
      schemaVersion: 1,
      orderSource: 'runtime',
      providerState: 'ready',
      global: null,
      direct: 'DIRECT',
      groups: [
        {
          name: 'Proxy',
          type: 'Selector',
          now: 'HongKong',
          history: [],
          members: [{ kind: 'group', name: 'HongKong' }],
          ...baseCaps,
        },
        {
          name: 'HongKong',
          type: 'URLTest',
          now: 'HK-01',
          history: [],
          members: [{ kind: 'node', name: 'HK-01', recordId: 'c:0' }],
          ...baseCaps,
        },
      ],
      records: {
        'c:0': makeNode('c:0', 'HK-01', { kind: 'core', proxyName: 'HK-01' }),
      },
      standalone: ['c:0'],
      providers: [],
    }

    expect(resolveSelectedChain(view, view.groups[0])).toEqual([
      'HongKong',
      'HK-01',
    ])
  })
})
