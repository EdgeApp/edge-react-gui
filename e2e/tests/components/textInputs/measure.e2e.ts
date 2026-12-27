import type { EdgeE2eContext } from '../../../core/context'
import { defineHarness } from '../../../core/e2eSpec'
import {
  FORMS,
  madeUpWords,
  makeMeasure,
  type Measure,
  type MeasureOptions,
  PLAIN_FIELDS
} from '../../../rigs/textMeasure'

/**
 * THROWAWAY, for issue 6396: the counts that choose the text fields' hook.
 * Each scenario is one part of the plan's runs and writes `measure.json`.
 * A lost text or a failed check is noted there and does not fail the run.
 *
 * `typing1`, `typing2` and `typing3` together make the plan's counts of one
 * phone. For each field of each setup that is, on Android, 60 texts with the
 * slow screen on and 15 with it off; on an iPhone, 30 with it on.
 */
const SETUPS = [1, 2, 3, 4]
const CHUNK = 5
const WORD_LENGTH = 12

type Options = Pick<MeasureOptions, 'sleep' | 'now'>
type Scenario = (ctx: EdgeE2eContext, opts?: Options) => Promise<void>

/** Types `rounds` rounds of five texts into each field of each setup, in turn. */
async function typeRounds(
  measure: Measure,
  setups: number[],
  words: string[],
  around: (first: boolean, fn: () => Promise<void>) => Promise<void>
): Promise<void> {
  let first = true
  while (words.length > 0) {
    for (const field of PLAIN_FIELDS)
      for (const setup of setups) {
        await measure.choose(setup, field)
        const texts = words.splice(0, CHUNK)
        await around(first, async () => {
          await measure.typeTexts(texts)
        })
        first = false
      }
  }
}

const typing =
  (part: number): Scenario =>
  async (ctx, opts) => {
    const isAndroid = ctx.platform('phone') === 'android'
    const chunk = SETUPS.length * PLAIN_FIELDS.length * CHUNK
    const slow = chunk * (isAndroid ? 4 : 2)
    const quick = isAndroid ? chunk : 0
    const words = madeUpWords(part, slow + quick, WORD_LENGTH)
    const measure = makeMeasure(ctx, {
      ...opts,
      scenario: `typing${part}`,
      planned: { texts: slow + quick, checks: 0 }
    })
    await measure.launch()
    await measure.setSlow(true)
    await typeRounds(
      measure,
      SETUPS,
      words.splice(0, slow),
      async (first, fn) => {
        // Setup 1's first texts, for the video of the bug:
        if (first && part === 1)
          await ctx.recordScreen('phone', 'typing-unfixed', fn)
        else await fn()
      }
    )
    if (quick > 0) {
      await measure.choose(1, 'simple')
      await measure.setSlow(false)
      await typeRounds(measure, SETUPS, words, async (_first, fn) => {
        await fn()
      })
    }
    measure.finish()
  }

/** Rule 1's second and third try, after the slow work was doubled. */
const setup1: Scenario = async (ctx, opts) => {
  const texts = 120
  const measure = makeMeasure(ctx, {
    ...opts,
    scenario: 'setup1',
    planned: { texts, checks: 0 }
  })
  await measure.launch()
  await measure.setSlow(true)
  const words = madeUpWords(11, texts, WORD_LENGTH)
  await typeRounds(measure, [1], words, async (_first, fn) => {
    await fn()
  })
  measure.finish()
}

/** 20 texts for each form, half with the slow screen on. */
const middle: Scenario = async (ctx, opts) => {
  const texts = 2 * FORMS.length * PLAIN_FIELDS.length * CHUNK
  const bases = madeUpWords(21, texts, 8)
  const letters = madeUpWords(22, texts, 3)
  const measure = makeMeasure(ctx, {
    ...opts,
    scenario: 'middle',
    planned: { texts, checks: 0 }
  })
  await measure.launch()
  for (const slow of [true, false]) {
    await measure.choose(FORMS[0], 'simple')
    await measure.setSlow(slow)
    for (const field of PLAIN_FIELDS)
      for (const setup of FORMS) {
        await measure.choose(setup, field)
        for (let i = 0; i < CHUNK; ++i)
          await measure.typeInMiddle(bases.shift()!, letters.shift()!)
      }
  }
  measure.finish()
}

const ROUNDS = 5

/** The app's own texts, with the slow screen on. */
const appTexts: Scenario = async (ctx, opts) => {
  const letters = madeUpWords(31, 3 * 4 * ROUNDS, 3)
  const measure = makeMeasure(ctx, {
    ...opts,
    scenario: 'appTexts',
    planned: { texts: 0, checks: 6 * 4 * ROUNDS }
  })
  await measure.launch()
  await measure.setSlow(true)
  for (const field of PLAIN_FIELDS)
    for (const setup of FORMS) {
      await measure.choose(setup, field)
      for (let round = 1; round <= ROUNDS; ++round)
        await measure.appTexts(round, letters.splice(0, 3))
    }
  measure.finish()
}

/** The cursor in a number, extra decimals and a rejected separator. */
const numbers: Scenario = async (ctx, opts) => {
  const measure = makeMeasure(ctx, {
    ...opts,
    scenario: 'numbers',
    planned: { texts: 0, checks: 6 * FORMS.length * ROUNDS }
  })
  await measure.launch()
  for (let round = 1; round <= ROUNDS; ++round)
    for (const setup of FORMS) {
      await measure.choose(setup, 'number')
      await measure.numbers(round)
    }
  measure.finish()
}

/** A text set right after a launch, with nothing typed since. */
const lookSet: Scenario = async (ctx, opts) => {
  const measure = makeMeasure(ctx, {
    ...opts,
    scenario: 'lookSet',
    planned: { texts: 0, checks: 7 * 4 * ROUNDS }
  })
  for (let round = 1; round <= ROUNDS; ++round) {
    await measure.launch()
    for (const field of PLAIN_FIELDS)
      for (const setup of FORMS) {
        await measure.choose(setup, field)
        await measure.lookSet(round)
      }
  }
  measure.finish()
}

/** Letters typed into a field that mounted with a text. */
const lookTyped: Scenario = async (ctx, opts) => {
  const letters = madeUpWords(41, 4 * ROUNDS, 3)
  const measure = makeMeasure(ctx, {
    ...opts,
    scenario: 'lookTyped',
    planned: { texts: 0, checks: 7 * 4 * ROUNDS }
  })
  await measure.launch()
  for (let round = 1; round <= ROUNDS; ++round)
    for (const field of ['simpleMounted', 'filledMounted'])
      for (const setup of FORMS) {
        await measure.choose(setup, field)
        await measure.lookTyped(round, letters.shift()!)
      }
  measure.finish()
}

export default defineHarness({
  id: 'components/textInputs/measure',
  title: 'Counts the letters each form of the text fields loses',
  kind: 'integration',
  covers: ['src/testing/measure/**'],
  surfaces: {
    'ios-app': {
      devices: [
        { role: 'phone', needs: { class: 'ios-phone' }, simulator: 'never' }
      ]
    },
    'android-app': {
      devices: [
        {
          role: 'phone',
          needs: { class: 'android-phone' },
          simulator: 'never'
        }
      ]
    }
  },
  stack: 'isolated',
  apps: ['edge-ios', 'edge-android'],
  minutes: 30,
  scenarios: {
    typing1: typing(1),
    typing2: typing(2),
    typing3: typing(3),
    setup1,
    middle,
    appTexts,
    numbers,
    lookSet,
    lookTyped
  }
})
