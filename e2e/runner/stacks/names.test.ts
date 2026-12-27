import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  hostOf,
  identifierOf,
  IMAGE_LABEL,
  isPoolName,
  LABEL,
  nameLabelOf,
  ownerOf,
  pairNameOf,
  parseStackId,
  POOL,
  poolNameOfPair,
  SERVICES,
  STACK_LABEL,
  stackId,
  stackSuffix,
  stampOf
} from './names'

const DATE = new Date('2026-03-04T05:06:07.890Z')

describe('names', () => {
  it('has the pool p01 to p32', () => {
    assert.equal(POOL.length, 32)
    assert.equal(POOL[0], 'p01')
    assert.equal(POOL[31], 'p32')
    assert.ok(POOL.every(name => /^p\d{2}$/.test(name)))
  })

  it('recognises pool names', () => {
    assert.ok(isPoolName('p01'))
    assert.ok(isPoolName('p32'))
    assert.equal(isPoolName('p00'), false)
    assert.equal(isPoolName('p33'), false)
    assert.equal(isPoolName('p1'), false)
    assert.equal(isPoolName('x01'), false)
  })

  it('makes identifiers', () => {
    assert.equal(identifierOf('jon/fixLogin'), 'jon_fixLogin')
    assert.equal(identifierOf('jon/feature/sub'), 'jon_feature_sub')
    assert.equal(identifierOf('develop'), 'develop')
  })

  it('answers owners', () => {
    assert.equal(ownerOf('jon/fixLogin'), 'jon')
    assert.equal(ownerOf('jon/feature/sub'), 'jon')
    assert.equal(ownerOf('develop'), undefined)
    assert.equal(ownerOf('/leading'), undefined)
  })

  it('stamps a date in UTC', () => {
    assert.equal(stampOf(DATE), '20260304-050607')
  })

  it('makes stack ids', () => {
    assert.equal(
      stackId('jon_fixLogin', DATE, 'a1b2'),
      'e2e-jon_fixLogin-20260304-050607-a1b2'
    )
    assert.equal(
      stackId('jon_v1.2', DATE, 'a1b2'),
      'e2e-jon_v1-2-20260304-050607-a1b2'
    )
    assert.equal(stackId('', DATE, 'a1b2'), 'e2e-stack-20260304-050607-a1b2')
    assert.equal(
      stackId('x'.repeat(60), DATE, 'a1b2'),
      `e2e-${'x'.repeat(35)}-20260304-050607-a1b2`
    )
  })

  it('gives runs started in one second their own stack ids', () => {
    const suffixes = new Set(Array.from({ length: 64 }, () => stackSuffix()))
    for (const suffix of suffixes) assert.match(suffix, /^[0-9a-f]{4}$/)
    assert.ok(suffixes.size > 1)
    assert.notEqual(
      stackId('paul_x', DATE, stackSuffix()),
      stackId('paul_x', DATE, 'zzzz')
    )
  })

  it('parses stack ids, those from before the suffix too, and rejects other strings', () => {
    const id = stackId('jon_fix-login', DATE, 'a1b2')
    assert.deepEqual(parseStackId(id), {
      identifier: 'jon_fix-login',
      stamp: '20260304-050607',
      suffix: 'a1b2'
    })
    assert.deepEqual(parseStackId('e2e-jon_fix-login-20260304-050607'), {
      identifier: 'jon_fix-login',
      stamp: '20260304-050607'
    })
    assert.equal(parseStackId('e2e-jon-2026-0304'), undefined)
    assert.equal(parseStackId('stack-jon-20260304-050607'), undefined)
    assert.equal(parseStackId('e2e-jon.x-20260304-050607'), undefined)
    assert.equal(parseStackId('e2e-jon-20260304-050607-A1B2'), undefined)
    assert.equal(parseStackId(''), undefined)
  })

  it('maps pool names to address pairs and back, and never takes a pair outside the pool', () => {
    assert.equal(pairNameOf('p01'), '*.p01.edgetest.co')
    for (const name of POOL)
      assert.equal(poolNameOfPair(pairNameOf(name)), name)
    assert.equal(poolNameOfPair('*.p33.edgetest.co'), undefined)
    assert.equal(poolNameOfPair('*.p00.edgetest.co'), undefined)
    assert.equal(poolNameOfPair('p01.edgetest.co'), undefined)
    assert.equal(poolNameOfPair('*.p01.edgetest.co.evil'), undefined)
    assert.equal(poolNameOfPair('*.p01.example.com'), undefined)
    assert.equal(poolNameOfPair('*.x01.edgetest.co'), undefined)
  })

  it("makes labels within Mason's 60 characters and alphabet", () => {
    const longest = stackId('x'.repeat(80), DATE, 'ffff')
    assert.equal(longest.length, 60)
    for (const label of [
      STACK_LABEL,
      IMAGE_LABEL,
      nameLabelOf('p32'),
      longest,
      stackId('jon/fix.login', DATE, 'a1b2')
    ])
      assert.match(label, LABEL)
    assert.equal(nameLabelOf('p03'), 'name:p03')
  })

  it('makes hosts', () => {
    assert.equal(hostOf('login', 'p01'), 'login.p01.edgetest.co')
    assert.equal(hostOf('control', 'p32'), 'control.p32.edgetest.co')
    assert.equal(hostOf('change', 'p03'), 'change.p03.edgetest.co')
    assert.equal(hostOf('rates', 'p07'), 'rates.p07.edgetest.co')
    assert.equal(hostOf('push', 'p07'), 'push.p07.edgetest.co')
    assert.equal(hostOf('referral', 'p07'), 'referral.p07.edgetest.co')
    assert.equal(hostOf('logs', 'p07'), 'logs.p07.edgetest.co')
    assert.deepEqual(SERVICES, [
      'login',
      'sync',
      'info',
      'change',
      'rates',
      'push',
      'referral',
      'logs',
      'control'
    ])
  })
})
