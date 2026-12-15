import { describe, expect, it } from '@jest/globals'

import {
  dropUninstalled,
  fillFromRegistry,
  type Lockfile,
  packageName,
  shrinkwrapRefusals
} from '../../../scripts/cliShrinkwrap'

const tgz = (name: string, version: string): string =>
  `https://registry.npmjs.org/${name}/-/${
    name.split('/').pop() ?? name
  }-${version}.tgz`

/** The app's lock: one entry with its source, one without, one aliased. */
const app: Lockfile = {
  packages: {
    '': { name: 'edge-react-gui' },
    'node_modules/aes-js': {
      version: '3.1.2',
      resolved: tgz('aes-js', '3.1.2'),
      integrity: 'sha512-app-aes'
    },
    'node_modules/elliptic': { version: '6.5.4' },
    'node_modules/edge-currency-accountbased': {
      version: '4.109.0',
      resolved: 'https://balls.edge.app/20261201000000-accountbased.tgz',
      integrity: 'sha512-packed'
    },
    'node_modules/x/node_modules/@scope/y': { version: '1.0.0' }
  }
}

describe('cliShrinkwrap', () => {
  it('names an entry by its install path, or its alias target', () => {
    expect(packageName('node_modules/a/node_modules/@s/b', {})).toBe('@s/b')
    expect(packageName('node_modules/alias', { name: 'real' })).toBe('real')
  })

  it('accepts the app’s own files, and its unsourced versions from the registry', () => {
    const wrap: Lockfile = {
      packages: {
        '': { name: '@edgeapp/cli' },
        'node_modules/aes-js': app.packages['node_modules/aes-js'],
        'node_modules/edge-currency-accountbased':
          app.packages['node_modules/edge-currency-accountbased'],
        // Placed elsewhere than in the app, the same version.
        'node_modules/q/node_modules/elliptic': {
          version: '6.5.4',
          resolved: tgz('elliptic', '6.5.4'),
          integrity: 'sha512-registry'
        },
        'node_modules/parent/node_modules/bundled': {
          version: '0.0.1',
          inBundle: true
        }
      }
    }
    expect(shrinkwrapRefusals(app, wrap)).toEqual([])
  })

  it('refuses a version, a source or an integrity the app’s lock does not hold', () => {
    const wrap: Lockfile = {
      packages: {
        '': {},
        // A newer release in range: what a fresh resolution would take.
        'node_modules/elliptic': {
          version: '6.6.1',
          resolved: tgz('elliptic', '6.6.1'),
          integrity: 'sha512-newer'
        },
        // The app's version from another file.
        'node_modules/aes-js': {
          version: '3.1.2',
          resolved: tgz('aes-js', '3.1.2'),
          integrity: 'sha512-substituted'
        },
        // An unsourced version from somewhere but the registry.
        'node_modules/x/node_modules/@scope/y': {
          version: '1.0.0',
          resolved: 'https://example.invalid/y-1.0.0.tgz',
          integrity: 'sha512-elsewhere'
        },
        // No source at all.
        'node_modules/edge-currency-accountbased': { version: '4.109.0' }
      }
    }
    expect(shrinkwrapRefusals(app, wrap)).toEqual([
      "node_modules/elliptic (elliptic@6.6.1): not a version the app's lock holds",
      `node_modules/aes-js (aes-js@3.1.2): ${tgz(
        'aes-js',
        '3.1.2'
      )} is not the source the app's lock records`,
      "node_modules/x/node_modules/@scope/y (@scope/y@1.0.0): https://example.invalid/y-1.0.0.tgz is not the source the app's lock records",
      'node_modules/edge-currency-accountbased (edge-currency-accountbased@4.109.0): no resolved URL and integrity'
    ])
  })

  it('fills a missing source from the registry’s record of the exact version', async () => {
    const wrap: Lockfile = {
      packages: {
        '': {},
        'node_modules/aes-js': app.packages['node_modules/aes-js'],
        'node_modules/x/node_modules/@scope/y': { version: '1.0.0' },
        'node_modules/linked': { link: true }
      }
    }
    const asked: string[] = []
    const filled = await fillFromRegistry(wrap, async url => {
      asked.push(url)
      return {
        dist: { tarball: tgz('@scope/y', '1.0.0'), integrity: 'sha512-y' }
      }
    })
    expect(filled).toBe(1)
    expect(asked).toEqual(['https://registry.npmjs.org/@scope%2fy/1.0.0'])
    expect(wrap.packages['node_modules/x/node_modules/@scope/y']).toEqual({
      version: '1.0.0',
      resolved: tgz('@scope/y', '1.0.0'),
      integrity: 'sha512-y'
    })
    await expect(
      fillFromRegistry(
        { packages: { 'node_modules/z': { version: '1.0.0' } } },
        async () => ({})
      )
    ).rejects.toThrow('gives no tarball and integrity')
  })

  it('drops the app’s local packages and extraneous entries the seed carried', () => {
    const wrap: Lockfile = {
      packages: {
        '': {},
        'scripts/r3-hack': { version: '0.0.1', extraneous: true },
        'node_modules/old': { version: '1.0.0', extraneous: true },
        'node_modules/kept': { version: '1.0.0' }
      }
    }
    dropUninstalled(wrap)
    expect(Object.keys(wrap.packages)).toEqual(['', 'node_modules/kept'])
  })
})
