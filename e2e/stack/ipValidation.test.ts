/**
 * @jest-environment node
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from '@jest/globals'

import { captchaFixture } from '../test/captchaFixture'
import { type FakeCouch, makeFakeCouch } from '../test/fakeCouch'
import { settingsFixture, storedSettings } from '../test/settingsFixture'
import { asCaptchaModes } from './captcha'
import { asStackConfig } from './config'
import { setIpValidation } from './ipValidation'
import {
  type ControlDeps,
  restoreWorld,
  setCaptcha,
  UnitsNotReady
} from './routes'

const LOGIN_ID = Buffer.alloc(32, 7).toString('base64')
const OTHER_ID = Buffer.alloc(32, 8).toString('base64')
const FRESH_ROW = `${LOGIN_ID} # e2e fresh`
const OTHER_ROW = `${OTHER_ID} # e2e hello/user`
const modes = asCaptchaModes(captchaFixture())
const STORED = { ...settingsFixture(), ...modes.altcha }
const LOGS = ['login-accesses-2025', 'login-accesses-2026-q4']

let dir: string
let couch: FakeCouch
let deps: ControlDeps
/** Each write, restart, delete and view update, in order. */
let events: string[]

const stored = (): Record<string, unknown> => storedSettings(couch)
/** The login ids of the rows left in one access log, with their types. */
const logged = async (db: string): Promise<unknown[]> =>
  (await couch.find(db, {})).map(doc => [doc.loginId, doc.type])

const enforce = { loginId: LOGIN_ID, mode: 'enforce' }
const bypass = { loginId: LOGIN_ID, mode: 'bypass' }

function seedSettings(rows?: string[]): void {
  couch.seed('login-settings', {
    ...STORED,
    ...(rows == null ? {} : { ipValidationBypass: rows }),
    _rev: '1-first'
  })
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ip-validation-test-'))
  events = []
  couch = makeFakeCouch()
  const { put, removePartition, updateView } = couch
  couch.put = async (db, doc) => {
    events.push(`put ${db}`)
    await put(db, doc)
  }
  couch.removePartition = async (db, partition) => {
    events.push(`remove ${db}`)
    return await removePartition(db, partition)
  }
  couch.updateView = async (db, design, ...rest) => {
    events.push(`view ${db} ${design}`)
    await updateView(db, design, ...rest)
  }
  for (const db of LOGS) {
    for (const [loginId, type] of [
      [LOGIN_ID, 'create'],
      [LOGIN_ID, 'secret'],
      [OTHER_ID, 'password']
    ]) {
      couch.seed(db, { _id: `${loginId}:${type}`, _rev: '1-a', loginId, type })
    }
  }
  // Neither is the access log; the first lists its databases:
  couch.seed('login-accesses-list', { _id: `${LOGIN_ID}:x`, _rev: '1-a' })
  couch.seed('login-logins', { _id: `${LOGIN_ID}:x`, _rev: '1-a' })
  deps = {
    config: {
      ...asStackConfig({
        port: 8090,
        token: 'test-token',
        couchUrl: 'http://127.0.0.1:5984',
        worldsDir: dir,
        units: [
          { name: 'login', unit: 'edge-login', port: 8010, logFile: '/x.log' },
          { name: 'sync', unit: 'edge-sync', port: 8008, logFile: '/y.log' }
        ]
      }),
      captcha: modes
    },
    couch,
    unitState: async () => 'active',
    restartUnit: async unit => {
      events.push(`restart ${unit}`)
    },
    probe: async () => true,
    sleep: async () => {}
  }
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('setIpValidation', () => {
  it('bypass puts the login on the list, changes nothing else, and restarts login', async () => {
    seedSettings([OTHER_ROW])
    // The reply has no other field: the document holds service keys.
    expect(await setIpValidation(deps, bypass)).toEqual({
      status: 200,
      body: { mode: 'bypass', removed: 0, restarted: ['login'] }
    })
    expect(stored()).toEqual({
      ...STORED,
      ipValidationBypass: [OTHER_ROW, FRESH_ROW]
    })
    expect(events).toEqual(['put login-settings', 'restart edge-login'])
    expect(await logged(LOGS[0])).toHaveLength(3)

    // A second one leaves one row, and restarts nothing:
    events.length = 0
    expect((await setIpValidation(deps, bypass)).body).toEqual({
      mode: 'bypass',
      removed: 0,
      restarted: []
    })
    expect(stored().ipValidationBypass).toEqual([OTHER_ROW, FRESH_ROW])
    expect(events).toEqual([])
  })

  it('bypass makes the list, and the document, of a stack with none', async () => {
    await setIpValidation(deps, bypass)
    expect(stored()).toEqual({
      _id: 'settings',
      ipValidationBypass: [FRESH_ROW]
    })
  })

  it('enforce takes the login off the list, restarts, then clears its access log', async () => {
    seedSettings([FRESH_ROW, OTHER_ROW, LOGIN_ID])
    expect(await setIpValidation(deps, enforce)).toEqual({
      status: 200,
      body: { mode: 'enforce', removed: 4, restarted: ['login'] }
    })
    expect(stored()).toEqual({ ...STORED, ipValidationBypass: [OTHER_ROW] })
    expect(events).toEqual([
      'put login-settings',
      'restart edge-login',
      ...LOGS.flatMap(db => [
        `remove ${db}`,
        `view ${db} login-ip`,
        `view ${db} global-ip`
      ])
    ])
    for (const db of LOGS) {
      expect(await logged(db)).toEqual([[OTHER_ID, 'password']])
    }
    expect(couch.updated).toEqual(
      LOGS.flatMap(db => [
        `${db}/login-ip/ip/${LOGIN_ID}`,
        `${db}/global-ip/ip`
      ])
    )
    for (const db of ['login-accesses-list', 'login-logins']) {
      expect(couch.winner(db, `${LOGIN_ID}:x`)).toBeDefined()
    }
  })

  it('enforce restarts nothing for a login that is not on the list', async () => {
    for (const rows of [undefined, [OTHER_ROW]]) {
      couch.dbs.delete('login-settings')
      seedSettings(rows)
      const before = stored()
      const { body } = await setIpValidation(deps, enforce)
      expect(body).toMatchObject({ mode: 'enforce', restarted: [] })
      expect(stored()).toEqual(before)
    }
    expect(events.filter(event => !/^(remove|view) /.test(event))).toEqual([])
    expect(await logged(LOGS[1])).toEqual([[OTHER_ID, 'password']])
  })

  it('rejects when the login server never answers, with the log as it was', async () => {
    seedSettings([FRESH_ROW])
    deps.probe = async () => false
    deps.readyTimeoutMs = 0
    await expect(setIpValidation(deps, enforce)).rejects.toThrow(UnitsNotReady)
    expect(await logged(LOGS[0])).toHaveLength(3)
  })

  it.each([bypass, enforce])(
    'sent again after its restart failed, $mode restarts the server until it answers',
    async body => {
      seedSettings(body.mode === 'enforce' ? [FRESH_ROW] : [])
      deps.unitState = async () => 'failed'
      deps.readyTimeoutMs = 0
      for (let tries = 1; tries <= 2; ++tries) {
        await expect(setIpValidation(deps, body)).rejects.toThrow(UnitsNotReady)
        expect(events).toEqual([
          'put login-settings',
          ...Array.from({ length: tries }, () => 'restart edge-login')
        ])
      }
      deps.restartUnit = async () => {
        deps.unitState = async () => 'active'
      }
      expect((await setIpValidation(deps, body)).body).toMatchObject({
        restarted: ['login']
      })
      expect((await setIpValidation(deps, body)).body).toMatchObject({
        restarted: []
      })
    }
  )

  it('restarts nothing on a stack with no login server', async () => {
    deps.config.units = deps.config.units.filter(({ name }) => name !== 'login')
    expect((await setIpValidation(deps, enforce)).body).toMatchObject({
      restarted: []
    })
  })

  it.each([[null], [undefined], ['text']])(
    'refuses the body %j',
    async body => {
      expect((await setIpValidation(deps, body)).status).toBe(400)
      expect(events).toEqual([])
    }
  )

  it.each<[string, object]>([
    ['no login id', { mode: 'bypass' }],
    [
      'a login id of 31 bytes',
      { loginId: Buffer.alloc(31).toString('base64') }
    ],
    ['base64 with no padding', { loginId: LOGIN_ID.replace('=', '') }],
    ['a comment after it', { loginId: FRESH_ROW }],
    ['base58', { loginId: '4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi' }]
  ])('refuses a login id that is %s', async (_name, body) => {
    seedSettings([FRESH_ROW])
    expect(await setIpValidation(deps, { mode: 'enforce', ...body })).toEqual({
      status: 400,
      body: { error: 'loginId must be base64 of 32 bytes' }
    })
    expect(events).toEqual([])
  })

  it.each([['off'], [undefined], [5]])('refuses the mode %j', async mode => {
    seedSettings([FRESH_ROW])
    expect(await setIpValidation(deps, { loginId: LOGIN_ID, mode })).toEqual({
      status: 400,
      body: { error: 'mode must be bypass or enforce' }
    })
    expect(events).toEqual([])
  })

  it('keeps a bypass through a CAPTCHA mode and a world restore', async () => {
    seedSettings([OTHER_ROW])
    await setIpValidation(deps, bypass)
    await setCaptcha(deps, { mode: 'off' })
    mkdirSync(join(dir, 'tiny'))
    writeFileSync(
      join(dir, 'tiny', 'accounts.json'),
      JSON.stringify({ world: 'tiny', accounts: [] })
    )
    expect((await restoreWorld(deps, { world: 'tiny' })).status).toBe(200)
    expect(stored()).toEqual({
      ...STORED,
      ...modes.off,
      ipValidationBypass: [OTHER_ROW, FRESH_ROW]
    })
  })
})
