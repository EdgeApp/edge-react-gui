/**
 * @jest-environment node
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from '@jest/globals'

import { makeFakeCouch } from '../test/fakeCouch'
import {
  asWorldFiles,
  findOwnedDocs,
  isWorldName,
  parseJsonl,
  readWorld,
  stringifyJsonl,
  type WorldAccount
} from './world'

const account: WorldAccount = {
  role: 'user',
  username: 'fixture-user',
  password: 'fixture-pass',
  pin: '1111',
  ipValidation: 'bypass',
  loginId: 'cm9vdA==',
  loginIds: ['cm9vdA=='],
  repos: ['aa', 'bb'],
  wallets: []
}

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'world-test-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('world names and files', () => {
  it('accepts only plain names', () => {
    expect(isWorldName('hello')).toBe(true)
    expect(isWorldName('two-words')).toBe(true)
    expect(isWorldName('../up')).toBe(false)
    expect(isWorldName('Upper')).toBe(false)
  })

  it('round-trips JSON lines and skips blank ones', () => {
    const docs = [{ _id: 'a', _rev: '1-a' }, { _id: 'b' }]
    expect(parseJsonl(stringifyJsonl(docs) + '\n\n')).toEqual(docs)
  })

  it('reads a world directory', () => {
    const world = join(dir, 'tiny')
    mkdirSync(join(world, 'couch'), { recursive: true })
    writeFileSync(
      join(world, 'accounts.json'),
      JSON.stringify({ world: 'tiny', accounts: [account] })
    )
    writeFileSync(
      join(world, 'couch', 'sync_store.jsonl'),
      '{"_id":"aa:x","_rev":"1-x"}\n'
    )
    writeFileSync(join(world, 'couch', 'README.md'), 'not a database')
    expect(readWorld(dir, 'tiny')).toEqual({
      accounts: { world: 'tiny', accounts: [account] },
      couch: { sync_store: [{ _id: 'aa:x', _rev: '1-x' }] }
    })
  })

  it('takes an account with no PIN, and not one with an empty PIN', () => {
    const { pin, ...noPin } = account
    const files = (row: object): unknown => ({
      accounts: { world: 'x', accounts: [row] },
      couch: {}
    })
    expect(asWorldFiles(files(noPin), 'x').accounts.accounts).toEqual([noPin])
    expect(() => asWorldFiles(files({ ...noPin, pin: '' }), 'x')).toThrow(
      'World x accounts[0].pin must be a non-empty string'
    )
  })

  it('reads a world with no couch directory, and refuses bad ones', () => {
    mkdirSync(join(dir, 'bare'))
    writeFileSync(
      join(dir, 'bare', 'accounts.json'),
      JSON.stringify({ world: 'bare', accounts: [] })
    )
    expect(readWorld(dir, 'bare').couch).toEqual({})
    expect(() => readWorld(dir, 'Bad Name')).toThrow('Bad world name')
    expect(() => readWorld(dir, 'absent')).toThrow('No world absent')
    expect(() => asWorldFiles({}, 'x')).toThrow('World x has no accounts')
    expect(() =>
      asWorldFiles(
        { accounts: { accounts: [] }, couch: { sync_store: [{}] } },
        'x'
      )
    ).toThrow('sync_store must be a list of documents')
  })
})

describe('findOwnedDocs', () => {
  it('follows child logins and takes only the accounts own prefixes', async () => {
    const couch = makeFakeCouch()
    couch.seed('login-logins', { _id: 'cm9vdA==', _rev: '1-a' })
    couch.seed('login-logins', {
      _id: 'Y2hpbGQ=',
      _rev: '1-b',
      parentId: 'cm9vdA=='
    })
    couch.seed('login-logins', {
      _id: 'Z3JhbmQ=',
      _rev: '1-c',
      parentId: 'Y2hpbGQ='
    })
    couch.seed('login-logins', { _id: 'b3RoZXI=', _rev: '1-d' })
    couch.seed('login-key-boxes', { _id: 'Y2hpbGQ=:2026', _rev: '1-e' })
    couch.seed('login-key-boxes', { _id: 'b3RoZXI=:2026', _rev: '1-f' })
    couch.seed('sync_store', { _id: 'bb:file', _rev: '1-g' })
    couch.seed('sync_store', { _id: 'aa:file', _rev: '1-h' })
    couch.seed('sync_store', { _id: 'aab:file', _rev: '1-i' })
    couch.seed('login-accesses-2026', { _id: 'cm9vdA==:x', _rev: '1-j' })

    const owned = await findOwnedDocs(
      async (db, selector) => await couch.find(db, selector),
      [account]
    )
    const ids = (db: string): string[] => owned[db].map(doc => doc._id)
    expect(Object.keys(owned)).toEqual([
      'login-logins',
      'login-key-boxes',
      'sync_store'
    ])
    expect(ids('login-logins')).toEqual(['Y2hpbGQ=', 'Z3JhbmQ=', 'cm9vdA=='])
    expect(ids('login-key-boxes')).toEqual(['Y2hpbGQ=:2026'])
    expect(ids('sync_store')).toEqual(['aa:file', 'bb:file'])
  })

  it('asks nothing for an account the stack has never seen', async () => {
    const asked: string[] = []
    const owned = await findOwnedDocs(
      async db => {
        asked.push(db)
        return []
      },
      [{ ...account, loginId: 'eA==', loginIds: [], repos: [] }]
    )
    expect(asked).toEqual(['login-logins'])
    expect(owned).toEqual({
      'login-logins': [],
      'login-key-boxes': [],
      sync_store: []
    })
  })
})
