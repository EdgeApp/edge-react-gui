import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { readNeeds, scenarioOf } from './harness'
import { CHECKOUT, HARNESS, loadSpec } from './load'
import { fixtureCheckout } from './test/fakeRun'

describe('load', () => {
  it("loads a spec of this checkout with this checkout's harness", () => {
    const file = join(
      CHECKOUT,
      'e2e',
      'tests',
      'accounts',
      'login',
      'wallets.e2e.ts'
    )
    const loaded = loadSpec(file)
    assert.equal(loaded.checkout, CHECKOUT)
    assert.equal(loaded.harness, HARNESS)
    assert.equal(loaded.spec.id, 'accounts/login/wallets')
    assert.equal(typeof HARNESS.runScenario, 'function')
  })

  it("loads a fixture checkout's spec with the harness it is handed", () => {
    const { checkout, testFile, harness } = fixtureCheckout()
    const loaded = loadSpec(testFile, { checkout, harness })
    assert.equal(loaded.checkout, checkout)
    assert.equal(loaded.spec.id, 'accounts/login/wallets')
    assert.equal(loaded.harness, harness)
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

  it('blocks a test file that is missing or in another checkout', () => {
    const { checkout, testFile } = fixtureCheckout()
    assert.throws(
      () => loadSpec(join(CHECKOUT, 'missing.e2e.ts')),
      /the test file .* does not exist/
    )
    assert.throws(
      () => loadSpec(testFile),
      (error: Error) =>
        error.name === 'Blocked' &&
        error.message ===
          `${testFile} is not in this checkout (${CHECKOUT}); the runner runs the checkout it is in, so run npm run e2e in the checkout that holds it`
    )
    const lone = mkdtempSync(join(tmpdir(), 'edge-e2e-lone-'))
    writeFileSync(join(lone, 'x.e2e.ts'), 'export default {}')
    assert.throws(
      () => loadSpec(join(lone, 'x.e2e.ts'), { checkout }),
      /is not in this checkout/
    )
  })

  it('refuses a harness missing an export, and a test file with no spec', () => {
    const { checkout, testFile, harness } = fixtureCheckout({
      spec: 'export const x = 1\n'
    })
    assert.throws(
      () => loadSpec(testFile, { checkout, harness }),
      /exports no spec as its default/
    )
    const fresh = fixtureCheckout()
    const partial: any = { runScenario: () => undefined }
    assert.throws(
      () =>
        loadSpec(fresh.testFile, {
          checkout: fresh.checkout,
          harness: partial
        }),
      (error: Error) =>
        error.name === 'HarnessFault' &&
        error.message === 'e2e/core/harness.ts exports no normalizedNeeds'
    )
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
      cli: false,
      photos: false,
      network: false,
      browser: false,
      showsKeys: false,
      surfaces: [],
      fixtures: [],
      secrets: []
    })
  })
})
