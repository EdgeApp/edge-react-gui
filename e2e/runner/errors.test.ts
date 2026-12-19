import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { MasonError as LibraryError } from '@edge.app/mason'
import type { ErrorCode } from '@edge.app/mason-types/testing'

import {
  Blocked,
  errorLine,
  EXIT_CODES,
  HarnessFault,
  isRunStatus,
  MasonError,
  sentenceOf,
  statusOf,
  wireStatusOf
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

  it('reads the wire status from an own status, or from the prefix', () => {
    assert.equal(wireStatusOf(new MasonError(409, 'taken')), 409)
    // An own status wins over the reason's:
    assert.equal(
      wireStatusOf({ status: 404, reason: 'HTTP 500: {"error":"x"}' }),
      404
    )
    for (const status of [401, 403, 404, 409, 422, 500, 502, 503, 504])
      assert.equal(
        wireStatusOf(LibraryError.fromResponse(status, '{"error":"no"}')),
        status
      )
    // An engine's error has none, though the library derives an httpStatus:
    const held = LibraryError.of('DEVICE_IN_USE', 'held')
    assert.equal(held.httpStatus, 409)
    assert.equal(wireStatusOf(held), undefined)
    // Nor has a status anywhere but at the start of the reason:
    assert.equal(
      wireStatusOf(LibraryError.of('COMMAND_FAILED', 'got HTTP 404: none')),
      undefined
    )
    for (const error of [new Error('HTTP 409: x'), 'HTTP 409: x', undefined])
      assert.equal(wireStatusOf(error), undefined)
  })

  it('passes over a bodyless 4xx but a 401, whose code came in a header', () => {
    const bodyless = (status: number, code?: ErrorCode): LibraryError =>
      LibraryError.fromResponse(status, '', undefined, code)
    assert.equal(wireStatusOf(bodyless(409, 'LEASE_EXPIRED')), undefined)
    assert.equal(wireStatusOf(bodyless(409, 'BUSY')), undefined)
    assert.equal(wireStatusOf(bodyless(403, 'FORBIDDEN')), undefined)
    assert.equal(wireStatusOf(bodyless(401)), 401)
    assert.equal(wireStatusOf(bodyless(502)), 502)
  })

  it("maps the library's error by its wire status, else by its code", () => {
    for (const status of [401, 403, 404, 409, 422])
      assert.equal(
        statusOf(LibraryError.fromResponse(status, '{"error":"no"}')),
        'blocked'
      )
    for (const status of [400, 500, 502, 503])
      assert.equal(
        statusOf(LibraryError.fromResponse(status, '{"error":"no"}')),
        'harness-error'
      )
    assert.equal(statusOf(LibraryError.of('COMMAND_FAILED', 'gone')), 'failed')
    // An engine's refusal is never blocked, whatever status it stands for:
    for (const code of ['DEVICE_IN_USE', 'FORBIDDEN', 'DEVICE_ERROR'] as const)
      assert.equal(statusOf(LibraryError.of(code, 'no')), 'harness-error')
    assert.equal(
      statusOf(LibraryError.fromResponse(409, '', undefined, 'LEASE_EXPIRED')),
      'harness-error'
    )
  })

  it('names the classes', () => {
    assert.equal(new Blocked('x').name, 'Blocked')
    assert.equal(new HarnessFault('x').name, 'HarnessFault')
    assert.ok(new Blocked('x') instanceof Error)
  })

  it("reads Mason's own sentence, whichever way the error carries it", () => {
    // No prefix: an engine's reason, and a master's as either class has it.
    assert.equal(
      sentenceOf(LibraryError.of('DEVICE_IN_USE', 'p1 is leased')),
      'p1 is leased'
    )
    assert.equal(
      sentenceOf(new MasonError(409, 'is taken by x')),
      'is taken by x'
    )
    // After a prefix, the body's own error:
    const body = (text: string): LibraryError =>
      LibraryError.fromResponse(422, text)
    assert.equal(
      sentenceOf(body('{"error":"No free address pair"}')),
      'No free address pair'
    )
    assert.equal(sentenceOf(body('{"message":"x"}')), '{"message":"x"}')
    assert.equal(sentenceOf(body('null')), 'null')
    // A body cut at 200 characters is no JSON, so it is raw text:
    const cut = sentenceOf(body(JSON.stringify({ error: 'y'.repeat(300) })))
    assert.ok(cut.startsWith('{"error":"yyy'))
    assert.ok(cut.endsWith('…'))
    assert.equal(sentenceOf(body('a plain page')), 'a plain page')
    // An error that is not Mason's:
    assert.equal(sentenceOf(new Error('plain')), 'plain')
    assert.equal(sentenceOf('text'), 'text')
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
