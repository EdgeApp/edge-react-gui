import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { Blocked } from '../errors'
import {
  asFixedRates,
  checkoutFixedRatesPath,
  DEFAULT_FIXED_RATES,
  readFixedRates
} from './fixedRates'

describe('asFixedRates', () => {
  it('accepts the default alone, and both kinds of override', () => {
    assert.deepEqual(asFixedRates({ default: 10000 }), {
      default: 10000,
      overrides: []
    })
    assert.deepEqual(
      asFixedRates({
        default: 10000,
        overrides: [
          { rate: 60000, pluginId: 'bitcoin' },
          { rate: 1, pluginId: 'ethereum', tokenId: 'a0b8' },
          { rate: 2500, pluginId: 'ethereum', tokenId: null },
          { rate: 0.9, fiatCurrency: 'iso:EUR' }
        ]
      }),
      {
        default: 10000,
        overrides: [
          { rate: 60000, pluginId: 'bitcoin', tokenId: null },
          { rate: 1, pluginId: 'ethereum', tokenId: 'a0b8' },
          { rate: 2500, pluginId: 'ethereum', tokenId: null },
          { rate: 0.9, fiatCurrency: 'iso:EUR' }
        ]
      }
    )
  })

  it('refuses, naming the field', () => {
    const cases: Array<[unknown, string]> = [
      [null, 'fixedRates must be an object'],
      [[], 'fixedRates must be an object'],
      [{ default: 0 }, 'fixedRates.default'],
      [{ default: -1 }, 'fixedRates.default'],
      [{ default: NaN }, 'fixedRates.default'],
      [{ default: Infinity }, 'fixedRates.default'],
      [{ default: 1, overrides: {} }, 'fixedRates.overrides must be an array'],
      [
        { default: 1, overrides: [7] },
        'fixedRates.overrides[0] must be an object'
      ],
      [
        { default: 1, overrides: [{ rate: NaN, pluginId: 'b' }] },
        'overrides[0].rate'
      ],
      [{ default: 1, overrides: [{ rate: 1 }] }, 'exactly one of'],
      // A misspelled key, which would change what the rates mean:
      [
        { default: 1, override: [] },
        'fixedRates has an unknown key "override"'
      ],
      [
        { default: 1, overrides: [{ rate: 1, pluginId: 'b', tokenID: 'a0' }] },
        'fixedRates.overrides[0] has an unknown key "tokenID"'
      ],
      ...['a0', null].map((tokenId): [unknown, string] => [
        {
          default: 1,
          overrides: [{ rate: 1, fiatCurrency: 'iso:EUR', tokenId }]
        },
        'fixedRates.overrides[0].tokenId belongs on a crypto override only'
      ]),
      [
        {
          default: 1,
          overrides: [{ rate: 1, pluginId: 'b', fiatCurrency: 'iso:EUR' }]
        },
        'exactly one of'
      ],
      [
        { default: 1, overrides: [{ rate: 1, fiatCurrency: 'EUR' }] },
        'overrides[0].fiatCurrency'
      ],
      [
        { default: 1, overrides: [{ rate: 1, fiatCurrency: 'iso:USD' }] },
        'iso:USD'
      ],
      [
        { default: 1, overrides: [{ rate: 1, pluginId: '' }] },
        'overrides[0].pluginId'
      ],
      [
        { default: 1, overrides: [{ rate: 1, pluginId: 'b', tokenId: 5 }] },
        'overrides[0].tokenId'
      ],
      [
        {
          default: 1,
          overrides: [
            { rate: 1, pluginId: 'b', tokenId: null },
            { rate: 2, pluginId: 'b' }
          ]
        },
        'overrides[1] overrides b (native) twice'
      ],
      [
        {
          default: 1,
          overrides: [
            { rate: 1, pluginId: 'b', tokenId: 't' },
            { rate: 2, pluginId: 'b', tokenId: 't' }
          ]
        },
        'overrides[1] overrides b t twice'
      ],
      [
        {
          default: 1,
          overrides: [
            { rate: 1, fiatCurrency: 'iso:EUR' },
            { rate: 2, fiatCurrency: 'iso:EUR' }
          ]
        },
        'overrides[1].fiatCurrency iso:EUR is overridden twice'
      ]
    ]
    for (const [raw, message] of cases) {
      assert.throws(
        () => asFixedRates(raw),
        (error: Error) => {
          assert.ok(error instanceof TypeError)
          assert.ok(error.message.includes(message), error.message)
          return true
        }
      )
    }
  })

  it('names the field under the name it is given', () => {
    assert.throws(
      () => asFixedRates({ default: 0 }, 'rates.defaultFixedRates'),
      /^TypeError: rates\.defaultFixedRates\.default/
    )
  })
})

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
    writeFileSync(bad, JSON.stringify({ default: 1, overrides: [{ rate: 0 }] }))
    assert.throws(
      () => readFixedRates(gui, bad),
      blocked(
        /bad\.json: fixedRates\.overrides\[0\]\.rate must be a finite positive number$/
      )
    )
  })
})
