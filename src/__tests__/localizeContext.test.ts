import { describe, expect, it, jest } from '@jest/globals'

import {
  type ContextEntry,
  contextSourceHash
} from '../../scripts/localize/common'
import {
  buildEntry,
  type JevContext,
  type ModelContext,
  modelContextsOf,
  modelItem,
  type PendingKey,
  planContext,
  screenWithJev,
  siteLabel
} from '../../scripts/localize/context'
import type { JevAnswer, JevQuestion } from '../../scripts/localize/jev'
import type { UsageSite } from '../../scripts/localize/usage'

const site = (file: string, line: number, component = 'Scene'): UsageSite => ({
  file,
  line,
  component,
  snippet: `code at ${file}:${line}`
})

const pendingKey = (key: string, sites: UsageSite[]): PendingKey => ({
  key,
  english: `English ${key}`,
  sites,
  distinct: sites,
  usageFiles: [...new Set(sites.map(item => item.file))],
  sourceHash: `hash ${key}`
})

const entry = (sourceHash: string): ContextEntry => ({
  description: 'old',
  uiLocation: 'old',
  placeholders: {},
  lengthHint: 'label',
  usageFiles: [],
  reuseWarning: undefined,
  unused: false,
  sourceHash
})

/** A Jev stand-in: length questions answer button, reuse pairs score 0.2. */
const fakeJev = (
  failKeys: string[] = []
): {
  ask: <Ids extends string>(
    state: string,
    questions: Record<Ids, JevQuestion>
  ) => Promise<Record<Ids, JevAnswer>>
  states: string[]
} => {
  const states: string[] = []
  return {
    states,
    ask: async <Ids extends string>(
      state: string,
      questions: Record<Ids, JevQuestion>
    ): Promise<Record<Ids, JevAnswer>> => {
      states.push(state)
      if (failKeys.some(key => state.includes(`English ${key}"`))) {
        throw new Error('Jev 400: bad request')
      }
      const answers: Record<string, JevAnswer> = {}
      for (const id of Object.keys(questions)) {
        answers[id] =
          id === 'length'
            ? { type: 'choice', choice: 'button', confidence: 0.9 }
            : { type: 'noul', noul: 0.2 }
      }
      return answers as Record<Ids, JevAnswer>
    }
  }
}

describe('planContext', () => {
  it('keeps fresh entries and queues new and changed keys in enUS order', () => {
    const english = { fresh: 'Send', newKey: 'Receive', changed: 'Swap' }
    const sitesByKey = new Map([
      ['fresh', [site('src/Send.tsx', 3)]],
      ['changed', [site('src/Swap.tsx', 5)]]
    ])
    const oldStore = {
      fresh: entry(contextSourceHash('Send', ['src/Send.tsx'])),
      // Described when Swap was only used in another file:
      changed: entry(contextSourceHash('Swap', ['src/Old.tsx']))
    }
    const { store, pending } = planContext(english, oldStore, sitesByKey)
    expect(Object.keys(store)).toEqual(['fresh'])
    expect(pending.map(item => item.key)).toEqual(['newKey', 'changed'])
    expect(pending[1].sourceHash).toBe(
      contextSourceHash('Swap', ['src/Swap.tsx'])
    )
    expect(pending[0].usageFiles).toEqual([])
  })

  it('hashes only the files of the first four distinct sites', () => {
    const files = ['src/A.tsx', 'src/B.tsx', 'src/C.tsx', 'src/D.tsx']
    const sites = files.map((file, index) => site(file, index + 1))
    const hash = contextSourceHash('Cancel', files)
    const oldStore = { cancel: entry(hash) }
    // A fifth use, past the sites Claude and Jev read, keeps the entry:
    const later = planContext(
      { cancel: 'Cancel' },
      oldStore,
      new Map([['cancel', [...sites, site('src/E.tsx', 1)]]])
    )
    expect(later.pending).toEqual([])
    expect(later.store.cancel.sourceHash).toBe(hash)
    // A use that sorts first changes what the models read:
    const earlier = planContext(
      { cancel: 'Cancel' },
      oldStore,
      new Map([['cancel', [site('src/0.tsx', 1), ...sites]]])
    )
    expect(earlier.pending.map(item => item.usageFiles)).toEqual([
      ['src/0.tsx', 'src/A.tsx', 'src/B.tsx', 'src/C.tsx']
    ])
  })

  it('keeps the previous entry of a pending key past the limit', () => {
    const english = { first: 'Send', second: 'Swap', third: 'Receive' }
    const oldStore = {
      first: entry(contextSourceHash('Send', ['src/Old.tsx'])),
      second: entry(contextSourceHash('Swap', ['src/Old.tsx']))
    }
    const limited = planContext(english, oldStore, new Map(), 1)
    expect(limited.pending.map(item => item.key)).toEqual([
      'first',
      'second',
      'third'
    ])
    expect(limited.work.map(item => item.key)).toEqual(['first'])
    // second keeps its entry until a run describes it; third has none:
    expect(limited.store).toEqual({ second: oldStore.second })

    const full = planContext(english, oldStore, new Map())
    expect(full.work).toEqual(full.pending)
    expect(full.store).toEqual({})
  })
})

describe('screenWithJev', () => {
  const twoSites = pendingKey('two', [
    site('src/A.tsx', 1),
    site('src/B.tsx', 2)
  ])
  const oneSite = pendingKey('one', [site('src/A.tsx', 9)])

  it('asks only the questions the run needs', async () => {
    const jev = fakeJev()
    const result = await screenWithJev([twoSites, oneSite], jev, {
      length: false,
      reuse: true
    })
    // One reuse pair for "two", no call at all for the single-site key:
    expect(jev.states).toHaveLength(1)
    expect(result.get('two')).toEqual({
      lengthHint: undefined,
      reuseSites: [
        siteLabel(twoSites.distinct[0]),
        siteLabel(twoSites.distinct[1])
      ]
    })
    expect(result.has('one')).toBe(false)
  })

  it('asks the length question when the run needs it', async () => {
    const jev = fakeJev()
    const result = await screenWithJev([oneSite], jev, {
      length: true,
      reuse: true
    })
    expect(jev.states).toHaveLength(1)
    expect(result.get('one')).toEqual({ lengthHint: 'button', reuseSites: [] })
  })

  it('leaves a key whose Jev call fails to Claude and screens the rest', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const other = pendingKey('other', [
        site('src/C.tsx', 1),
        site('src/D.tsx', 2)
      ])
      const result = await screenWithJev([twoSites, other], fakeJev(['two']), {
        length: false,
        reuse: true
      })
      expect(result.has('two')).toBe(false)
      expect(result.get('other')?.reuseSites).toHaveLength(2)
    } finally {
      warn.mockRestore()
    }
  })
})

describe('modelItem', () => {
  const sites = [
    site('src/A.tsx', 1),
    site('src/B.tsx', 2),
    site('src/C.tsx', 3),
    site('src/D.tsx', 4)
  ]
  const item = pendingKey('reused', sites)
  const sources = { lengthFromJev: false, reuseFromJev: true }

  it('shows Claude the code of a flagged site past the first three', () => {
    const jevContext: JevContext = {
      reuseSites: [siteLabel(sites[0]), siteLabel(sites[3])]
    }
    const result = modelItem(item, jevContext, sources)
    expect(result.sites.map(entry => entry.file)).toEqual([
      'src/A.tsx',
      'src/B.tsx',
      'src/C.tsx',
      'src/D.tsx'
    ])
    expect(result.reuseFlagged).toEqual(jevContext.reuseSites)
    expect(result.askReuse).toBe(undefined)
    expect(result.askLengthHint).toBe(true)
  })

  it('shows three sites when nothing is flagged', () => {
    const result = modelItem(item, { reuseSites: [] }, sources)
    expect(result.sites).toHaveLength(3)
    expect(result.reuseFlagged).toBe(undefined)
    expect(result.askReuse).toBe(undefined)
  })

  it('asks Claude about reuse when Jev has no answer for the key', () => {
    const result = modelItem(item, undefined, sources)
    expect(result.askReuse).toBe(true)
    expect(result.reuseFlagged).toBe(undefined)
  })
})

describe('buildEntry', () => {
  const sites = [site('src/A.tsx', 1), site('src/B.tsx', 2)]
  const item = pendingKey('reused', sites)
  const model: ModelContext = {
    description: 'Sends funds.',
    uiLocation: 'Send scene',
    placeholders: {},
    lengthHint: 'button',
    reuseReason: 'A verb on one screen, a noun on the other.',
    sameMeaning: undefined
  }
  const jevContext: JevContext = { reuseSites: sites.map(siteLabel) }
  const sources = { lengthFromJev: false, reuseFromJev: true }

  it('keeps the Jev flags unless Claude clears them', () => {
    expect(
      buildEntry(item, { ...model, sameMeaning: false }, jevContext, sources)
        .reuseWarning
    ).toEqual({ sites: jevContext.reuseSites, reason: model.reuseReason })
    expect(
      buildEntry(item, { ...model, sameMeaning: true }, jevContext, sources)
        .reuseWarning
    ).toBe(undefined)
  })

  it('takes reuse from Claude when Jev has no answer for the key', () => {
    const built = buildEntry(
      item,
      { ...model, sameMeaning: false },
      undefined,
      sources
    )
    expect(built.reuseWarning?.sites).toEqual(sites.map(siteLabel))
    expect(built.lengthHint).toBe('button')
    expect(built.sourceHash).toBe(item.sourceHash)
    expect(built.unused).toBe(false)
  })

  it('falls back to label when no model gives a length hint', () => {
    const built = buildEntry(
      pendingKey('unused', []),
      { ...model, lengthHint: undefined },
      undefined,
      { lengthFromJev: true, reuseFromJev: true }
    )
    expect(built.lengthHint).toBe('label')
    expect(built.unused).toBe(true)
    expect(built.reuseWarning).toBe(undefined)
  })
})

describe('modelContextsOf', () => {
  const base = { description: 'Sends funds.', uiLocation: 'Send scene' }

  it('keeps an entry whose optional fields have the wrong shape, dropping only those fields', () => {
    const { contexts, rejected, dropped } = modelContextsOf(
      ['hint', 'note', 'notes', 'ok'],
      {
        hint: { ...base, lengthHint: 'title', sameMeaning: 'no' },
        note: {
          ...base,
          placeholders: { '%1$s': { meaning: 'the amount' }, '%2$s': 'the fee' }
        },
        notes: { ...base, placeholders: 'none', reuseReason: 7 },
        ok: { ...base, lengthHint: 'label', sameMeaning: false }
      }
    )
    expect(rejected).toEqual([])
    // Each dropped field is reported once, with the raw value, for the log:
    expect(dropped).toEqual([
      { key: 'hint', field: 'lengthHint', value: 'title' },
      { key: 'hint', field: 'sameMeaning', value: 'no' },
      {
        key: 'note',
        field: 'placeholders.%1$s',
        value: { meaning: 'the amount' }
      },
      { key: 'notes', field: 'reuseReason', value: 7 },
      { key: 'notes', field: 'placeholders', value: 'none' }
    ])
    expect(contexts.get('hint')?.lengthHint).toBe(undefined)
    expect(contexts.get('hint')?.sameMeaning).toBe(undefined)
    const entry = buildEntry(
      pendingKey('note', []),
      contexts.get('note')!,
      undefined,
      { lengthFromJev: false, reuseFromJev: false }
    )
    // The off-list note is dropped and the hint falls back to label:
    expect(entry.placeholders).toEqual({ '%2$s': 'the fee' })
    expect(entry.lengthHint).toBe('label')
  })

  it('rejects an entry without a description, with the reason, and skips absent keys', () => {
    const { contexts, rejected } = modelContextsOf(['ok', 'broken', 'absent'], {
      ok: base,
      broken: { uiLocation: 'Send scene' }
    })
    expect([...contexts.keys()]).toEqual(['ok'])
    expect(rejected).toEqual([
      { key: 'broken', reason: expect.stringContaining('description') }
    ])
  })
})
