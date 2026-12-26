import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'

import { HarnessError } from '../core/result'
import { newCredentials } from './freshAccount'
import {
  forgetAll,
  hide,
  isRemembered,
  remember,
  rememberedRunKeys,
  rememberRunKey
} from './redact'

describe('redact', () => {
  afterEach(() => {
    forgetAll()
  })

  it('remembers a string', () => {
    remember('secret-value-0001')
    assert.ok(isRemembered('secret-value-0001'))
    assert.equal(hide('x secret-value-0001 y'), 'x <hidden> y')
  })

  it('remembers every string in objects and arrays', () => {
    remember({
      a: 'object-secret-01',
      nested: { b: 'nested-secret-01' },
      list: ['array-secret-01', 42, null]
    })
    remember(['top-array-secret'])
    for (const value of [
      'object-secret-01',
      'nested-secret-01',
      'array-secret-01',
      'top-array-secret'
    ]) {
      assert.ok(isRemembered(value), value)
    }
    assert.equal(hide('object-secret-01 nested-secret-01'), '<hidden> <hidden>')
  })

  it("hides a fresh account's password, and leaves its PIN to its maker", () => {
    const { password, pin } = newCredentials('run-1')
    assert.equal(password.length, 24)
    assert.equal(hide(`typed ${password}.`), 'typed <hidden>.')
    assert.equal(isRemembered(pin), false)
  })

  it('ignores values shorter than eight characters and non-strings', () => {
    remember('short12')
    remember(12345678)
    remember(null)
    remember(undefined)
    assert.equal(isRemembered('short12'), false)
    assert.equal(hide('short12'), 'short12')
    remember('exactly8')
    assert.ok(isRemembered('exactly8'))
  })

  it('refuses a one-run key it could not search for, and quotes none', () => {
    for (const key of ['', 'short12'])
      assert.throws(
        () => {
          rememberRunKey(key)
        },
        (error: unknown) =>
          error instanceof HarnessError &&
          error.message.includes('fewer than 8 characters') &&
          !error.message.includes('short12')
      )
    assert.deepEqual(rememberedRunKeys(), [])
    rememberRunKey('exactly8')
    assert.deepEqual(rememberedRunKeys(), ['exactly8'])
  })

  it('hides the longest secret first', () => {
    remember('abcdefgh')
    remember('abcdefgh-and-more')
    assert.equal(
      hide('[abcdefgh-and-more] [abcdefgh]'),
      '[<hidden>] [<hidden>]'
    )
  })

  it('hides URL credentials', () => {
    assert.equal(
      hide('see https://user:pw@example.com/x'),
      'see https://<hidden>@example.com/x'
    )
    assert.equal(
      hide('http://admin:p%40ss@127.0.0.1:5984'),
      'http://<hidden>@127.0.0.1:5984'
    )
    assert.equal(
      hide('https://example.com/no/creds'),
      'https://example.com/no/creds'
    )
  })

  it('forgets everything', () => {
    remember('forget-me-please')
    forgetAll()
    assert.equal(isRemembered('forget-me-please'), false)
    assert.equal(hide('forget-me-please'), 'forget-me-please')
  })
})
