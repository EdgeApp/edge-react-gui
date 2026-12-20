import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'

import {
  cacheRoot,
  configDir,
  configPath,
  defaultConfig,
  loadConfig,
  stackCacheDir,
  stackLogsDir
} from './config'
import { Blocked } from './errors'

const home = mkdtempSync(join(tmpdir(), 'edge-e2e-config-'))
let counter = 0

function envWith(contents?: string): NodeJS.ProcessEnv {
  const file = join(home, `local-${++counter}.json`)
  if (contents != null) writeFileSync(file, contents)
  return { HOME: home, EDGE_E2E_CONFIG: file }
}

function blocked(fn: () => unknown, pattern: RegExp): void {
  assert.throws(fn, (error: Error) => {
    assert.ok(error instanceof Blocked)
    assert.match(error.message, pattern)
    return true
  })
}

describe('config', () => {
  after(() => {
    rmSync(home, { recursive: true, force: true })
  })

  it('answers defaults for a missing file', () => {
    const env = envWith()
    const config = loadConfig(env)
    assert.deepEqual(config, defaultConfig(env))
    assert.equal(config.cacheDir, join(home, '.cache', 'edge-e2e', 'modules'))
    assert.equal(config.stackTtlMinutes, 1440)
    assert.equal(config.stackCores, 4)
    assert.equal(config.stackMemoryGb, 8)
    // No key, no server, no bucket and no DigitalOcean setting: those come
    // from Mason, and a stack is a Mason machine.
    assert.deepEqual(config.devSpace, { publicBase: 'https://balls.edge.app' })
    for (const key of [
      'keysDir',
      'mason',
      'devicesMason',
      'testingSpace',
      'benchIps',
      'stacksDir',
      'region',
      'size'
    ])
      assert.equal(key in config, false, key)
  })

  it('merges a partial devSpace and keeps the other settings', () => {
    const env = envWith(
      JSON.stringify({
        devSpace: { publicBase: 'https://cdn.example.com' },
        buildTimeoutMinutes: 30
      })
    )
    const config = loadConfig(env)
    assert.deepEqual(config.devSpace, {
      publicBase: 'https://cdn.example.com'
    })
    assert.equal(config.buildTimeoutMinutes, 30)
  })

  it('merges a partial file and keeps unknown keys out', () => {
    const env = envWith(
      JSON.stringify({
        stackTtlMinutes: 90,
        deviceWaitMinutes: 5,
        unknownKey: 'dropped'
      })
    )
    const config: any = loadConfig(env)
    assert.equal(config.stackTtlMinutes, 90)
    assert.equal(config.deviceWaitMinutes, 5)
    assert.equal(config.buildTimeoutMinutes, 90)
    assert.equal(config.unknownKey, undefined)
    assert.equal('unknownKey' in config, false)
  })

  it('blocks on bad JSON, naming the file', () => {
    const env = envWith('{ nope')
    blocked(
      () => loadConfig(env),
      new RegExp(`^${env.EDGE_E2E_CONFIG ?? ''} is not valid JSON$`)
    )
  })

  it('quotes nothing of bad JSON, which may hold a key in a URL', () => {
    const env = envWith(
      '{"evmRpcServers": ["https://a.example/v3/SECRETKEY123",]}'
    )
    assert.throws(
      () => loadConfig(env),
      (error: unknown) =>
        error instanceof Blocked && !error.message.includes('KEY123')
    )
  })

  it('blocks on a non-object', () => {
    blocked(() => loadConfig(envWith('[1]')), /must hold a JSON object/)
    blocked(() => loadConfig(envWith('null')), /must hold a JSON object/)
    blocked(() => loadConfig(envWith('"text"')), /must hold a JSON object/)
  })

  it('blocks a stack TTL, cores or memory that is not a whole number above 0', () => {
    for (const key of ['stackTtlMinutes', 'stackCores', 'stackMemoryGb']) {
      blocked(
        () => loadConfig(envWith(JSON.stringify({ [key]: 0 }))),
        new RegExp(`${key} must be a whole number above 0`)
      )
      blocked(
        () => loadConfig(envWith(JSON.stringify({ [key]: '4' }))),
        new RegExp(`${key} must be a whole number above 0`)
      )
    }
  })

  it('keeps the handle copies and the stack logs under the cache root, from HOME', () => {
    const env = { HOME: home }
    assert.equal(cacheRoot(env), join(home, '.cache', 'edge-e2e'))
    assert.equal(stackCacheDir(env), join(home, '.cache', 'edge-e2e', 'stacks'))
    assert.equal(
      stackLogsDir(env),
      join(home, '.cache', 'edge-e2e', 'stack-logs')
    )
    assert.equal(cacheRoot({}), join(homedir(), '.cache', 'edge-e2e'))
  })

  it('defaults the paths', () => {
    assert.equal(
      configPath({ HOME: home }),
      join(home, '.config', 'edge-e2e', 'local.json')
    )
    assert.equal(
      configPath({ HOME: home, EDGE_E2E_CONFIG: '/x/y.json' }),
      '/x/y.json'
    )
    assert.equal(configDir({}), join(homedir(), '.config', 'edge-e2e'))
    assert.equal(
      defaultConfig({}).cacheDir,
      join(homedir(), '.cache', 'edge-e2e', 'modules')
    )
  })

  it('defaults and merges the device settings', () => {
    const defaults = defaultConfig({ HOME: home })
    assert.equal(defaults.leaseSeconds, 7200)
    assert.equal(defaults.runsDir, join(home, '.cache', 'edge-e2e', 'runs'))
    assert.equal(defaults.buildsDir, join(home, '.cache', 'edge-e2e', 'builds'))
    const config = loadConfig(
      envWith(
        JSON.stringify({
          leaseSeconds: 600,
          excludeDevices: ['phone-1@lab']
        })
      )
    )
    assert.equal(config.leaseSeconds, 600)
    assert.deepEqual(config.excludeDevices, ['phone-1@lab'])
  })

  it('defaults and replaces the pairs of EVM RPC servers', () => {
    const { evmRpcServers } = defaultConfig({ HOME: home })
    assert.deepEqual(evmRpcServers, {
      ethereum: [
        'https://ethereum-rpc.publicnode.com',
        'https://cloudflare-eth.com'
      ],
      base: ['https://base-rpc.publicnode.com', 'https://mainnet.base.org']
    })
    const base = ['https://a.example.com/rpc', 'https://b.example.com']
    const env = envWith(JSON.stringify({ evmRpcServers: { base } }))
    assert.deepEqual(loadConfig(env).evmRpcServers, {
      ethereum: evmRpcServers.ethereum,
      base
    })
  })

  it('blocks RPC servers that are no pair, or where a key could sit', () => {
    const good = 'https://a.example.com'
    const withServers = (evmRpcServers: unknown) => () =>
      loadConfig(envWith(JSON.stringify({ evmRpcServers })))
    for (const servers of [
      good,
      [],
      [good],
      [good, 'https://b.example.com', 'https://c.example.com'],
      [good, `${good}/other`],
      [good, 'http://b.example.com'],
      [good, 'wss://b.example.com'],
      [good, 'b.example.com'],
      [good, 7],
      [good, 'https://user:hunter2pass@b.example.com'],
      [good, 'https://b.example.com/?key=hunter2pass'],
      [good, 'https://b.example.com/?'],
      [good, 'https://b.example.com/#hunter2pass']
    ])
      assert.throws(withServers({ base: servers }), (error: Error) => {
        assert.ok(error instanceof Blocked)
        assert.match(
          error.message,
          /evmRpcServers\.base must be two https URLs on different hosts/
        )
        assert.doesNotMatch(error.message, /hunter2pass/)
        return true
      })
    for (const value of [null, 'x', [good]])
      blocked(
        withServers(value),
        /evmRpcServers must map plugin ids to servers/
      )
  })

  it('ignores the keys of a local.json it does not know, servers and keys among them', () => {
    const env = {
      ...envWith(
        JSON.stringify({
          keysDir: '/k',
          mason: { url: 'https://file.example.test', pin: 'sha256//file' },
          devicesMason: {
            url: 'https://file-devices.example.test',
            name: 'bench'
          },
          testingSpace: { bucket: 'fixture-bucket', region: 'fixture-1' },
          benchIps: ['192.0.2.10'],
          stacksDir: '/old/stacks',
          region: 'fixture-1',
          size: 's-4vcpu-8gb',
          deviceWaitMinutes: 7
        })
      ),
      // Nor does it read server variables of its own:
      EDGE_E2E_MASON_URL: 'https://env.example.test',
      EDGE_E2E_DEVICES_URL: 'https://env-devices.example.test'
    }
    const config: any = loadConfig(env)
    for (const key of [
      'keysDir',
      'mason',
      'devicesMason',
      'testingSpace',
      'benchIps',
      'stacksDir',
      'region',
      'size'
    ])
      assert.equal(key in config, false, key)
    assert.equal(config.deviceWaitMinutes, 7)
  })

  it('blocks bad excludeDevices and a short lease', () => {
    blocked(
      () => loadConfig(envWith(JSON.stringify({ excludeDevices: 'x' }))),
      /excludeDevices must be a list of device ids/
    )
    blocked(
      () => loadConfig(envWith(JSON.stringify({ leaseSeconds: 5 }))),
      /leaseSeconds must be at least 60/
    )
  })
})
