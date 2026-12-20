import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { Blocked } from '../errors'
import {
  checkoutFixedRatesPath,
  DEFAULT_FIXED_RATES,
  readFixedRates
} from './fixedRates'

describe('readFixedRates', () => {
  const checkout = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'edge-e2e-fixed-'))
    mkdirSync(join(dir, 'e2e', 'fixtures', 'stack'), { recursive: true })
    return dir
  }

  it('takes the file, else the checkout fixture, else the built-in default', () => {
    const gui = checkout()
    assert.deepEqual(readFixedRates(gui), {
      fixedRates: DEFAULT_FIXED_RATES,
      source: 'the built-in default'
    })
    assert.deepEqual(DEFAULT_FIXED_RATES, { default: 10000, overrides: [] })
    const own = checkoutFixedRatesPath(gui)
    assert.equal(own, join(gui, 'e2e', 'fixtures', 'stack', 'fixedRates.json'))
    writeFileSync(own, JSON.stringify({ default: 20000 }))
    assert.deepEqual(readFixedRates(gui), {
      fixedRates: { default: 20000, overrides: [] },
      source: own
    })
    const file = join(gui, 'mine.json')
    writeFileSync(file, JSON.stringify({ default: 30000 }))
    assert.deepEqual(readFixedRates(gui, file), {
      fixedRates: { default: 30000, overrides: [] },
      source: file
    })
  })

  it('blocks on a missing named file, bad JSON and a bad shape', () => {
    const gui = checkout()
    const blocked = (pattern: RegExp) => (error: Error) => {
      assert.ok(error instanceof Blocked, String(error))
      assert.match(error.message, pattern)
      return true
    }
    assert.throws(
      () => readFixedRates(gui, join(gui, 'none.json')),
      blocked(/none\.json is missing$/)
    )
    const bad = join(gui, 'bad.json')
    writeFileSync(bad, 'not json')
    assert.throws(
      () => readFixedRates(gui, bad),
      blocked(/bad\.json is not valid JSON$/)
    )
    writeFileSync(bad, JSON.stringify({ default: 1, override: [] }))
    assert.throws(
      () => readFixedRates(gui, bad),
      blocked(/bad\.json: fixedRates has an unknown key "override"$/)
    )
    writeFileSync(bad, JSON.stringify({ default: 1, overrides: [{ rate: 0 }] }))
    assert.throws(
      () => readFixedRates(gui, bad),
      blocked(
        /bad\.json: fixedRates\.overrides\[0\]\.rate must be a finite positive number$/
      )
    )
  })
})
