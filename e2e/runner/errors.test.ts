import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  Blocked,
  errorLine,
  EXIT_CODES,
  HarnessFault,
  isRunStatus,
  MasonError,
  statusOf
} from './errors'

describe('errors', () => {
  it('maps Blocked and HarnessFault by instanceof', () => {
    assert.equal(statusOf(new Blocked('no key')), 'blocked')
    assert.equal(statusOf(new HarnessFault('broke')), 'harness-error')
    assert.equal(statusOf(new Error('plain')), 'failed')
    assert.equal(statusOf('a string'), 'failed')
    assert.equal(statusOf(undefined), 'failed')
  })

  it('maps errors by name, as from a duplicated module', () => {
    const blocked = new Error('from elsewhere')
    blocked.name = 'Blocked'
    const fault = new Error('from elsewhere')
    fault.name = 'HarnessFault'
    assert.equal(statusOf(blocked), 'blocked')
    assert.equal(statusOf(fault), 'harness-error')
  })

  it('maps a MasonError by its status, by instanceof and by name', () => {
    for (const status of [401, 403, 404, 409, 422]) {
      assert.equal(statusOf(new MasonError(status, 'no')), 'blocked')
      const named = Object.assign(new Error('elsewhere'), {
        name: 'MasonError',
        status
      })
      assert.equal(statusOf(named), 'blocked')
    }
    for (const status of [400, 500]) {
      assert.equal(statusOf(new MasonError(status, 'no')), 'harness-error')
      const named = Object.assign(new Error('elsewhere'), {
        name: 'MasonError',
        status
      })
      assert.equal(statusOf(named), 'harness-error')
    }
    const error = new MasonError(404, 'No test machine tm-aaaaaaaaaa')
    assert.equal(error.name, 'MasonError')
    assert.equal(error.status, 404)
    assert.equal(error.sentence, 'No test machine tm-aaaaaaaaaa')
    assert.equal(
      error.message,
      'Mason answered 404: No test machine tm-aaaaaaaaaa'
    )
    assert.equal(
      errorLine(error),
      'blocked: Mason answered 404: No test machine tm-aaaaaaaaaa'
    )
  })

  it('names the classes', () => {
    assert.equal(new Blocked('x').name, 'Blocked')
    assert.equal(new HarnessFault('x').name, 'HarnessFault')
    assert.ok(new Blocked('x') instanceof Error)
  })

  it('has the exit codes', () => {
    assert.deepEqual(EXIT_CODES, {
      passed: 0,
      failed: 1,
      blocked: 2,
      'harness-error': 3,
      unbaselined: 4,
      'needs-review': 4
    })
    assert.equal(isRunStatus('unbaselined'), true)
    assert.equal(isRunStatus('needs-review'), true)
    assert.equal(isRunStatus('maybe'), false)
    assert.equal(isRunStatus(4), false)
  })

  it('prefixes error lines by status', () => {
    assert.equal(errorLine(new Blocked('no key')), 'blocked: no key')
    assert.equal(errorLine(new HarnessFault('broke')), 'harness-error: broke')
    assert.equal(errorLine(new Error('plain')), 'plain')
    assert.equal(errorLine('text'), 'text')
  })
})
