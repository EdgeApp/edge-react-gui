/**
 * @jest-environment node
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from '@jest/globals'

import {
  asStackHandle,
  ControlError,
  makeControlClient,
  readStackHandle
} from './control'

const stack = {
  name: 'p01',
  hosts: {
    login: 'https://login.p01.example.com',
    sync: 'https://sync.p01.example.com',
    info: 'https://info.p01.example.com',
    control: 'https://control.p01.example.com'
  },
  control: { url: 'https://control.p01.example.com/', token: 'tok' },
  commits: { login: 'abc' }
}

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'control-test-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('stack handles', () => {
  it('reads the stack object, or a ledger holding it', () => {
    const path = join(dir, 'handle.json')
    writeFileSync(path, JSON.stringify({ id: 'e2e-x', stack }))
    expect(readStackHandle(path)).toEqual(stack)
    expect(asStackHandle({ ...stack, commits: undefined }).commits).toEqual({})
  })

  it('reads the rates, push, referral and logs hosts when a stack has them', () => {
    const hosts = {
      ...stack.hosts,
      rates: 'https://rates.p01.example.com',
      push: 'https://push.p01.example.com',
      referral: 'https://referral.p01.example.com',
      logs: 'https://logs.p01.example.com'
    }
    expect(asStackHandle({ ...stack, hosts }).hosts).toEqual(hosts)
    // An older stack's handle has none of them:
    expect(asStackHandle(stack).hosts).toEqual(stack.hosts)
    expect(() =>
      asStackHandle({ ...stack, hosts: { ...hosts, push: 'push.p01' } })
    ).toThrow('stack.hosts.push must be an https URL')
    expect(() =>
      asStackHandle({ ...stack, hosts: { ...hosts, logs: 'logs.p01' } })
    ).toThrow('stack.hosts.logs must be an https URL')
  })

  it('names what is missing', () => {
    expect(() => asStackHandle(null)).toThrow('stack handle must be an object')
    expect(() =>
      asStackHandle({ ...stack, hosts: { ...stack.hosts, sync: '' } })
    ).toThrow('stack.hosts.sync')
    expect(() =>
      asStackHandle({
        ...stack,
        hosts: { ...stack.hosts, login: 'login.p01.example.com' }
      })
    ).toThrow('stack.hosts.login must be an https URL')
    expect(() => asStackHandle({ ...stack, control: [] })).toThrow(
      'stack.control must be an object'
    )
  })
})

describe('makeControlClient', () => {
  it('calls each route with the bearer token', async () => {
    const calls: Array<{
      method: string
      url: string
      auth: string
      body?: string
    }> = []
    const answers: unknown[] = [
      { active: true, units: {} },
      { restored: { sync_store: 1 } },
      { docs: [{ _id: 'a' }] },
      { apiKey: 'k' },
      { deleted: true },
      { unit: 'caddy', from: 5, to: 9, text: 'line' },
      { fixedRates: {}, restarted: ['rates'] },
      { fixedRates: {}, restarted: ['rates'] },
      { markets: 1, cleared: 0 },
      { markets: 0, cleared: 1 },
      { written: 1 },
      { removed: 1 },
      { status: 200, reply: {} }
    ]
    const fakeFetch = (async (url: any, init: any) => {
      calls.push({
        method: init.method,
        url: String(url),
        auth: init.headers.authorization,
        body: init.body
      })
      return new Response(JSON.stringify(answers.shift()), { status: 200 })
    }) as typeof fetch
    const control = makeControlClient(stack.control, fakeFetch)

    expect(await control.health()).toEqual({ active: true, units: {} })
    expect(await control.restoreWorld('hello')).toEqual({
      restored: { sync_store: 1 }
    })
    expect(await control.find('sync_store', { a: 1 })).toEqual([{ _id: 'a' }])
    await control.createApiKey({ apiKey: 'k', apiSecret: '00' })
    await control.deleteApiKey('k/1')
    expect(await control.serverLog('caddy', 5)).toMatchObject({ to: 9 })
    await control.setFixedRates({ default: 5, overrides: [] })
    await control.setFixedRates(null)
    await control.setCoinrank({
      markets: [
        {
          assetId: 'bitcoin',
          currencyCode: 'BTC',
          currencyName: 'Bitcoin',
          rank: 1,
          price: 10000
        }
      ]
    })
    await control.setCoinrank(null)
    await control.putDocs('rates_data', [
      { _id: '2026-12-10T10:00:00.000Z', crypto: {}, fiat: {} }
    ])
    await control.removeDocs('rates_data', ['2026-12-10T10:00:00.000Z'])
    expect(
      await control.notifyPush({ loginId: 'AAAB', title: 't', body: 'b' })
    ).toMatchObject({ status: 200 })

    expect(calls.map(call => `${call.method} ${call.url}`)).toEqual([
      'GET https://control.p01.example.com/health',
      'POST https://control.p01.example.com/world/restore',
      'POST https://control.p01.example.com/couch/find',
      'POST https://control.p01.example.com/login/api-keys',
      'DELETE https://control.p01.example.com/login/api-keys/k%2F1',
      'GET https://control.p01.example.com/server-log?unit=caddy&since=5',
      'POST https://control.p01.example.com/rates/fixed',
      'POST https://control.p01.example.com/rates/fixed',
      'POST https://control.p01.example.com/rates/coinrank',
      'POST https://control.p01.example.com/rates/coinrank',
      'POST https://control.p01.example.com/couch/docs',
      'POST https://control.p01.example.com/couch/remove',
      'POST https://control.p01.example.com/push/notify'
    ])
    expect(calls[6].body).toBe('{"fixedRates":{"default":5,"overrides":[]}}')
    expect(calls[7].body).toBe('{"fixedRates":null}')
    expect(JSON.parse(calls[8].body ?? '')).toEqual({
      coinrank: {
        markets: [
          {
            assetId: 'bitcoin',
            currencyCode: 'BTC',
            currencyName: 'Bitcoin',
            rank: 1,
            price: 10000
          }
        ]
      }
    })
    expect(calls[9].body).toBe('{"coinrank":null}')
    expect(JSON.parse(calls[10].body ?? '')).toEqual({
      db: 'rates_data',
      docs: [{ _id: '2026-12-10T10:00:00.000Z', crypto: {}, fiat: {} }]
    })
    expect(JSON.parse(calls[11].body ?? '')).toEqual({
      db: 'rates_data',
      ids: ['2026-12-10T10:00:00.000Z']
    })
    expect(calls[12].body).toBe('{"loginId":"AAAB","title":"t","body":"b"}')
    expect(calls.every(call => call.auth === 'Bearer tok')).toBe(true)
    expect(calls[1].body).toBe('{"world":"hello"}')
  })

  it('sets a CAPTCHA mode, and throws on a refused one', async () => {
    const calls: Array<{ url: string; method: string; body: string }> = []
    let status = 200
    const fakeFetch = (async (url: any, init: any) => {
      calls.push({ url: String(url), method: init.method, body: init.body })
      return new Response('{"error":"mode"}', { status })
    }) as typeof fetch
    const control = makeControlClient(stack.control, fakeFetch)
    await control.captcha('hcaptcha')
    expect(calls).toEqual([
      {
        url: 'https://control.p01.example.com/login/captcha',
        method: 'POST',
        body: '{"mode":"hcaptcha"}'
      }
    ])
    status = 400
    await expect(control.captcha('off')).rejects.toThrow(
      new ControlError('Control POST /login/captcha: 400 {"error":"mode"}')
    )
  })

  it('throws with the status and path, never the query', async () => {
    const fakeFetch = (async () =>
      new Response('{"error":"no"}', { status: 400 })) as typeof fetch
    const control = makeControlClient(stack.control, fakeFetch)
    await expect(control.serverLog('login')).rejects.toThrow(
      'Control GET /server-log: 400 {"error":"no"}'
    )
  })

  it('throws ControlError when the server cannot be reached', async () => {
    const fakeFetch = (async () => {
      throw new TypeError('fetch failed')
    }) as typeof fetch
    const control = makeControlClient(stack.control, fakeFetch)
    const error = await control.health().catch((error: unknown) => error)
    expect(error).toBeInstanceOf(ControlError)
    expect((error as Error).message).toBe(
      'Control GET /health: TypeError: fetch failed'
    )
  })

  it('throws ControlError for a reply that is not JSON', async () => {
    const fakeFetch = (async () =>
      new Response('<html>bad gateway</html>', { status: 200 })) as typeof fetch
    const control = makeControlClient(stack.control, fakeFetch)
    await expect(control.health()).rejects.toThrow(
      new ControlError('Control GET /health: the reply is not JSON')
    )
  })
})
