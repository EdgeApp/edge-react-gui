import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  applyPins,
  byCodeUnit,
  dependsOn,
  installCommands,
  integrity,
  PINNED_SECTIONS,
  pinsHash,
  refuseYarnPins,
  sortedPins,
  tarballName,
  withPath
} from './tarball'

const SYNC_PIN = {
  'edge-sync-client':
    'https://balls.edge.app/edge-sync-client-0.2.9-b09d998c.tgz'
}
const CORE_COMMIT = `42ef7c3c${'0'.repeat(32)}`

describe('the Masonfiles pack definitions', () => {
  it('hashes pins to a fixed vector', () => {
    assert.equal(pinsHash(SYNC_PIN), '7e3c39')
  })

  it('names tarballs as the Masonfiles do', () => {
    assert.equal(
      tarballName('edge-core-js', '2.55.1', CORE_COMMIT, SYNC_PIN),
      'edge-core-js-2.55.1-42ef7c3c-p7e3c39.tgz'
    )
    assert.equal(
      tarballName('edge-core-js', '2.55.1', CORE_COMMIT, {}),
      'edge-core-js-2.55.1-42ef7c3c.tgz'
    )
    assert.equal(
      tarballName('@scope/pkg', '1.0.0', CORE_COMMIT, {}),
      'scope-pkg-1.0.0-42ef7c3c.tgz'
    )
    assert.throws(() => tarballName('x', '1.0.0', 'nothex!', {}), /bad commit/)
    assert.throws(
      () => tarballName('x', '1.0.0 beta', CORE_COMMIT, {}),
      /bad tarball name/
    )
  })

  it('sorts by code unit', () => {
    assert.deepEqual(['b', 'B', 'a', 'a'].sort(byCodeUnit), [
      'B',
      'a',
      'a',
      'b'
    ])
    assert.deepEqual(Object.keys(sortedPins({ zz: 'u', Za: 'v', aa: 'w' })), [
      'Za',
      'aa',
      'zz'
    ])
    assert.equal(
      pinsHash({ b: 'https://x/b.tgz', a: 'https://x/a.tgz' }),
      pinsHash({ a: 'https://x/a.tgz', b: 'https://x/b.tgz' })
    )
  })

  it('pins every section but peerDependencies, and refuses a pin nothing names', () => {
    const pkg = {
      name: 'edge-currency-accountbased',
      dependencies: { 'zcash-native': '^0.1.1', other: '1' },
      devDependencies: { 'zcash-native': '^0.1.1' },
      optionalDependencies: { 'zcash-native': '^0.1.1' },
      peerDependencies: { 'zcash-native': '^0.1.1' }
    }
    const url = 'https://balls.edge.app/zcash-native-0.1.1-f0e32b7e.tgz'
    const out = applyPins(pkg, { 'zcash-native': url })
    for (const section of PINNED_SECTIONS)
      assert.equal(out[section]['zcash-native'], url)
    assert.equal(out.peerDependencies['zcash-native'], '^0.1.1')
    assert.equal(out.dependencies.other, '1')
    assert.equal(pkg.dependencies['zcash-native'], '^0.1.1')
    assert.throws(
      () => applyPins({ name: 'x', peerDependencies: { y: '1' } }, { y: url }),
      /x does not depend on y outside peerDependencies/
    )
    assert.ok(dependsOn(pkg, 'other'))
    assert.ok(!dependsOn({ peerDependencies: { y: '1' } }, 'y'))
  })

  it("answers npm's integrity, the installs and the PATH wrapper", () => {
    assert.equal(
      integrity(Buffer.from('')),
      'sha512-z4PhNX7vuL3xVChQ1m2AB9Yg5AULVxXcg/SpIdNs6c5H0NE8XYXysP+DGNKHfuwvY7kxvUdBeoGlODJ6+SfaPg=='
    )
    assert.deepEqual(installCommands('npm', false), [
      'npm ci --ignore-scripts --no-audit --no-fund'
    ])
    assert.deepEqual(installCommands('npm', true), [
      'npm install --package-lock-only --ignore-scripts --no-audit --no-fund',
      'npm ci --ignore-scripts --no-audit --no-fund'
    ])
    for (const pinned of [false, true])
      assert.deepEqual(installCommands('yarn', pinned), [
        'npx --yes yarn@1.22.22 install --frozen-lockfile --ignore-scripts --non-interactive'
      ])
    assert.equal(withPath('make'), 'make')
    assert.equal(
      withPath('make', ['$PWD/.mason-bin', '$ANDROID_HOME/cmake/3.22.1/bin']),
      'export PATH="$PWD/.mason-bin:$ANDROID_HOME/cmake/3.22.1/bin:$PATH"; make'
    )
    assert.equal(
      withPath('make', ['$PWD/bin'], ['export SDKROOT="$(xcrun)"']),
      'export SDKROOT="$(xcrun)"; export PATH="$PWD/bin:$PATH"; make'
    )
  })

  it('refuses pins into a yarn library, as the Masonfiles do', () => {
    const pins = { 'edge-core-js': 'https://balls.edge.app/x.tgz' }
    assert.throws(() => {
      refuseYarnPins('yarn', pins)
    }, /installs with yarn 1, .* takes no pins \(edge-core-js\)$/)
    refuseYarnPins('yarn', {})
    refuseYarnPins('npm', pins)
  })
})
