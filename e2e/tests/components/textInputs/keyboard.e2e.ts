import type { EdgeE2eContext } from '../../../core/context'
import { findInHierarchy } from '../../../core/device'
import { defineHarness } from '../../../core/e2eSpec'
import { CheckpointFailure } from '../../../core/result'
import { TEXT_INPUTS_FIXTURE } from '../../../core/textInputs'
import { launchComponent } from '../../../rigs/component'
import {
  bringField,
  closeKeyboard,
  expectOffer,
  focusField,
  OFFERS_ALL,
  OFFERS_NONE,
  requireOffers,
  typeInField
} from '../../../rigs/keyboard'
import { tapFirm } from '../../../rigs/tap'

/** Made-up words, typed and never kept. */
const WORDS = 'hello there'
const HIDDEN_WORD = 'vopadimu'

/** An ordinary field of the fixture, whose keyboard offers everything. */
const ORDINARY = 'appSimple'

/**
 * Opens the fixture, and proves on its ordinary field that this phone's
 * keyboard offers something a protected field can go without.
 */
async function openFixture(ctx: EdgeE2eContext): Promise<void> {
  await launchComponent(ctx, TEXT_INPUTS_FIXTURE, 'phone')
  await bringField(ctx, ORDINARY, 'phone')
  await focusField(ctx, ORDINARY, 'phone')
  await typeInField(ctx, ORDINARY, WORDS, {}, 'phone')
  await requireOffers(ctx, ORDINARY, 'phone')
  await closeKeyboard(ctx, 'phone')
}

export default defineHarness({
  id: 'components/textInputs/keyboard',
  title:
    'An Android keyboard offers dictation and suggestions for ordinary text, and neither for a password or a protected field',
  kind: 'integration',
  covers: [
    'src/components/themed/FilledTextInput.tsx',
    'src/testing/fixtures/TextInputsFixture.tsx',
    'android/app/src/main/java/co/edgesecure/app/EdgeTextInputPackage.kt',
    'android/app/src/main/java/co/edgesecure/app/KeyboardPrivacy.kt',
    'e2e/core/keyboards.ts',
    'e2e/core/textInputs.ts',
    'e2e/rigs/component.ts',
    'e2e/rigs/keyboard.ts'
  ],
  surfaces: {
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
  world: 'fixture',
  apps: ['edge-android'],
  minutes: { userText: 6, protected: 6, passwords: 6 },
  scenarios: {
    async userText(ctx) {
      await launchComponent(ctx, TEXT_INPUTS_FIXTURE, 'phone')
      for (const id of ['appFilledNotes', 'appFilledName']) {
        await bringField(ctx, id, 'phone')
        await focusField(ctx, id, 'phone')
        await typeInField(ctx, id, WORDS, {}, 'phone')
        await expectOffer(ctx, id, OFFERS_ALL, 'phone')
        await ctx.checkpoint(`${id}-keyboard`, { on: 'phone' })
        await closeKeyboard(ctx, 'phone')
      }
    },

    async protected(ctx) {
      await openFixture(ctx)
      for (const id of ['appFilled', 'loginFilled']) {
        await bringField(ctx, id, 'phone')
        await focusField(ctx, id, 'phone')
        await typeInField(ctx, id, WORDS, {}, 'phone')
        await expectOffer(ctx, id, OFFERS_NONE, 'phone')
        await ctx.checkpoint(`${id}-keyboard`, { on: 'phone' })
        await closeKeyboard(ctx, 'phone')
      }
    },

    async passwords(ctx) {
      const id = 'appFilledPassword'
      const device = ctx.device('phone')
      await openFixture(ctx)
      await bringField(ctx, id, 'phone')
      await focusField(ctx, id, 'phone')
      await typeInField(ctx, id, HIDDEN_WORD, { hidden: true }, 'phone')

      /** The eye keeps the focus, and turns the field one way or the other. */
      const check = async (state: string, hidden: boolean): Promise<void> => {
        await expectOffer(ctx, id, OFFERS_NONE, 'phone')
        const shown = findInHierarchy(await device.hierarchy(), {
          id: `${id}.textInput`
        })?.text
        if ((shown === HIDDEN_WORD) === hidden) {
          throw new CheckpointFailure(
            `${id}, ${state}: its text is ${hidden ? 'readable' : 'not shown'}`
          )
        }
        await ctx.checkpoint(`password-${state}`, { on: 'phone' })
      }
      await ctx.recordScreen('phone', 'password-show-hide', async () => {
        await check('hidden', true)
        await tapFirm(device, { id: `${id}.eyeIcon` })
        await check('shown', false)
        await tapFirm(device, { id: `${id}.eyeIcon` })
        await check('hidden-again', true)
      })
    }
  }
})
