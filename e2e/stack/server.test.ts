/**
 * @jest-environment node
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'

import { captchaFixture } from '../test/captchaFixture'
import { makeFakeCouch } from '../test/fakeCouch'
import { asCaptchaModes } from './captcha'
import { asStackConfig, loadStackConfig } from './config'
import type { ControlDeps } from './routes'
import {
  hasToken,
  httpProbe,
  main,
  makeControlServer,
  route,
  systemctlFailure,
  systemdRestart,
  systemdUnitState
} from './server.ts' // Not './server', which resolves to the server.js entry.

const config = asStackConfig({
  port: 8090,
  token: 'secret-token',
  couchUrl: 'http://127.0.0.1:5984',
  worldsDir: '/nowhere',
  units: [
    {
      name: 'login',
      unit: 'edge-login',
      port: 8010,
      logFile: '/nowhere/login.log'
    }
  ]
})

let deps: ControlDeps
let server: Server | undefined
let restarted: string[]

beforeEach(() => {
  jest.useRealTimers()
  restarted = []
  deps = {
    config,
    couch: makeFakeCouch(),
    unitState: async () => 'active',
    restartUnit: async unit => {
      restarted.push(unit)
    },
    probe: async () => true,
    sleep: async () => {}
  }
})

afterEach(async () => {
  server?.closeAllConnections()
  if (server != null) await new Promise(resolve => server?.close(resolve))
  server = undefined
})

async function listen(): Promise<string> {
  server = makeControlServer(deps)
  await new Promise<void>(resolve => server?.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

describe('hasToken', () => {
  it('needs the exact bearer token', () => {
    expect(hasToken('Bearer secret-token', 'secret-token')).toBe(true)
    expect(hasToken('Bearer secret-tokeN', 'secret-token')).toBe(false)
    expect(hasToken('Bearer short', 'secret-token')).toBe(false)
    expect(hasToken('secret-token', 'secret-token')).toBe(false)
    expect(hasToken(undefined, 'secret-token')).toBe(false)
  })
})

describe('route', () => {
  const at = (path: string): URL => new URL(path, 'http://control')
  const noBody = async (): Promise<unknown> => ({})

  it('dispatches each route', async () => {
    expect((await route(deps, 'GET', at('/health'), noBody)).status).toBe(200)
    expect(
      (await route(deps, 'POST', at('/world/restore'), noBody)).status
    ).toBe(400)
    expect((await route(deps, 'POST', at('/couch/find'), noBody)).status).toBe(
      400
    )
    expect(
      (await route(deps, 'POST', at('/login/api-keys'), noBody)).status
    ).toBe(400)
    expect(
      (await route(deps, 'DELETE', at('/login/api-keys/k1?appId=x'), noBody))
        .status
    ).toBe(404)
    expect(
      (await route(deps, 'GET', at('/server-log?unit=login'), noBody)).status
    ).toBe(200)
    expect(
      (await route(deps, 'POST', at('/world/capture'), noBody)).status
    ).toBe(400)
    // This config has no rates or push server:
    expect((await route(deps, 'POST', at('/rates/fixed'), noBody)).status).toBe(
      404
    )
    expect((await route(deps, 'POST', at('/push/notify'), noBody)).status).toBe(
      404
    )
    expect(
      (await route(deps, 'POST', at('/rates/coinrank'), noBody)).status
    ).toBe(404)
    expect(
      (await route(deps, 'POST', at('/login/captcha'), noBody)).body
    ).toEqual({ error: 'this stack has no CAPTCHA modes' })
    expect(
      (await route(deps, 'POST', at('/login/ipValidation'), noBody)).body
    ).toEqual({ error: 'loginId must be base64 of 32 bytes' })
    expect((await route(deps, 'POST', at('/couch/docs'), noBody)).status).toBe(
      400
    )
    expect(
      (await route(deps, 'POST', at('/couch/remove'), noBody)).status
    ).toBe(400)
    expect(
      await route(deps, 'DELETE', at('/login/api-keys/%E0%A4%A'), noBody)
    ).toEqual({ status: 400, body: { error: 'bad apiKey escape' } })
    expect((await route(deps, 'GET', at('/nope'), noBody)).body).toEqual({
      error: 'No route GET /nope'
    })
  })
})

describe('POST /login/captcha', () => {
  it('hands the body to the mode change', async () => {
    deps.config = { ...config, captcha: asCaptchaModes(captchaFixture()) }
    const base = await listen()
    const response = await fetch(`${base}/login/captcha`, {
      method: 'POST',
      headers: { authorization: 'Bearer secret-token' },
      body: JSON.stringify({ mode: 'altcha' })
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      mode: 'altcha',
      restarted: ['login']
    })
    expect(restarted).toEqual(['edge-login'])
  })
})

describe('makeControlServer', () => {
  it('refuses a call without the token', async () => {
    const base = await listen()
    const response = await fetch(`${base}/health`)
    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ error: 'unauthorized' })
  })

  it('answers with the token, and reports bad bodies and failures', async () => {
    const base = await listen()
    const headers = { authorization: 'Bearer secret-token' }
    const health = await fetch(`${base}/health`, { headers })
    expect(health.status).toBe(200)
    expect(await health.json()).toMatchObject({ active: true })

    const badJson = await fetch(`${base}/couch/find`, {
      method: 'POST',
      headers,
      body: '{not json'
    })
    expect(badJson.status).toBe(400)
    expect(await badJson.json()).toEqual({ error: 'body is not JSON' })

    deps.couch.find = async () => {
      throw new Error('couch is down')
    }
    const failed = await fetch(`${base}/couch/find`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ db: 'x', selector: {} })
    })
    expect(failed.status).toBe(500)
    expect(await failed.json()).toEqual({ error: 'couch is down' })

    const created = await fetch(`${base}/login/api-keys`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ apiKey: 'k1', apiSecret: '00' })
    })
    expect(created.status).toBe(200)
    deps.probe = async () => false
    deps.readyTimeoutMs = 0
    const unready = await fetch(`${base}/login/api-keys/k1`, {
      method: 'DELETE',
      headers
    })
    expect(unready.status).toBe(503)
    expect(await unready.json()).toEqual({
      error: 'login did not answer within 0s of a restart'
    })

    const empty = await fetch(`${base}/couch/find`, { method: 'POST', headers })
    expect(empty.status).toBe(400)
  })
})

describe('httpProbe', () => {
  it('is true when anything answers HTTP, false when nothing listens', async () => {
    const base = await listen()
    const port = Number(new URL(base).port)
    expect(await httpProbe(port)).toBe(true)
    // Node 18 (Travis) waits out the probe's keep-alive connection on close:
    server?.closeAllConnections()
    await new Promise(resolve => server?.close(resolve))
    server = undefined
    expect(await httpProbe(port)).toBe(false)
  })
})

describe('systemd helpers', () => {
  it('reports a unit it cannot ask about as unknown or failed', async () => {
    const state = await systemdUnitState('edge-e2e-no-such-unit')
    expect(typeof state).toBe('string')
    // systemd's own exit code, or ENOENT on a machine without it:
    await expect(systemdRestart('edge-e2e-no-such-unit')).rejects.toThrow(
      /^systemctl restart edge-e2e-no-such-unit failed \((exit \d+|ENOENT)\): \S/
    )
  })

  it("says why systemctl failed: its exit code and stderr, else node's message", () => {
    const failed = (error: object, stderr: string): string =>
      systemctlFailure(
        ['restart', 'login'],
        Object.assign(new Error('Command failed'), error),
        stderr
      ).message
    expect(failed({ code: 5 }, 'Unit login.service not found.\n')).toBe(
      'systemctl restart login failed (exit 5): Unit login.service not found.'
    )
    expect(failed({ code: 1 }, ' \n')).toBe(
      'systemctl restart login failed (exit 1): Command failed'
    )
    expect(failed({ code: 'ENOENT' }, '')).toBe(
      'systemctl restart login failed (ENOENT): Command failed'
    )
    expect(failed({ code: null, signal: 'SIGTERM' }, '')).toBe(
      'systemctl restart login failed (SIGTERM): Command failed'
    )
  })

  /** systemd's own rule: a sixth start within ten seconds fails the unit. */
  const fakeSystemctl = (
    starts: Record<string, number>
  ): ((...args: string[]) => Promise<void>) => {
    return async (verb, unit) => {
      if (starts[unit] == null) throw new Error(`${unit} is not loaded`)
      if (verb === 'reset-failed') starts[unit] = 0
      else if (++starts[unit] > 5) throw new Error('start-limit-hit')
    }
  }

  it('restarts a unit as often as it is asked to', async () => {
    const starts = { login: 1, info: 5 }
    const run = fakeSystemctl(starts)
    for (let i = 0; i < 12; i++) await systemdRestart('login', run)
    // Only the restarted unit's count is cleared:
    expect(starts).toEqual({ login: 1, info: 5 })
  })

  it('restarts a unit the start limit already failed', async () => {
    const run = fakeSystemctl({ login: 5 })
    await expect(run('restart', 'login')).rejects.toThrow('start-limit-hit')
    await systemdRestart('login', run)
  })

  it('still restarts a unit whose count cannot be cleared', async () => {
    const asked: string[][] = []
    await systemdRestart('login', async (...args) => {
      asked.push(args)
      if (args[0] === 'reset-failed') throw new Error('not loaded')
    })
    expect(asked).toEqual([
      ['reset-failed', 'login'],
      ['restart', 'login']
    ])
  })

  it('reports the uncleared count when the restart fails too', async () => {
    const failing = async (...args: string[]): Promise<void> => {
      throw new Error(`${args[0]} refused`)
    }
    await expect(systemdRestart('login', failing)).rejects.toThrow(
      /^restart refused; before it, reset-failed refused$/
    )
  })
})

describe('config and main', () => {
  it('names the first wrong field', () => {
    expect(() => asStackConfig(null)).toThrow('expected an object')
    expect(() => asStackConfig({ port: 0, units: [] })).toThrow('port')
    expect(() => asStackConfig({ port: 1, units: {} })).toThrow('units')
    expect(() =>
      asStackConfig({ port: 1, units: [], token: 't', couchUrl: 'c' })
    ).toThrow('worldsDir')
    expect(() =>
      asStackConfig({
        port: 1,
        token: 't',
        couchUrl: 'c',
        worldsDir: 'w',
        units: [{ name: 'x', unit: 'y' }]
      })
    ).toThrow('units[0].logFile')
    expect(() =>
      asStackConfig({
        port: 1,
        token: 't',
        couchUrl: 'c',
        worldsDir: 'w',
        units: [{ name: 'x', unit: 'y', logFile: 'z', port: 'eighty' }]
      })
    ).toThrow('units[0].port must be a positive integer')
    expect(() =>
      asStackConfig({
        port: 1,
        token: 't',
        couchUrl: 'c',
        worldsDir: 'w',
        units: [],
        accessLog: 5
      })
    ).toThrow('accessLog')
    const base = {
      port: 1,
      token: 't',
      couchUrl: 'c',
      worldsDir: 'w',
      units: []
    }
    const rates = {
      configFile: '/r.json',
      unit: 'edge-e2e-rates',
      port: 8050,
      defaultFixedRates: { default: 10000, overrides: [] }
    }
    expect(asStackConfig({ ...base, rates }).rates).toEqual(rates)
    expect(() =>
      asStackConfig({ ...base, rates: { ...rates, port: 0 } })
    ).toThrow('rates.port')
    expect(() =>
      asStackConfig({
        ...base,
        rates: { ...rates, defaultFixedRates: { default: 0 } }
      })
    ).toThrow('config: rates.defaultFixedRates.default')
    expect(() =>
      asStackConfig({ ...base, rates: { ...rates, unit: '' } })
    ).toThrow('rates.unit')
    const withCoinrank = {
      ...rates,
      redisUrl: 'redis://127.0.0.1:6379/0',
      defaultCoinrank: { markets: [] }
    }
    expect(asStackConfig({ ...base, rates: withCoinrank }).rates).toEqual({
      ...rates,
      coinrank: {
        redisUrl: 'redis://127.0.0.1:6379/0',
        defaultCoinrank: { markets: [] }
      }
    })
    expect(() =>
      asStackConfig({
        ...base,
        rates: { ...withCoinrank, defaultCoinrank: { markets: 1 } }
      })
    ).toThrow('config: rates.defaultCoinrank.markets must be an array')
    expect(() =>
      asStackConfig({ ...base, rates: { ...withCoinrank, redisUrl: '' } })
    ).toThrow('config: rates.redisUrl')
    const push = { url: 'http://127.0.0.1:8060', adminKey: 'k' }
    expect(asStackConfig({ ...base, push }).push).toEqual(push)
    expect(() => asStackConfig({ ...base, push: { url: 'u' } })).toThrow(
      'push.adminKey'
    )
    const captcha = captchaFixture()
    expect(asStackConfig({ ...base, captcha }).captcha).toEqual(captcha)
    expect(asStackConfig(base).captcha).toBeUndefined()
    expect(() =>
      asStackConfig({ ...base, captcha: { ...captcha, off: {} } })
    ).toThrow('config: captcha.off.challengeCreationsPerSecond is missing')
  })

  it('starts from a config file, and asks for one', async () => {
    expect(() => main([])).toThrow('Usage: node e2e/stack/server.js')
    const dir = mkdtempSync(join(tmpdir(), 'server-test-'))
    try {
      const path = join(dir, 'config.json')
      writeFileSync(path, JSON.stringify({ ...config, port: 48090 }))
      expect(loadStackConfig(path).port).toBe(48090)
      server = main(['--config', path])
      await new Promise(resolve => server?.once('listening', resolve))
      expect((server.address() as AddressInfo).port).toBe(48090)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
