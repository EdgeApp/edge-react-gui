import { componentTitleOf } from '../../../core/componentLink'
import type { EdgeE2eContext } from '../../../core/context'
import { defineHarness } from '../../../core/e2eSpec'
import { launchComponent } from '../../../rigs/component'
import {
  madeUpWords,
  makeTyping,
  type TypingOptions
} from '../../../rigs/textTyping'

const FIXTURE = 'text-inputs'

/**
 * How many texts catch, with 95% certainty, the least loss the unfixed fields
 * showed on phones: 5% of the typed texts, 40% of those in the middle, and
 * the number every time.
 */
const TYPED_TEXTS = 59
const MIDDLE_TEXTS = 6
const NUMBERS = 3
/** The first texts typed on the slow screen, which are filmed. */
const FILMED_TEXTS = 5

interface FieldPlan {
  /** The section of the field that mounts empty. */
  section: string
  /** The same field, mounted with a text. The login UI's have none. */
  mounted?: string
  /** Gives each field words of its own. */
  seed: number
  /** The app's form field also has a spinner, numbers and a maximum length. */
  isForm: boolean
}

const typing =
  (plan: FieldPlan) =>
  async (ctx: EdgeE2eContext, opts?: TypingOptions): Promise<void> => {
    const { section, mounted, seed, isForm } = plan
    const number = 'appFilledNumber'
    await launchComponent(ctx, FIXTURE, 'phone', opts?.sleep)
    await ctx.checkpoint('component-screen', {
      on: 'phone',
      expect: [{ text: componentTitleOf(FIXTURE) }]
    })
    const typing = makeTyping(ctx, 'phone', opts)
    const { part } = typing

    // The switches that change a field's look only reach the app's fields:
    if (mounted != null) {
      // Before anything is typed, so the set text is all the field has had:
      await part('look of a set text', section, async () => {
        await typing.lookOfSetText(isForm)
      })
      const [mountedLetters] = madeUpWords(seed + 1, 1, 3)
      await part('look of a typed text', mounted, async () => {
        await typing.lookOfTypedText(mountedLetters, isForm)
      })
    }

    for (const slow of [false, true]) {
      await typing.setSlow(slow)
      const own = slow ? seed : seed + 2
      const words = madeUpWords(own, TYPED_TEXTS, 12)
      const bases = madeUpWords(own, MIDDLE_TEXTS, 8)
      const letters = madeUpWords(own + 1, MIDDLE_TEXTS + 2, 3)

      const first = words.splice(0, slow ? FILMED_TEXTS : 0)
      if (first.length > 0) {
        await part('first texts', section, async () => {
          await ctx.recordScreen('phone', 'typing-slow-screen', async () => {
            await typing.typeTexts(first)
          })
        })
      }
      await part('texts', section, async () => {
        await typing.typeTexts(words)
      })
      await part('letters in the middle', section, async () => {
        await typing.typeInMiddle(
          bases.map((base, i) => ({ base, letters: letters[i] }))
        )
      })
      await part("the app's own texts", section, async () => {
        await typing.appTexts(letters.slice(MIDDLE_TEXTS))
      })
      if (!isForm) continue

      await part('the cursor in a number', number, async () => {
        await typing.numberCursor(NUMBERS)
      })
      if (!slow) continue
      await part('a long number', number, typing.longNumber)
      await part('a full field', 'appFilledShort', async () => {
        await typing.shortField(madeUpWords(own, 1, 12)[0])
      })
    }

    await ctx.checkpoint('typed', { on: 'phone' })
    typing.finish()
  }

export default defineHarness({
  id: 'components/textInputs/typing',
  title: 'Fast typing keeps every letter, on a slow screen too',
  kind: 'integration',
  covers: [
    'src/testing/**',
    'src/hooks/useTextInputSync.ts',
    'src/components/common/AnimatedWidthSlot.tsx',
    'src/components/themed/SimpleTextInput.tsx',
    'src/components/themed/FilledTextInput.tsx',
    'e2e/core/componentLink.ts',
    'e2e/rigs/component.ts',
    'e2e/rigs/textTyping.ts',
    // Its edge-login-ui-rn has the login UI's fields:
    'package.json'
  ],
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
    appSimple: typing({
      section: 'appSimple',
      mounted: 'appSimpleMounted',
      seed: 51,
      isForm: false
    }),
    appFilled: typing({
      section: 'appFilled',
      mounted: 'appFilledMounted',
      seed: 61,
      isForm: true
    }),
    loginSimple: typing({ section: 'loginSimple', seed: 71, isForm: false }),
    loginFilled: typing({ section: 'loginFilled', seed: 81, isForm: false })
  }
})
