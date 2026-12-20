/**
 * @jest-environment node
 */
import { beforeEach, describe, expect, it } from '@jest/globals'

import { type FakeCouch, makeFakeCouch } from '../test/fakeCouch'
import { settingsFixture } from '../test/settingsFixture'
import { captureWorld } from './capture'
import { asStackConfig } from './config'
import { CouchError } from './couch'
import { type ControlDeps, restoreWorld } from './routes'
import type { WorldFiles } from './world'

let couch: FakeCouch
let deps: ControlDeps

beforeEach(() => {
  couch = makeFakeCouch()
  deps = {
    config: asStackConfig({
      port: 8090,
      token: 'test-token',
      couchUrl: 'http://127.0.0.1:5984',
      worldsDir: '/nowhere',
      units: [
        { name: 'login', unit: 'edge-login', port: 8010, logFile: '/x.log' }
      ]
    }),
    couch,
    unitState: async () => 'active',
    restartUnit: async () => {
      throw new Error('a capture restarts nothing')
    },
    probe: async () => true
  }
})

const mine = { loginId: 'root', loginIds: ['root'], repos: ['repo'] }

describe('POST /world/capture', () => {
  it("answers the accounts' documents, child logins' included, and no others", async () => {
    couch.seed('login-logins', { _id: 'root', _rev: '1-a' })
    couch.seed('login-logins', { _id: 'kid', _rev: '2-b', parentId: 'root' })
    couch.seed('login-logins', { _id: 'other', _rev: '1-c' })
    couch.seed('login-key-boxes', { _id: 'kid:2026', _rev: '1-d' })
    couch.seed('login-key-boxes', { _id: 'other:2026', _rev: '1-e' })
    couch.seed('sync_store', { _id: 'repo:a', _rev: '1-f', box: 'data' })
    couch.seed('sync_store', { _id: 'repo2:a', _rev: '1-g' })
    const before = JSON.stringify([...couch.dbs].map(([db, t]) => [db, [...t]]))

    const { status, body } = await captureWorld(deps, { accounts: [mine] })
    expect(status).toBe(200)
    expect(body).toEqual({
      couch: {
        'login-logins': [
          { _id: 'kid', _rev: '2-b', parentId: 'root' },
          { _id: 'root', _rev: '1-a' }
        ],
        'login-key-boxes': [{ _id: 'kid:2026', _rev: '1-d' }],
        sync_store: [{ _id: 'repo:a', _rev: '1-f', box: 'data' }]
      }
    })
    // Nothing was written:
    expect(JSON.stringify([...couch.dbs].map(([db, t]) => [db, [...t]]))).toBe(
      before
    )
    expect(couch.purged).toEqual([])
  })

  it('reads nothing for a body that is not right', async () => {
    couch.find = async () => {
      throw new Error('a bad body was read for')
    }
    for (const body of [
      undefined,
      [],
      {},
      { accounts: [] },
      { accounts: mine },
      { accounts: [null] },
      { accounts: [{ ...mine, loginId: '' }] },
      { accounts: [{ ...mine, loginIds: 'root' }] },
      { accounts: [mine, { ...mine, repos: [7] }] }
    ]) {
      expect((await captureWorld(deps, body)).status).toBe(400)
    }
  })

  it('names the database and status of a failure, and nothing CouchDB said', async () => {
    couch.find = async db => {
      throw new CouchError(500, `${db}: quoted {"secret":"document"}`)
    }
    await expect(captureWorld(deps, { accounts: [mine] })).rejects.toThrow(
      /^Reading login-logins failed: 500$/
    )
    const quoted = '{"secret":"document"}'
    const failures: Array<[Error, RegExp]> = [
      [
        Object.assign(new TypeError(`fetch failed, sending ${quoted}`), {
          cause: new Error('ECONNREFUSED')
        }),
        /^Reading login-logins failed: no answer$/
      ],
      [
        new SyntaxError(`Unexpected end of ${quoted}`),
        /^Reading login-logins failed: an answer that could not be read$/
      ],
      [
        new TypeError('reply.docs is not iterable'),
        /^Reading login-logins failed: an answer that could not be read$/
      ]
    ]
    for (const [error, pattern] of failures) {
      couch.find = async () => {
        throw error
      }
      await expect(captureWorld(deps, { accounts: [mine] })).rejects.toThrow(
        pattern
      )
    }
  })

  it('captures 3,000 documents whose restore costs the same each time', async () => {
    couch.seed('login-settings', { ...settingsFixture(), _rev: '1-first' })
    couch.seed('login-logins', { _id: 'root', _rev: '1-a' })
    couch.seed('login-key-boxes', { _id: 'root:2026', _rev: '1-a' })
    for (let i = 0; i < 2998; ++i) {
      couch.seed('sync_store', { _id: `repo:${i}`, _rev: '1-a' })
    }
    const captured = await captureWorld(deps, { accounts: [mine] })
    const files: WorldFiles = {
      accounts: {
        world: 'secret-big',
        accounts: [
          {
            ...mine,
            role: 'user',
            username: 'withheld',
            password: 'withheld',
            ipValidation: 'bypass',
            wallets: []
          }
        ]
      },
      couch: (captured.body as { couch: WorldFiles['couch'] }).couch
    }

    const counts = { reads: 0, purges: 0, writes: 0 }
    const { insertExact, leafRevs, purge } = couch
    couch.leafRevs = async (...args) => {
      counts.reads += 1
      return await leafRevs(...args)
    }
    couch.purge = async (...args) => {
      counts.purges += 1
      await purge(...args)
    }
    couch.insertExact = async (...args) => {
      counts.writes += 1
      await insertExact(...args)
    }
    const costs: Array<typeof counts> = []
    for (let i = 0; i < 2; ++i) {
      Object.assign(counts, { reads: 0, purges: 0, writes: 0 })
      const body = { world: 'secret-big', files }
      expect((await restoreWorld(deps, body)).status).toBe(200)
      costs.push({ ...counts })
    }
    const [first, second] = costs
    expect(first.reads).toBe(3000)
    // One for each 100 documents of a database, and one more:
    expect(first.purges).toBeLessThanOrEqual(30 + 3)
    expect(first.writes).toBe(3)
    expect(second.reads).toBeLessThanOrEqual(first.reads)
    expect(second.purges).toBeLessThanOrEqual(first.purges)
    expect(second.writes).toBeLessThanOrEqual(first.writes)
  })
})
