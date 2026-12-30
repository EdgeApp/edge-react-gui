import { describe, expect, it } from '@jest/globals'

import { BlockedError, CheckpointFailure, HarnessError } from './result'
import {
  accessLines,
  appAsked,
  appRequests,
  EXCHANGE_INFO,
  poll,
  pollPushDevice,
  requireAsked,
  stackRequests
} from './serverChecks'

const INFO = 'https://info.p07.edgetest.co'
const RATES = 'https://rates.p07.edgetest.co'

/** One of Caddy's JSON access-log lines. */
const line = (
  host: string,
  method: string,
  uri: string,
  agent?: string | string[]
): string =>
  JSON.stringify({
    level: 'info',
    request: {
      host,
      method,
      uri,
      headers: agent == null ? {} : { 'User-Agent': agent }
    }
  })

const APP = 'Edge/4.40.0 CFNetwork/1568 Darwin/24.0.0'

describe('accessLines', () => {
  it('reads each request, skipping lines that are not JSON or not a request', () => {
    const text = [
      line('info.p07.edgetest.co', 'GET', '/v1/a', [APP]),
      'not json',
      '',
      'null',
      JSON.stringify({ level: 'info', msg: 'serving' }),
      JSON.stringify({ request: { host: 'info.p07.edgetest.co', uri: '/' } }),
      JSON.stringify({ request: { host: 'x', method: 'GET', uri: 7 } }),
      line('rates.p07.edgetest.co', 'POST', '/v3/rates', 'okhttp/4.12.0'),
      line('rates.p07.edgetest.co', 'POST', '/v3/rates')
    ].join('\n')
    expect(accessLines(text)).toEqual([
      {
        host: 'info.p07.edgetest.co',
        method: 'GET',
        uri: '/v1/a',
        userAgent: APP
      },
      {
        host: 'rates.p07.edgetest.co',
        method: 'POST',
        uri: '/v3/rates',
        userAgent: 'okhttp/4.12.0'
      },
      {
        host: 'rates.p07.edgetest.co',
        method: 'POST',
        uri: '/v3/rates',
        userAgent: ''
      }
    ])
  })
})

describe('stackRequests', () => {
  const HOSTS = {
    login: 'https://login.p07.edgetest.co',
    info: INFO,
    sync: 'https://sync.p07.edgetest.co'
  }

  const ANDROID = 'okhttp/4.12.0'
  const hostsOf = (text: string, platform: 'android' | 'ios'): string[] =>
    stackRequests(text, HOSTS, platform).map(({ host }) => host.split('.')[0])

  it("answers the app's requests to login, info and sync alone", () => {
    const text = [
      line('login.p07.edgetest.co', 'POST', '/api/v2/login', APP),
      line('sync.p07.edgetest.co', 'GET', '/api/v2/store/x', APP),
      line('info.p07.edgetest.co', 'GET', '/v1/a', APP),
      line('info.p07.edgetest.co', 'GET', '/v1/a', 'node-fetch'),
      line('rates.p07.edgetest.co', 'POST', '/v3/rates', APP),
      // A dead socket, which Caddy logs minutes after the phone was cut:
      line('change.p07.edgetest.co', 'GET', '/', APP)
    ].join('\n')
    expect(hostsOf(text, 'ios')).toEqual(['login', 'sync', 'info'])
    expect(hostsOf('', 'ios')).toEqual([])
  })

  it("counts the phone's own kind of client, native or web view, and no scanner", () => {
    const text = [
      line('login.p07.edgetest.co', 'GET', '/', 'Mozilla/5.0 (Windows NT 10)'),
      line('login.p07.edgetest.co', 'GET', '/', 'Mozilla/5.0 (X11; Linux)'),
      line('login.p07.edgetest.co', 'GET', '/'),
      line('info.p07.edgetest.co', 'GET', '/v1/a', ANDROID),
      line(
        'sync.p07.edgetest.co',
        'GET',
        '/api/v2/store/x',
        'Mozilla/5.0 (Linux; Android 17; Pixel 6 Pro; wv)'
      ),
      line(
        'login.p07.edgetest.co',
        'POST',
        '/api/v2/login',
        'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)'
      )
    ].join('\n')
    expect(hostsOf(text, 'android')).toEqual(['info', 'sync'])
    expect(hostsOf(text, 'ios')).toEqual(['login'])
  })

  it("counts no phone's browser, as which crawlers ask too", () => {
    const webView =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'
    const text = [
      'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36 (compatible; Googlebot/2.1)',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1'
    ]
      .map(agent => line('login.p07.edgetest.co', 'GET', '/', agent))
      .join('\n')
    expect(hostsOf(text, 'android')).toEqual([])
    expect(hostsOf(text, 'ios')).toEqual([])
    expect(
      hostsOf(line('sync.p07.edgetest.co', 'GET', '/', webView), 'ios')
    ).toEqual(['sync'])
  })
})

describe('appRequests', () => {
  const lines = accessLines(
    [
      line('info.p07.edgetest.co', 'GET', '/v1/exchangeInfo/edge?x=1', APP),
      line('info.p07.edgetest.co', 'GET', '/v1/exchangeInfo/edge', 'node'),
      line('info.p07.edgetest.co', 'GET', '/v1/exchangeInfo/edge', ['undici']),
      line('rates.p07.edgetest.co', 'POST', '/v3/rates?a=b', APP),
      line('info.p07.edgetest.co', 'POST', '/v3/rates', APP),
      line('info.p07.edgetest.co', 'GET', '/v1/exchangeInfo/edge?next=/x', APP)
    ].join('\n')
  )

  it("answers the app's requests to a host, the query left out", () => {
    expect(appRequests(lines, RATES, 'POST', '/v3/rates')).toEqual([lines[3]])
    expect(appRequests(lines, INFO, 'GET', EXCHANGE_INFO)).toEqual([
      lines[0],
      lines[5]
    ])
    expect(appRequests(lines, RATES, 'POST', /^\/v[23]\//)).toEqual([lines[3]])
    // Each matches only once the query is left out:
    expect(appRequests(lines, RATES, 'POST', /^\/v3\/rates$/)).toEqual([
      lines[3]
    ])
    expect(EXCHANGE_INFO.test(lines[5].uri)).toBe(false)
  })

  it("leaves out the harness's Node and undici requests", () => {
    expect(appRequests(lines, INFO, 'GET', '/v1/exchangeInfo/edge')).toEqual([
      lines[0],
      lines[5]
    ])
  })

  it('answers none for a host the stack does not run, or another method', () => {
    expect(appRequests(lines, undefined, 'POST', '/v3/rates')).toEqual([])
    expect(appAsked(lines, RATES, 'GET', '/v3/rates')).toBe(false)
    expect(appAsked(lines, RATES, 'POST', '/v3/rates')).toBe(true)
  })
})

describe('EXCHANGE_INFO', () => {
  it("matches one app's exchange info, and nothing else", () => {
    expect(EXCHANGE_INFO.test('/v1/exchangeInfo/edge')).toBe(true)
    expect(EXCHANGE_INFO.test('/v1/exchangeInfo/')).toBe(false)
    expect(EXCHANGE_INFO.test('/v1/exchangeInfo/edge/x')).toBe(false)
    expect(EXCHANGE_INFO.test('/v2/exchangeInfo/edge')).toBe(false)
  })
})

describe('requireAsked', () => {
  const lines = accessLines(line('rates.p07.edgetest.co', 'POST', '/v3/rates'))

  const thrownBy = (run: () => void): unknown => {
    try {
      run()
    } catch (error: unknown) {
      return error
    }
  }

  it('passes when the app asked every host, and fails the app when it did not', () => {
    expect(() => {
      requireAsked(lines, [['rates', RATES, 'POST', '/v3/rates']])
    }).not.toThrow()
    const thrown = thrownBy(() => {
      requireAsked(lines, [
        ['rates', RATES, 'POST', '/v3/rates'],
        ['logs', 'https://logs.p07.edgetest.co', 'PUT', '/v1/log/'],
        ['push', 'https://push.p07.edgetest.co', 'POST', '/v2/device']
      ])
    })
    expect(thrown).toBeInstanceOf(CheckpointFailure)
    expect((thrown as Error).message).toBe(
      'The app never sent PUT /v1/log/ on the logs host or POST /v2/device on the push host'
    )
  })

  it('is blocked on a host the stack does not run, before reading the log', () => {
    const thrown = thrownBy(() => {
      requireAsked(lines, [
        ['rates', RATES, 'POST', '/v3/rates'],
        ['logs', 'https://logs.p07.edgetest.co', 'PUT', '/v1/log/'],
        ['referral', undefined, 'POST', '/api/v1/event'],
        ['push', undefined, 'POST', '/v2/device']
      ])
    })
    expect(thrown).toBeInstanceOf(BlockedError)
    expect((thrown as Error).message).toBe(
      'This stack runs no referral or push server; bring up a stack from this checkout'
    )
  })
})

describe('poll', () => {
  const noSleep = async (): Promise<void> => {}

  it('answers the first read that answers', async () => {
    let reads = 0
    const found = await poll(
      'thing',
      async () => (++reads === 3 ? 'found' : undefined),
      { sleep: noSleep }
    )
    expect(found).toBe('found')
    expect(reads).toBe(3)
  })

  it('polls again on a read that answers null', async () => {
    let reads = 0
    const found = await poll(
      'thing',
      async () => (++reads === 2 ? 'found' : null),
      { sleep: noSleep }
    )
    expect(found).toBe('found')
    expect(reads).toBe(2)
  })

  it("fails the app when no read answers, with the last read's reason", async () => {
    let reads = 0
    const sleeps: number[] = []
    const failure = poll(
      'log upload on the stack',
      async () => {
        ++reads
        return undefined
      },
      {
        tries: 3,
        intervalMs: 500,
        why: () => `no upload after read ${reads}`,
        sleep: async ms => {
          sleeps.push(ms)
        }
      }
    )
    await expect(failure).rejects.toBeInstanceOf(CheckpointFailure)
    await expect(failure).rejects.toThrow(
      'No log upload on the stack within 1 s: no upload after read 3'
    )
    expect(sleeps).toEqual([500, 500])
  })

  it('names no reason when there is none', async () => {
    await expect(
      poll('push', async () => undefined, { tries: 2, sleep: noSleep })
    ).rejects.toThrow(/^No push within 2 s$/)
  })

  it('is a harness error when a wait on the stack alone runs out', async () => {
    const failure = poll('capture of the push', async () => undefined, {
      tries: 2,
      waitsOn: 'stack',
      why: () => 'the push server captured nothing',
      sleep: noSleep
    })
    await expect(failure).rejects.toBeInstanceOf(HarnessError)
    await expect(failure).rejects.toThrow(
      'No capture of the push within 2 s: the push server captured nothing'
    )
  })

  it("lets a read's own error through, unchanged", async () => {
    const broken = new Error('POST /couch/find: 502')
    await expect(
      poll(
        'thing',
        async () => {
          throw broken
        },
        { sleep: noSleep }
      )
    ).rejects.toBe(broken)
  })
})

describe('pollPushDevice', () => {
  const quick = { tries: 2, sleep: async () => {} }

  it("answers this launch's device with a token, not an earlier run's or one with none", async () => {
    const docs = [
      { _id: 'stale', deviceToken: 'old-token' },
      { _id: 'empty', deviceToken: '' },
      { _id: 'none' },
      { _id: 'mine', deviceToken: 'fake-token' }
    ]
    expect(
      await pollPushDevice(async () => docs, new Set(['stale']), quick)
    ).toBe(docs[3])
  })

  it('fails the app, naming the device that registered with no token', async () => {
    const failure = pollPushDevice(
      async () => [
        { _id: 'stale', deviceToken: 'old-token' },
        { _id: 'empty', deviceToken: '' }
      ],
      new Set(['stale']),
      quick
    )
    await expect(failure).rejects.toBeInstanceOf(CheckpointFailure)
    await expect(failure).rejects.toThrow(
      /^No push device with a token for the login within 2 s: device empty registered with no token, as the app does when Firebase gives it none$/
    )
  })

  it('fails the app when it registered no device', async () => {
    const failure = pollPushDevice(
      async () => [{ _id: 'stale', deviceToken: 'old-token' }],
      new Set(['stale']),
      quick
    )
    await expect(failure).rejects.toBeInstanceOf(CheckpointFailure)
    await expect(failure).rejects.toThrow(
      /^No push device with a token for the login within 2 s: the app registered no device for the login$/
    )
  })
})
