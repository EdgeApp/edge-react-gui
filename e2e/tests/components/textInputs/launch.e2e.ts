import { componentTitleOf } from '../../../core/componentLink'
import { defineHarness } from '../../../core/e2eSpec'
import {
  launchComponent,
  showEverySection,
  waitForFieldText
} from '../../../rigs/component'
import { launchCleared, WELCOME_TEXT } from '../../../rigs/launch'
import { tapFirm } from '../../../rigs/tap'

const FIXTURE = 'text-inputs'

/** The fixture's sections, from the top. */
const SECTIONS = [
  'App search field',
  'App form field',
  'App number field',
  'App ten-letter field',
  'App password field',
  'Search field mounted with text',
  'Form field mounted with text',
  'Login search field',
  'Login form field'
]

const SWITCHES = ['Slow screen', 'Disable the app fields', 'Show the spinner']

export default defineHarness({
  id: 'components/textInputs/launch',
  title:
    'A launch link opens the text fields by themselves, and the next launch is the normal app',
  kind: 'integration',
  covers: [
    'src/testing/**',
    'src/components/App.tsx',
    'src/components/themed/SimpleTextInput.tsx',
    'src/components/themed/FilledTextInput.tsx',
    'src/util/DeepLinkParser.ts',
    'e2e/core/componentLink.ts',
    'e2e/rigs/component.ts'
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
  minutes: 5,
  scenarios: {
    async opens(ctx) {
      const device = ctx.device('phone')
      const title = componentTitleOf(FIXTURE)

      await launchComponent(ctx, FIXTURE, 'phone')
      await ctx.checkpoint('component-screen', {
        on: 'phone',
        expect: [
          { text: title },
          { text: SECTIONS[0] },
          { text: WELCOME_TEXT, absent: true }
        ]
      })

      // The first field and the switches are just under the title, so they come
      // before the walk down, which leaves them off the screen:
      await tapFirm(device, { id: 'appSimple.set' })
      await waitForFieldText(ctx, 'appSimple', 'from the app', 'phone')
      for (const label of SWITCHES) await tapFirm(device, { text: label })
      await ctx.checkpoint('switches-on', {
        on: 'phone',
        expect: SWITCHES.map(text => ({ text }))
      })
      await waitForFieldText(ctx, 'appSimple', 'from the app', 'phone')

      await showEverySection(ctx, SECTIONS, 'phone')

      // Without the link, the same app is the normal one again:
      await launchCleared(ctx, 'phone')
      await ctx.checkpoint('normal-app', {
        on: 'phone',
        expect: [{ text: WELCOME_TEXT }, { text: title, absent: true }]
      })
    }
  }
})
