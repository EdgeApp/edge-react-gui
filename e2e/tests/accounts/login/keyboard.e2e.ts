import { defineHarness } from '../../../core/e2eSpec'
import {
  checkPasswordField,
  closeKeyboard,
  expectOffer,
  focusField,
  OFFERS_NONE,
  openProvenFixture,
  typeInField
} from '../../../rigs/keyboard'
import { launchCleared } from '../../../rigs/launch'
import {
  openPasswordSignIn,
  PASSWORD_INPUT,
  USERNAME_INPUT
} from '../../../rigs/login'

/** Made up. The app writes a username in lower case. */
const NOBODY = 'hello there'

const fieldOf = (input: string): string => input.replace(/\.textInput$/, '')

/**
 * The words are made up and never submitted. The login scenes have no field
 * that may be dictated, so the fixture first proves that the keyboard does
 * offer dictation on this phone.
 *
 * Gboard refuses dictation for these fields' keyboard type alone. Only Samsung
 * Keyboard proves the app's own request, so a release needs a run on each.
 */
export default defineHarness({
  id: 'accounts/login/keyboard',
  title:
    'An Android keyboard offers no dictation and no suggestions for a username or a password at login',
  kind: 'integration',
  covers: [
    'android/app/src/main/java/co/edgesecure/app/EdgeTextInputPackage.kt',
    'android/app/src/main/java/co/edgesecure/app/KeyboardPrivacy.kt',
    'android/app/src/main/java/co/edgesecure/app/MainApplication.kt',
    'src/components/scenes/LoginScene.tsx',
    'e2e/core/keyboards.ts',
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
  world: 'fresh',
  cli: true,
  showsKeys: true,
  apps: ['edge-android'],
  minutes: 3,
  scenarios: {
    async credentials(ctx) {
      await openProvenFixture(ctx, 'phone')
      await launchCleared(ctx, 'phone')
      await openPasswordSignIn(ctx, 'phone')

      const username = fieldOf(USERNAME_INPUT)
      await focusField(ctx, username, 'phone')
      await typeInField(ctx, username, NOBODY, {}, 'phone')
      await expectOffer(ctx, username, OFFERS_NONE, 'phone')
      await ctx.checkpoint('username', { on: 'phone' })
      await closeKeyboard(ctx, 'phone')

      await checkPasswordField(
        ctx,
        fieldOf(PASSWORD_INPUT),
        async state => {
          await ctx.checkpoint(`password-${state}`, { on: 'phone' })
        },
        'phone'
      )
    }
  }
})
