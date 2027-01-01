import { TEXT_INPUTS_FIXTURE } from '../../../../src/testing/textInputs'
import { defineHarness } from '../../../core/e2eSpec'
import { launchComponent } from '../../../rigs/component'
import {
  bringField,
  checkPasswordField,
  closeKeyboard,
  expectOffer,
  focusField,
  OFFERS_ALL,
  OFFERS_NONE,
  openProvenFixture,
  typeInField,
  WORDS
} from '../../../rigs/keyboard'

/**
 * Gboard refuses dictation for a protected field's keyboard type alone. Only
 * Samsung Keyboard proves the app's own request for no microphone, so a
 * release needs a run on each. The log names the keyboard that was read.
 */
export default defineHarness({
  id: 'components/textInputs/keyboard',
  title:
    'An Android keyboard offers dictation and suggestions for ordinary text, and neither for a password or a protected field',
  kind: 'integration',
  covers: [
    'src/components/themed/FilledTextInput.tsx',
    'src/testing/fixtures/TextInputsFixture.tsx',
    'src/testing/textInputs.ts',
    'android/app/src/main/java/co/edgesecure/app/EdgeTextInputPackage.kt',
    'android/app/src/main/java/co/edgesecure/app/KeyboardPrivacy.kt',
    'android/app/src/main/java/co/edgesecure/app/MainApplication.kt',
    'e2e/core/keyboards.ts',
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
  minutes: { userText: 3, protected: 3, passwords: 3 },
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
      await openProvenFixture(ctx, 'phone')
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
      await openProvenFixture(ctx, 'phone')
      await bringField(ctx, id, 'phone')
      await ctx.recordScreen('phone', 'password-show-hide', async () => {
        await checkPasswordField(
          ctx,
          id,
          async state => {
            await ctx.checkpoint(`password-${state}`, { on: 'phone' })
          },
          'phone'
        )
      })
    }
  }
})
