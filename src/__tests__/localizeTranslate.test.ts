import { afterAll, describe, expect, it, jest } from '@jest/globals'

import {
  type ContextEntry,
  contextSourceHash,
  type ContextStore,
  sha256,
  type StringMap
} from '../../scripts/localize/common'
import { LOCALES } from '../../scripts/localize/locales'
import {
  checkContext,
  finishLocale,
  type LocaleResult,
  localeSummary,
  mergeLocale,
  parseStateRecord,
  pendingKeys,
  prefixBatches,
  type Rejection,
  stateRecord,
  stringValues,
  updateState,
  validateValues
} from '../../scripts/localize/translate'

const contextEntry = (english: string, usageFiles: string[]): ContextEntry => ({
  description: 'What it means.',
  uiLocation: 'Somewhere',
  placeholders: {},
  lengthHint: 'label',
  usageFiles,
  reuseWarning: undefined,
  unused: usageFiles.length === 0,
  sourceHash: contextSourceHash(english, usageFiles)
})

const english: StringMap = {
  send: 'Send',
  receive: 'Receive',
  fee_1s: 'Fee: %1$s'
}
const context: ContextStore = {
  send: contextEntry('Send', ['src/Send.tsx']),
  receive: contextEntry('Receive', ['src/Receive.tsx']),
  fee_1s: contextEntry('Fee: %1$s', ['src/Send.tsx'])
}
const current = (key: string): string =>
  stateRecord(context[key].sourceHash, english[key])

const rejection = (key: string, kind: Rejection['kind']): Rejection => ({
  key,
  english: english[key],
  value: '',
  problem: kind === 'missing' ? 'missing from the reply' : 'a problem',
  kind
})

describe('state records', () => {
  it('round-trip the sourceHash and the English hash', () => {
    expect(parseStateRecord(stateRecord('abc', 'Send'))).toEqual({
      sourceHash: 'abc',
      englishHash: sha256('Send')
    })
    expect(parseStateRecord('abc')).toEqual({
      sourceHash: 'abc',
      englishHash: undefined
    })
  })
})

describe('checkContext', () => {
  it('skips keys with no entry or an entry for older English', () => {
    const changedEnglish = { ...english, receive: 'Receive funds' }
    const { send, receive } = context
    expect(checkContext(changedEnglish, { send, receive })).toEqual({
      usable: ['send'],
      missing: ['fee_1s'],
      stale: ['receive']
    })
  })
})

describe('pendingKeys', () => {
  it('queues keys with no record, another sourceHash, or no output value', () => {
    const done = {
      send: current('send'),
      receive: 'olderSourceHash',
      fee_1s: current('fee_1s')
    }
    // fee_1s is recorded but missing from the output file, as after a
    // removed key was restored with the same English and usage files:
    const existing = { send: 'Invia', receive: 'Ricevi' }
    expect(
      pendingKeys(Object.keys(english), context, done, existing, english)
    ).toEqual(['receive', 'fee_1s'])
    expect(pendingKeys(['send'], context, {}, existing, english)).toEqual([
      'send'
    ])
  })

  it('retries a key left empty, even when its record is current', () => {
    const done = { send: current('send') }
    // The value was missing, the retry failed, and the merge wrote "":
    const merged = mergeLocale({ send: 'Send' }, {}, done, {
      values: {},
      firstPass: [],
      retryPass: [],
      failures: [rejection('send', 'missing')]
    })
    expect(merged.output).toEqual({ send: '' })
    expect(
      pendingKeys(['send'], context, done, merged.output, english)
    ).toEqual(['send'])
  })

  it('takes a value as blank the way validation does', () => {
    const spaced = { ...english, space: ' ' }
    const spacedContext = { ...context, space: contextEntry(' ', []) }
    const done = {
      send: current('send'),
      space: stateRecord(spacedContext.space.sourceHash, ' ')
    }
    // A blank value for non-blank English is pending; "" for English that
    // is only a space passes validation and stays current:
    expect(
      pendingKeys(
        ['send', 'space'],
        spacedContext,
        done,
        { send: ' ', space: '' },
        spaced
      )
    ).toEqual(['send'])
  })
})

describe('prefixBatches', () => {
  it('requests each pending key once per locale when pending sets differ', () => {
    const order = ['a', 'b', 'c', 'd', 'e']
    const pendingByLocale = new Map([
      ['es', ['b', 'c', 'd', 'e']],
      // ja has one extra key at the head of its list:
      ['ja', ['a', 'b', 'c', 'd', 'e']]
    ])
    const batches = prefixBatches(pendingByLocale, order, 2)
    expect(batches.map(item => item.batch)).toEqual([
      ['a', 'b'],
      ['c', 'd'],
      ['e']
    ])
    expect(batches.map(item => Object.fromEntries(item.wanted))).toEqual([
      { es: ['b'], ja: ['a', 'b'] },
      { es: ['c', 'd'], ja: ['c', 'd'] },
      { es: ['e'], ja: ['e'] }
    ])
    for (const locale of ['es', 'ja']) {
      const requested = batches.flatMap(item => item.wanted.get(locale) ?? [])
      expect(requested).toEqual(pendingByLocale.get(locale))
    }
  })
})

describe('stringValues', () => {
  it('keeps the string values of a reply and names the keys of the rest', () => {
    const reply = {
      send: 'Invia',
      fee_1s: null,
      receive: 3,
      swap: { it: 'Scambia' }
    }
    expect(stringValues(reply)).toEqual({
      values: { send: 'Invia' },
      dropped: ['fee_1s', 'receive', 'swap']
    })
  })
})

describe('validateValues', () => {
  it('tells a missing value from a broken placeholder', async () => {
    const ask = jest.fn(async () => {
      throw new Error('Jev is off')
    })
    const jev = { enabled: false, ask }
    const result = await validateValues(
      ['send', 'fee_1s'],
      { fee_1s: 'Commissione' },
      { locale: 'it', config: LOCALES.it, english, context, jev }
    )
    expect(result.map(item => [item.key, item.kind])).toEqual([
      ['send', 'missing'],
      ['fee_1s', 'placeholder']
    ])
    expect(ask).not.toHaveBeenCalled()
  })

  it('rejects a blank value for non-blank English as missing', async () => {
    const ask = jest.fn(async () => {
      throw new Error('Jev is off')
    })
    const jev = { enabled: false, ask }
    const result = await validateValues(
      ['send', 'receive'],
      { send: '', receive: ' ' },
      { locale: 'it', config: LOCALES.it, english, context, jev }
    )
    expect(result.map(item => [item.key, item.kind, item.problem])).toEqual([
      ['send', 'missing', 'empty in the reply'],
      ['receive', 'missing', 'empty in the reply']
    ])
  })
})

describe('finishLocale', () => {
  // Silences the progress lines finishLocale prints:
  const log = jest.spyOn(console, 'log').mockImplementation(() => undefined)
  afterAll(() => {
    log.mockRestore()
  })

  const validate = async (
    keys: string[],
    values: StringMap
  ): Promise<Rejection[]> =>
    keys
      .filter(key => values[key] == null || values[key] === 'gate fails')
      .map(key => rejection(key, values[key] == null ? 'missing' : 'gate'))

  it('retries rejected keys once and keeps what the retry fixes', async () => {
    const retry = jest.fn(async (batch: string[]) =>
      Object.fromEntries(batch.map(key => [key, `${key} retried`]))
    )
    const result = await finishLocale(
      'it',
      ['send', 'receive'],
      { send: 'Invia' },
      {
        gateMode: 'report',
        validate,
        retry
      }
    )
    expect(retry).toHaveBeenCalledTimes(1)
    expect(result.values).toEqual({ send: 'Invia', receive: 'receive retried' })
    expect(result.failures).toEqual([])
  })

  it('reports a key the retry does not fill as a missing failure', async () => {
    const result = await finishLocale(
      'it',
      ['send'],
      {},
      {
        gateMode: 'report',
        validate,
        retry: async () => ({ receive: 'not asked for' })
      }
    )
    expect(result.values).toEqual({})
    expect(result.failures.map(item => [item.key, item.kind])).toEqual([
      ['send', 'missing']
    ])
  })

  it('keeps gate rejections in report mode and retries them in enforce mode', async () => {
    const firstPass = { send: 'gate fails' }
    const retry = jest.fn(async () => ({ send: 'gate fails' }))
    const reported = await finishLocale('it', ['send'], firstPass, {
      gateMode: 'report',
      validate,
      retry
    })
    expect(reported.values).toEqual({ send: 'gate fails' })
    expect(retry).not.toHaveBeenCalled()

    const enforced = await finishLocale('it', ['send'], firstPass, {
      gateMode: 'enforce',
      validate,
      retry
    })
    expect(enforced.values).toEqual({})
    expect(enforced.failures.map(item => item.kind)).toEqual(['gate'])
  })

  it('keeps the gate flag of a retried value in report mode', async () => {
    const result = await finishLocale(
      'it',
      ['send'],
      {},
      {
        gateMode: 'report',
        validate,
        retry: async () => ({ send: 'gate fails' })
      }
    )
    expect(result.values).toEqual({ send: 'gate fails' })
    expect(result.failures).toEqual([])
    expect(result.retryPass.map(item => [item.key, item.kind])).toEqual([
      ['send', 'gate']
    ])
  })
})

describe('localeSummary', () => {
  const result: LocaleResult = {
    values: { send: 'Invia', receive: 'Ricevi' },
    firstPass: [
      rejection('send', 'missing'),
      rejection('receive', 'gate'),
      rejection('fee_1s', 'placeholder')
    ],
    retryPass: [rejection('send', 'gate'), rejection('fee_1s', 'placeholder')],
    failures: [rejection('fee_1s', 'placeholder')]
  }
  const pending = ['send', 'receive', 'fee_1s']
  const merged = { kept: ['fee_1s'], emptied: [] }

  it('counts missing values apart from placeholder problems and lists the gate flags of both passes', () => {
    expect(localeSummary('it', pending, result, merged, 'report')).toEqual([
      'it: 2 translated, 1 missing, 1 placeholder problems and 1 gate rejections on the first pass, ' +
        '1 kept their previous value and 0 left empty after the retry',
      '  gate: receive: a problem',
      '  gate: send: a problem (retry)',
      '  fee_1s: a problem (kept the previous value)'
    ])
  })

  it('lists no gate flags in enforce mode, where gate rejections are retried', () => {
    expect(localeSummary('it', pending, result, merged, 'enforce')).toEqual([
      'it: 2 translated, 1 missing, 1 placeholder problems and 1 gate rejections on the first pass, ' +
        '1 kept their previous value and 0 left empty after the retry',
      '  fee_1s: a problem (kept the previous value)'
    ])
  })
})

describe('mergeLocale', () => {
  const existing = { send: 'Invia', receive: 'Ricevi', fee_1s: 'Tariffa: %1$s' }
  const result = (values: StringMap, failures: Rejection[]): LocaleResult => ({
    values,
    firstPass: failures,
    retryPass: failures,
    failures
  })

  it('keeps the previous value of a failed key whose English is unchanged', () => {
    const done = { send: current('send'), receive: current('receive') }
    const merged = mergeLocale(
      english,
      existing,
      done,
      result({ fee_1s: 'Commissione: %1$s' }, [rejection('send', 'missing')])
    )
    expect(merged.output).toEqual({
      send: 'Invia',
      receive: 'Ricevi',
      fee_1s: 'Commissione: %1$s'
    })
    expect(merged.kept).toEqual(['send'])
    expect(merged.emptied).toEqual([])
  })

  it('empties a failed key whose English changed or is unknown', () => {
    const done = {
      // Translated when the English was different:
      send: stateRecord('oldSourceHash', 'Send now'),
      // A record from before the English hash was kept:
      receive: 'oldSourceHash'
    }
    const merged = mergeLocale(
      english,
      existing,
      done,
      result({}, [
        rejection('send', 'missing'),
        rejection('receive', 'placeholder')
      ])
    )
    expect(merged.output).toEqual({
      send: '',
      receive: '',
      fee_1s: 'Tariffa: %1$s'
    })
    expect(merged.emptied).toEqual(['send', 'receive'])
  })

  it('drops keys enUS no longer has', () => {
    const merged = mergeLocale(
      english,
      { ...existing, removed_key: 'Vecchio' },
      {},
      result({}, [])
    )
    expect(Object.keys(merged.output)).toEqual(['send', 'receive', 'fee_1s'])
  })
})

describe('updateState', () => {
  it('records translated keys, keeps failed ones, upgrades and prunes', () => {
    const done = {
      send: 'staleSourceHash',
      receive: 'staleSourceHash',
      // A current record from before the English hash was kept:
      fee_1s: context.fee_1s.sourceHash,
      removed_key: 'whatever'
    }
    const next = updateState(
      english,
      context,
      done,
      ['send', 'receive'],
      [rejection('receive', 'missing')]
    )
    expect(next).toEqual({
      send: current('send'),
      receive: 'staleSourceHash',
      fee_1s: current('fee_1s')
    })
  })
})
