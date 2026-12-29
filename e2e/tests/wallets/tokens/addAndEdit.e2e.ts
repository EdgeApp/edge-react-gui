import { ELEMENT_TIMEOUT_MS } from '../../../core/device'
import { defineHarness } from '../../../core/e2eSpec'
import { CheckpointFailure } from '../../../core/result'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { goBack, openAssets } from '../../../rigs/navigation'
import { logoutAndBack } from '../../../rigs/relogin'
import { tapFirm } from '../../../rigs/tap'
import {
  agreeToTokenTerms,
  clearTokenSearch,
  MANAGE_TOKENS_TEXT,
  openManageTokens,
  saveTokens,
  searchTokens,
  tokenRow,
  tokenTermsTitle,
  typeContractAddress,
  waitForTokenForm
} from '../../../rigs/tokens'
import { waitGone } from '../../../rigs/waitGone'
import {
  buttonNamed,
  namedRow,
  openWallet,
  waitForRows
} from '../../../rigs/walletMenu'

/** The world's Ethereum wallet, whose tokens are edited. */
const ETHER = { name: 'My Ethereum', code: 'ETH' }

/** A token the app ships with, which the search finds and a tap turns on. */
const ONE_INCH = { code: '1INCH', name: '1inch' }

/** Uniswap's contract, which the app ships with too, so it is refused as a custom token. */
const UNI_CONTRACT = '0x1f9840a85d5af5bf1d1762f925bdaddc4201f984'
/** Mog Coin's contract, which the app does not ship with. */
const MOG_CONTRACT = '0xaaeE1A9723aaDB7afA2810263653A34bA2C21C7a'
const MOG_CODE = 'MOG'

/** The tokens' rows on the wallet list, which carry their wallet's name. */
const ONE_INCH_ROW = { name: ETHER.name, code: ONE_INCH.code }
const MOG_ROW = { name: ETHER.name, code: MOG_CODE }

const ADD_CUSTOM = 'Add Custom'
const INVALID_TOKEN = 'Please enter valid token information and try again'
const BUILTIN_TOKEN = 'The entered token already exists as a built-in token UNI'

/**
 * How long the wallets may take to list after a sign-in: the app downloads
 * the account's stores from the stack before it loads them.
 */
const WALLETS_WAIT_MS = 120000
/**
 * How long the Add Token scene may take to fill in a token from its contract.
 * The app asks Ethereum's own public servers, which no stack runs, for the
 * contract's name, symbol and decimals. The Maestro flow gave it 15 s.
 */
const LOOKUP_WAIT_MS = 30000

/**
 * Case: C000045.
 *
 * Ported from maestro/07-wallets/C000045-add-edit-tokens.yaml (C000045,
 * "Add/Edit tokens"). That flow made an account in the app and imported a
 * tester seed whose Ethereum address holds MOG; it then read the MOG balance
 * (348,083) after a new login. A world's wallets are empty, so this edits the
 * tokens of the world's own Ethereum wallet and states no balance.
 */
export default defineHarness({
  id: 'wallets/tokens/addAndEdit',
  title:
    'A built-in token is turned on past the first-token warning, a custom token is added by its contract, and a new login keeps both',
  kind: 'e2e',
  covers: [
    'src/components/scenes/ManageTokensScene.tsx',
    'src/components/scenes/EditTokenScene.tsx',
    'src/components/themed/ManageTokensRow.tsx',
    'src/components/modals/ConfirmContinueModal.tsx',
    'src/components/modals/WalletListMenuModal.tsx',
    'src/actions/TokenTermsActions.tsx',
    'src/actions/WalletListMenuActions.tsx',
    'src/util/tokenSearch.ts',
    'e2e/rigs/tokens.ts',
    'e2e/rigs/walletMenu.ts',
    'e2e/rigs/relogin.ts'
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
  world: 'fixture',
  fixtures: ['hello'],
  apps: ['edge-ios', 'edge-android'],
  minutes: 9,
  scenarios: {
    async builtinAndCustom(ctx) {
      const device = ctx.device('phone')
      const account = ctx.account('user')
      const save = buttonNamed(ctx, 'Save', 'phone')
      const ok = buttonNamed(ctx, 'OK', 'phone')
      const addCustom = buttonNamed(ctx, ADD_CUSTOM, 'phone')

      await launchCleared(ctx, 'phone')
      await signInWithPassword(ctx, account, 'phone')
      await dismissModals(ctx, 'phone')
      await openAssets(ctx, 'phone')
      await waitForRows(ctx, { listed: [ETHER] }, 'phone', {
        waitMs: WALLETS_WAIT_MS
      })

      await openManageTokens(ctx, ETHER, 'phone')
      await ctx.checkpoint('manage-tokens', {
        on: 'phone',
        expect: [
          { text: ETHER.name },
          { text: MANAGE_TOKENS_TEXT },
          { text: 'Search Tokens' },
          { text: ADD_CUSTOM }
        ]
      })

      // The search finds a built-in token, and the account's first token on
      // the chain is turned on only past the warning:
      await searchTokens(ctx, ONE_INCH.code, 'phone')
      await tapFirm(device, tokenRow(ONE_INCH.code, ONE_INCH.name))
      await ctx.checkpoint('first-token-warning', {
        on: 'phone',
        expect: [
          { text: tokenTermsTitle(ETHER.code) },
          {
            text: 'ETH is required to pay the mining fees when sending tokens'
          },
          { text: 'Please confirm your understanding below:' },
          { text: 'I understand and agree to the terms' }
        ]
      })
      await agreeToTokenTerms(ctx, ETHER.code, 'phone')
      await clearTokenSearch(ctx, 'phone')

      // The Add Token scene, which refuses to save nothing:
      await tapFirm(device, addCustom)
      await ctx.checkpoint('add-token', {
        on: 'phone',
        expect: [
          { text: 'Add Token' },
          { text: 'Contract Address' },
          { text: 'Token Code' },
          { text: 'Token Name' },
          { text: 'Number of Decimal Places' }
        ]
      })
      await tapFirm(device, save)
      await ctx.checkpoint('empty-token-refused', {
        on: 'phone',
        expect: [{ text: INVALID_TOKEN }]
      })
      await tapFirm(device, ok)
      await waitGone(ctx, { text: INVALID_TOKEN }, 'phone')

      // A contract fills in the other fields, and a built-in token's is
      // refused as a custom one:
      await typeContractAddress(ctx, UNI_CONTRACT, 'phone')
      await waitForTokenForm(
        ctx,
        { currencyCode: 'UNI', displayName: 'Uniswap', decimals: '18' },
        'phone',
        { waitMs: LOOKUP_WAIT_MS }
      )
      await ctx.checkpoint('contract-looked-up', { on: 'phone' })
      await tapFirm(device, save)
      await ctx.checkpoint('built-in-token-refused', {
        on: 'phone',
        expect: [{ text: BUILTIN_TOKEN }]
      })
      await tapFirm(device, ok)
      await waitGone(ctx, { text: BUILTIN_TOKEN }, 'phone')

      // A new Add Token scene, for a contract the app does not ship with.
      // The Maestro flow emptied the field with its clear icon, which has no
      // id of its own:
      await goBack(ctx, 'phone')
      await tapFirm(device, addCustom)
      await typeContractAddress(ctx, MOG_CONTRACT, 'phone')
      const mog = await waitForTokenForm(
        ctx,
        { currencyCode: MOG_CODE },
        'phone',
        { waitMs: LOOKUP_WAIT_MS }
      )
      if (mog.displayName === '') {
        throw new CheckpointFailure(
          `The Add Token scene filled in the code ${MOG_CODE} with no token name`
        )
      }
      await tapFirm(device, save)

      // Back on Add / Edit Tokens, which alone has Add Custom. Its own Save
      // keeps the built-in token; the custom one was saved as it was added:
      await device.assertVisible({ ...addCustom, timeout: ELEMENT_TIMEOUT_MS })
      await saveTokens(ctx, 'phone')
      await waitForRows(
        ctx,
        { listed: [ETHER, ONE_INCH_ROW, MOG_ROW] },
        'phone'
      )
      await ctx.checkpoint('tokens-listed', {
        on: 'phone',
        expect: [
          namedRow(ONE_INCH_ROW.name, ONE_INCH_ROW.code),
          namedRow(MOG_ROW.name, MOG_ROW.code)
        ]
      })

      // A new login reads the tokens from storage again:
      await logoutAndBack(ctx, account, 'phone')
      await openAssets(ctx, 'phone')
      await waitForRows(
        ctx,
        { listed: [ETHER, ONE_INCH_ROW, MOG_ROW] },
        'phone',
        { waitMs: WALLETS_WAIT_MS }
      )
      await ctx.checkpoint('kept-by-a-new-login', {
        on: 'phone',
        expect: [
          namedRow(ONE_INCH_ROW.name, ONE_INCH_ROW.code),
          namedRow(MOG_ROW.name, MOG_ROW.code)
        ]
      })

      // The custom token opens as a wallet of its own. It holds nothing, so
      // no balance is read:
      await openWallet(ctx, MOG_ROW, 'phone')
      await ctx.checkpoint('custom-token-wallet', { on: 'phone' })
    }
  }
})
