/**
 * @jest-environment node
 */
import { describe, expect, it } from '@jest/globals'

import { asFixedRates } from './fixedRates'

describe('asFixedRates', () => {
  it('accepts the default alone, and both kinds of override', () => {
    expect(asFixedRates({ default: 10000 })).toEqual({
      default: 10000,
      overrides: []
    })
    expect(
      asFixedRates({
        default: 10000,
        overrides: [
          { rate: 60000, pluginId: 'bitcoin' },
          { rate: 1, pluginId: 'ethereum', tokenId: 'a0b8' },
          { rate: 2500, pluginId: 'ethereum', tokenId: null },
          { rate: 0.9, fiatCurrency: 'iso:EUR' }
        ]
      })
    ).toEqual({
      default: 10000,
      overrides: [
        { rate: 60000, pluginId: 'bitcoin', tokenId: null },
        { rate: 1, pluginId: 'ethereum', tokenId: 'a0b8' },
        { rate: 2500, pluginId: 'ethereum', tokenId: null },
        { rate: 0.9, fiatCurrency: 'iso:EUR' }
      ]
    })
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
      expect(() => asFixedRates(raw)).toThrow(message)
    }
  })

  it('names the field under the name it is given', () => {
    expect(() =>
      asFixedRates({ default: 0 }, 'rates.defaultFixedRates')
    ).toThrow('rates.defaultFixedRates.default')
  })
})
