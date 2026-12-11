import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { readNeeds, scenarioOf } from './harness'
import { checkoutOf, HANDOFF_VERSION, loadCheckout } from './load'
import { fixtureCheckout } from './test/fakeRun'

describe('load', () => {
  it("loads the spec and the v2 harness through the checkout's sucrase", () => {
    const { checkout, testFile } = fixtureCheckout()
    assert.equal(checkoutOf(testFile), checkout)
    const loaded = loadCheckout(testFile)
    assert.equal(HANDOFF_VERSION, 2)
    assert.equal(loaded.checkout, checkout)
    assert.equal(loaded.spec.id, 'accounts/login/wallets')
    assert.equal(loaded.harness.HARNESS_VERSION, 2)
    const needs = readNeeds(loaded.harness, loaded.spec)
    assert.deepEqual(
      needs.surfaces.map(surface => [
        surface.surface,
        surface.roles[0].class,
        surface.apps
      ]),
      [
        ['ios-app', 'ios-phone', ['edge-ios']],
        ['android-app', 'android-phone', ['edge-android']]
      ]
    )
    assert.deepEqual(needs.fixtures, ['hello'])
    assert.equal(scenarioOf(loaded.spec), 'hello')
    assert.equal(scenarioOf(loaded.spec, 'hello'), 'hello')
    assert.throws(
      () => scenarioOf(loaded.spec, 'tour'),
      /has no scenario tour; it has hello/
    )
    assert.throws(
      () => scenarioOf({ id: 's', scenarios: { a: 1, b: 2 } }),
      /has 2 scenarios \(a, b\); name one with --scenario/
    )
  })

  it('refuses a version 1 harness as a harness error (exit 3)', () => {
    const { testFile } = fixtureCheckout({ version: 1 })
    assert.throws(
      () => loadCheckout(testFile),
      (error: Error) => {
        assert.equal(error.name, 'HarnessFault')
        assert.match(
          error.message,
          /harness is version 1; this runner writes version 2 handoffs/
        )
        return true
      }
    )
  })

  it("blocks without the checkout's sucrase, a test file or a harness", () => {
    const { testFile, checkout } = fixtureCheckout({ sucrase: false })
    assert.throws(
      () => loadCheckout(testFile),
      (error: Error) =>
        error.name === 'Blocked' &&
        error.message.includes(
          'has no node_modules/sucrase: run npm ci there first'
        )
    )
    assert.throws(
      () => loadCheckout(join(checkout, 'missing.e2e.ts')),
      /the test file .* does not exist/
    )
    const lone = mkdtempSync(join(tmpdir(), 'edge-e2e-lone-'))
    writeFileSync(join(lone, 'x.e2e.ts'), 'export default {}')
    assert.throws(
      () => checkoutOf(join(lone, 'x.e2e.ts')),
      /is in no GUI checkout: no e2e\/core\/harness\.ts above it/
    )
  })

  it('refuses a harness missing an export, and a test file with no spec', () => {
    const { checkout, testFile } = fixtureCheckout({
      spec: 'export const x = 1\n'
    })
    assert.throws(
      () => loadCheckout(testFile),
      /exports no spec as its default/
    )
    writeFileSync(
      join(checkout, 'e2e', 'core', 'harness.ts'),
      'export const HARNESS_VERSION = 2\nexport function runScenario() {}\n'
    )
    const fresh = fixtureCheckout()
    writeFileSync(
      join(fresh.checkout, 'e2e', 'core', 'harness.ts'),
      'export const HARNESS_VERSION = 2\nexport function runScenario() {}\n'
    )
    assert.throws(
      () => loadCheckout(fresh.testFile),
      /exports no normalizedNeeds/
    )
    mkdirSync(join(fresh.checkout, 'other'))
  })

  it('refuses needs with no surfaces', () => {
    const harness: any = {
      normalizedNeeds: () => ({ surfaces: [{ surface: 'ios-app' }] })
    }
    assert.throws(
      () => readNeeds(harness, { id: 'x', scenarios: {} }),
      /normalizedNeeds\(x\) answered no surfaces/
    )
    const loose: any = { normalizedNeeds: () => ({ surfaces: [] }) }
    assert.deepEqual(readNeeds(loose, { id: 'x', scenarios: {} }), {
      surfaces: [],
      fixtures: [],
      secrets: []
    })
  })
})
