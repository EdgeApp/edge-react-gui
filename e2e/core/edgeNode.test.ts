/**
 * @jest-environment node
 */
import Module from 'node:module'
import { join } from 'node:path'

import { describe, expect, it, jest } from '@jest/globals'
import {
  addEdgeCorePlugins,
  lockEdgeCorePlugins,
  makeEdgeContext
} from 'edge-core-js'

import {
  changeServerOf,
  installAbiStandIns,
  missingAbiStandIn,
  openNodeContext
} from './edgeNode'

// Hoisted above the imports, so the factory makes its own mocks:
jest.mock('edge-core-js', () => ({
  makeEdgeContext: jest.fn(async (opts: unknown) => ({ opts })),
  addEdgeCorePlugins: jest.fn(),
  lockEdgeCorePlugins: jest.fn()
}))

const bitcoin = (): unknown => 'bitcoin plugin'
const ethereum = (): unknown => 'ethereum plugin'
const packages = [
  () => ({ bitcoin, litecoin: bitcoin } as any),
  () => ({ ethereum, bitcoin: ethereum } as any)
]

describe('openNodeContext', () => {
  it('registers plugins once and points core at the stack', async () => {
    const opts = {
      hosts: {
        login: 'https://login.p01.example.com',
        sync: 'https://sync.p01.example.com',
        info: 'https://info.p01.example.com',
        control: 'https://control.p01.example.com'
      },
      key: { apiKey: 'harnessKey', apiSecret: '00ff' },
      pluginIds: ['bitcoin'],
      path: '/scratch/build'
    }
    await openNodeContext(opts, packages)
    await openNodeContext({ ...opts, pluginIds: ['ethereum'] }, packages)
    expect(addEdgeCorePlugins).toHaveBeenCalledTimes(1)
    // Every plugin, the first package's winning a shared id:
    expect(addEdgeCorePlugins).toHaveBeenCalledWith({
      bitcoin,
      litecoin: bitcoin,
      ethereum
    })
    await expect(
      openNodeContext({ ...opts, pluginIds: ['bitcoin', 'monero'] }, packages)
    ).rejects.toThrow('No currency plugin for monero')
    await openNodeContext(opts, packages)
    expect(lockEdgeCorePlugins).toHaveBeenCalledTimes(1)
    expect(makeEdgeContext).toHaveBeenLastCalledWith({
      apiKey: 'harnessKey',
      apiSecret: Uint8Array.from([0, 255]),
      appId: '',
      path: '/scratch/build',
      loginServer: 'https://login.p01.example.com',
      infoServer: 'https://info.p01.example.com',
      syncServer: 'https://sync.p01.example.com',
      changeServer: 'wss://change.p01.example.com',
      plugins: { bitcoin: true },
      skipBlockHeight: true
    })
    // Core's own log only when there is a place for it:
    const onLog = (): void => {}
    await openNodeContext({ ...opts, onLog }, packages)
    expect(makeEdgeContext).toHaveBeenLastCalledWith(
      expect.objectContaining({ onLog })
    )
  })
})

describe('the accountbased ABI stand-in', () => {
  const inPlugin =
    '/app/node_modules/edge-currency-accountbased/lib/ethereum/networkAdapters/RpcAdapter.js'

  it('answers only a missing ABI that accountbased asks for', () => {
    const standIn = join(__dirname, 'emptyAbi.json')
    expect(missingAbiStandIn('../abi/ETH_BAL_CHECKER_ABI.json', inPlugin)).toBe(
      standIn
    )
    expect(
      missingAbiStandIn('../abi/X.json', '/app/src/thing.js')
    ).toBeUndefined()
    expect(missingAbiStandIn('./abi/X.json', inPlugin)).toBeUndefined()
    expect(missingAbiStandIn('../abi/X.json', undefined)).toBeUndefined()
  })

  it('resolves through Node only when the real file is missing, once installed', () => {
    const resolver = Module as unknown as {
      _resolveFilename: (request: string, parent?: object) => string
    }
    const lines: string[] = []
    installAbiStandIns(() => {})
    installAbiStandIns(line => {
      lines.push(line)
    })
    expect(
      resolver._resolveFilename('../abi/NODE_INTERFACE_ABI.json', {
        filename: inPlugin
      })
    ).toBe(join(__dirname, 'emptyAbi.json'))
    expect(lines).toEqual([
      '../abi/NODE_INTERFACE_ABI.json is missing from edge-currency-accountbased; using an empty ABI'
    ])
    expect(resolver._resolveFilename('node:fs')).toBe('node:fs')
    expect(() =>
      resolver._resolveFilename('./no-such-file.json', { filename: inPlugin })
    ).toThrow()
  })
})

describe('changeServerOf', () => {
  it('turns the login host into the change host, and refuses another shape', () => {
    expect(changeServerOf('https://login.p01.example.com')).toBe(
      'wss://change.p01.example.com'
    )
    expect(changeServerOf('https://login.p01.example.com/')).toBe(
      'wss://change.p01.example.com'
    )
    expect(() => changeServerOf('https://auth.p01.example.com')).toThrow(
      "The stack's login host must be https://login.<stack>"
    )
  })
})
