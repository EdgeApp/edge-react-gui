import type { EdgeE2eContext, WalletRequester } from '../../../core/context'
import type { HierarchyNode } from '../../../core/device'
import { defineHarness } from '../../../core/e2eSpec'
import { cliRequirePlugins } from '../../../rigs/edgeCli'
import { makeLap } from '../../../rigs/lap'
import { launchCleared } from '../../../rigs/launch'
import { signInWithPassword } from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { openAssets } from '../../../rigs/navigation'
import { tapFirm, whole } from '../../../rigs/tap'
import { walletRowId } from '../../../rigs/walletList'
import { literal } from '../../../rigs/walletMenu'
import {
  allowSpending,
  cancelConfirmation,
  CLI_NAME,
  cliMakeWallet,
  cliRequestShare,
  cliSharedWallet,
  cliWaitForShare,
  closeSheet,
  closeWithOk,
  CONFIRM_TITLE,
  type MadeWallet,
  MODE_TITLE,
  NICKNAME_TITLE,
  openShareLink,
  PHONE_NAME,
  requireShared,
  SELECT_TITLE,
  SHARED_TITLE,
  slideToShare,
  SPEND,
  typeNickname
} from '../../../rigs/walletShare'
import {
  addStorageWallet,
  confirmStorage,
  CONNECT_TITLE,
  CREATED_LATER,
  createStorageWallet,
  FULL_ACCESS,
  NEW_WALLET,
  NO_ANSWER,
  quotedTexts,
  requireNothingShared,
  STORAGE_WARNING,
  storageRow,
  TRY_AGAIN,
  typeStorageName,
  VAULT_TEXTS,
  VAULT_TYPE,
  waitForNoAnswer,
  waitForPicker,
  waitForStorage
} from '../../../rigs/walletShareTyped'

const BITCOIN = { name: 'Shared Bitcoin', code: 'BTC' }
const ETHEREUM = { name: 'Shared Ether', code: 'ETH' }
/** The name the app gives the first Ethereum wallet it makes. */
const NEW_ETHEREUM = { name: 'My Ether', code: 'ETH' }
const CREATE_ETHEREUM = 'Create a new Ethereum wallet'
const CREATE_MS = 120000

const WORK_VAULT = 'Work vault'
const HOME_VAULT = 'Home vault'
const SPARE_VAULT = 'Spare vault'
/** What the first app writes in the vault it is given. */
const NOTE = { path: 'note.txt', text: 'written by the first app' }

/** A type that no app has ever used. */
const UNKNOWN_TYPE = 'paper-notes'

/** Makes the phone's account, with these wallets, and signs the phone in. */
async function signIn(
  ctx: EdgeE2eContext,
  wallets: Array<{ pluginId: string; name: string; code: string }> = []
): Promise<MadeWallet[]> {
  if (wallets.length > 0)
    await cliRequirePlugins(
      ctx,
      wallets.map(({ pluginId }) => pluginId)
    )
  const { password, username } = await ctx.freshAccount()
  const made: MadeWallet[] = []
  for (const { code, name, pluginId } of wallets)
    made.push(await cliMakeWallet(ctx, pluginId, { code, name }))
  // The CLI is signed in to the account made last, which is its own:
  await ctx.freshAccount()
  await launchCleared(ctx, 'phone')
  await signInWithPassword(ctx, { username, password }, 'phone')
  await dismissModals(ctx, 'phone')
  await openAssets(ctx, 'phone')
  return made
}

/** Another app asks for vaults, and the phone opens its link. */
async function askForVaults(
  ctx: EdgeE2eContext,
  isFirst: boolean
): Promise<WalletRequester> {
  const requester = await ctx.walletRequester({
    displayName: CLI_NAME,
    walletType: VAULT_TYPE
  })
  const landing = isFirst ? NICKNAME_TITLE : CONNECT_TITLE
  await openShareLink(ctx, requester, landing, 'phone')
  if (isFirst) await typeNickname(ctx, 'phone')
  await waitForPicker(ctx, VAULT_TEXTS.select, 'phone')
  return requester
}

/** Slides, and closes the result once the app that asked has these vaults. */
async function shareVaults(
  ctx: EdgeE2eContext,
  requester: WalletRequester,
  names: string[]
): ReturnType<typeof waitForStorage> {
  await slideToShare(ctx, 'phone')
  const wallets = await waitForStorage(requester, VAULT_TYPE, names)
  await closeWithOk(ctx, SHARED_TITLE, 'phone')
  return wallets
}

/** A currency wallet's row in the picker. */
const currencyRow = (wallet: {
  name: string
  code: string
}): { id: string } => ({
  id: literal(`walletShareSelectRow_${wallet.name}_${wallet.code}`)
})

/** The wallet list's rows, by their ids. */
async function walletRows(ctx: EdgeE2eContext): Promise<string[]> {
  const out = new Set<string>()
  const walk = ({ children = [], id = '' }: HierarchyNode): void => {
    if (/^walletListRow\.[^.]+\.[^.]+$/.test(id)) out.add(id)
    for (const child of children) walk(child)
  }
  walk(await ctx.device('phone').hierarchy())
  return [...out].sort()
}

export default defineHarness({
  id: 'wallets/share/typedRequest',
  title: 'The phone answers requests that name one type of wallet',
  kind: 'e2e',
  covers: [
    'src/actions/WalletShareActions.tsx',
    'src/actions/DeepLinkingActions.tsx',
    'src/util/DeepLinkParser.ts',
    'src/util/storageWallets.ts',
    'src/cli/engine/routes/walletShare.ts',
    'src/components/common/AnimatedHeight.tsx',
    'src/components/modals/AirshipFullScreenSpinner.tsx',
    'src/components/modals/StorageShareSelectModal.tsx',
    'src/components/modals/WalletShareConfirmModal.tsx',
    'src/components/modals/WalletShareConnectModal.tsx',
    'src/components/modals/WalletShareReceivedModal.tsx',
    'src/components/modals/WalletShareSelectModal.tsx',
    'src/components/rows/ShareWalletList.tsx',
    'src/components/rows/WalletShareSelectRow.tsx',
    'src/components/rows/WalletShareSummaryRow.tsx',
    'e2e/rigs/walletShare.ts',
    'e2e/rigs/walletShareTyped.ts',
    'e2e/runner/walletRequester.ts'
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
  world: 'fresh',
  cli: true,
  apps: ['edge-ios', 'edge-android'],
  minutes: {
    create: 4,
    secondApp: 6,
    cancelled: 5,
    unknownType: 5,
    currency: 6,
    noAnswer: 4
  },
  scenarios: {
    async create(ctx) {
      const lap = makeLap(ctx)
      await signIn(ctx)
      lap('signed in')

      const requester = await askForVaults(ctx, true)
      await typeStorageName(ctx, VAULT_TEXTS, WORK_VAULT, 'phone')
      await ctx.recordScreen('phone', 'vault-motion', async () => {
        await addStorageWallet(ctx, WORK_VAULT, 'phone')
      })
      await ctx.checkpoint('new-vault', {
        on: 'phone',
        expect: [
          storageRow(WORK_VAULT),
          { text: whole(NEW_WALLET) },
          { text: CREATED_LATER },
          { text: VAULT_TEXTS.create }
        ]
      })
      await confirmStorage(ctx, 'phone')
      await ctx.checkpoint('vault-warning', {
        on: 'phone',
        expect: [
          { text: CONFIRM_TITLE },
          { text: WORK_VAULT },
          { text: FULL_ACCESS },
          { text: STORAGE_WARNING }
        ]
      })
      requireNothingShared(requester)
      await slideToShare(ctx, 'phone')
      const [vault] = await waitForStorage(requester, VAULT_TYPE, [WORK_VAULT])
      const device = ctx.device('phone')
      await device.assertVisible({ text: SHARED_TITLE, timeout: 15000 })
      await device.waitForAnimationToEnd({})
      await ctx.checkpoint('vault-result', {
        on: 'phone',
        expect: [
          { text: SHARED_TITLE },
          { text: WORK_VAULT },
          { text: FULL_ACCESS }
        ]
      })
      await closeWithOk(ctx, SHARED_TITLE, 'phone')
      lap('shared a vault')

      await vault.writeFile(NOTE.path, NOTE.text)
      requireShared(
        'the file in the vault',
        await vault.readFile(NOTE.path),
        NOTE.text
      )
    },

    async secondApp(ctx) {
      const lap = makeLap(ctx)
      await signIn(ctx)
      const first = await askForVaults(ctx, true)
      await createStorageWallet(ctx, VAULT_TEXTS, WORK_VAULT, 'phone')
      await confirmStorage(ctx, 'phone')
      const [vault] = await shareVaults(ctx, first, [WORK_VAULT])
      await vault.writeFile(NOTE.path, NOTE.text)
      lap('the first app has a vault')

      const second = await askForVaults(ctx, false)
      await createStorageWallet(ctx, VAULT_TEXTS, HOME_VAULT, 'phone')
      await confirmStorage(ctx, 'phone')
      await shareVaults(ctx, second, [HOME_VAULT])
      lap('the second app has another')

      const third = await askForVaults(ctx, false)
      await createStorageWallet(ctx, VAULT_TEXTS, SPARE_VAULT, 'phone')
      await ctx.checkpoint('vault-picker', {
        on: 'phone',
        expect: [
          storageRow(WORK_VAULT),
          storageRow(HOME_VAULT),
          storageRow(SPARE_VAULT),
          { text: VAULT_TEXTS.create }
        ]
      })
      // The new one is chosen, and the others are not:
      for (const name of [SPARE_VAULT, WORK_VAULT, HOME_VAULT])
        await tapFirm(ctx.device('phone'), storageRow(name))
      await confirmStorage(ctx, 'phone')
      const both = await shareVaults(ctx, third, [WORK_VAULT, HOME_VAULT])
      const work = both.find(({ name }) => name === WORK_VAULT)
      requireShared(
        'the file the third app reads',
        await work?.readFile(NOTE.path),
        NOTE.text
      )
      // The apps before got nothing more than they were given:
      requireShared('what the first app has', first.received()?.length, 1)
      requireShared('what the second app has', second.received()?.length, 1)
    },

    async cancelled(ctx) {
      await signIn(ctx)
      const first = await askForVaults(ctx, true)
      await createStorageWallet(ctx, VAULT_TEXTS, WORK_VAULT, 'phone')
      await confirmStorage(ctx, 'phone')
      await cancelConfirmation(ctx, 'phone')

      await askForVaults(ctx, false)
      await ctx.checkpoint('no-vault', {
        on: 'phone',
        expect: [
          { text: VAULT_TEXTS.create },
          { ...storageRow(WORK_VAULT), absent: true }
        ]
      })
      await closeSheet(ctx, { text: VAULT_TEXTS.select }, 'phone')
      requireNothingShared(first)
    },

    async unknownType(ctx) {
      await signIn(ctx, [{ pluginId: 'ethereum', ...ETHEREUM }])
      const before = await walletRows(ctx)
      requireShared("the phone's wallets", before, [
        walletRowId(ETHEREUM.name, ETHEREUM.code)
      ])

      const texts = quotedTexts(UNKNOWN_TYPE)
      const share = await cliRequestShare(ctx, UNKNOWN_TYPE)
      await openShareLink(ctx, share, NICKNAME_TITLE, 'phone')
      await typeNickname(ctx, 'phone')
      await waitForPicker(ctx, texts.select, 'phone')
      await createStorageWallet(ctx, texts, 'My notes', 'phone')
      await ctx.checkpoint('unknown-type', {
        on: 'phone',
        expect: [
          { text: literal(texts.select) },
          storageRow('My notes'),
          { text: literal(texts.create) },
          { ...currencyRow(ETHEREUM), absent: true }
        ]
      })
      await confirmStorage(ctx, 'phone')
      await ctx.checkpoint('unknown-type-warning', {
        on: 'phone',
        expect: [
          { text: `"${UNKNOWN_TYPE}"` },
          { text: FULL_ACCESS },
          { text: STORAGE_WARNING }
        ]
      })
      await slideToShare(ctx, 'phone')
      const received = await cliWaitForShare(ctx, share)
      requireShared('what edge-cli received', received.length, 1)
      await closeWithOk(ctx, SHARED_TITLE, 'phone')
      requireShared("the phone's wallets", await walletRows(ctx), before)
    },

    async currency(ctx) {
      await signIn(ctx, [
        { pluginId: 'bitcoin', ...BITCOIN },
        { pluginId: 'ethereum', ...ETHEREUM }
      ])
      const device = ctx.device('phone')

      const share = await cliRequestShare(ctx, 'wallet:ethereum')
      await openShareLink(ctx, share, NICKNAME_TITLE, 'phone')
      await typeNickname(ctx, 'phone')
      await waitForPicker(ctx, SELECT_TITLE, 'phone')
      await ctx.checkpoint('ethereum-only', {
        on: 'phone',
        expect: [
          currencyRow(ETHEREUM),
          { text: CREATE_ETHEREUM },
          { ...currencyRow(BITCOIN), absent: true }
        ]
      })
      await ctx.recordScreen('phone', 'currency-motion', async () => {
        await tapFirm(device, { text: CREATE_ETHEREUM })
        await device.assertVisible({
          ...currencyRow(NEW_ETHEREUM),
          timeout: CREATE_MS
        })
        await device.waitForAnimationToEnd({})
      })
      await ctx.checkpoint('new-ethereum', {
        on: 'phone',
        expect: [
          currencyRow(ETHEREUM),
          currencyRow(NEW_ETHEREUM),
          { text: CREATE_ETHEREUM }
        ]
      })
      // The new wallet is chosen already:
      await tapFirm(device, { text: whole('Next') })
      await device.assertVisible({ text: MODE_TITLE, timeout: 15000 })
      await device.waitForAnimationToEnd({})
      await allowSpending(ctx, [NEW_ETHEREUM], 'phone')
      await ctx.checkpoint('ethereum-confirm', {
        on: 'phone',
        expect: [{ text: NEW_ETHEREUM.name }, { text: SPEND }]
      })
      await slideToShare(ctx, 'phone')
      const received = await cliWaitForShare(ctx, share)
      requireShared('what edge-cli received', received.length, 1)
      const { canSign, sharedFrom } = await cliSharedWallet(ctx, received[0])
      requireShared(
        "edge-cli's new Ethereum wallet",
        { canSign, sharedFrom },
        { canSign: true, sharedFrom: [{ name: PHONE_NAME, mode: 'spend' }] }
      )
      await closeWithOk(ctx, SHARED_TITLE, 'phone')
      await ctx.checkpoint('phone-wallets', {
        on: 'phone',
        expect: [BITCOIN, ETHEREUM, NEW_ETHEREUM].map(({ code, name }) => ({
          id: walletRowId(name, code)
        }))
      })
    },

    async noAnswer(ctx) {
      await signIn(ctx)
      const requester = await ctx.walletRequester({
        displayName: CLI_NAME,
        holdAnswers: true,
        walletType: VAULT_TYPE
      })
      await openShareLink(ctx, requester, NICKNAME_TITLE, 'phone')
      await typeNickname(ctx, 'phone')
      await ctx.recordScreen('phone', 'connect-motion', async () => {
        await waitForNoAnswer(ctx, 'phone')
        requester.answer()
        await tapFirm(ctx.device('phone'), { text: TRY_AGAIN })
        await waitForPicker(ctx, VAULT_TEXTS.select, 'phone')
      })
      await closeSheet(ctx, { text: VAULT_TEXTS.select }, 'phone')
      requireNothingShared(requester)

      // Once more, to look at the message while nobody answers:
      const silent = await ctx.walletRequester({
        displayName: CLI_NAME,
        holdAnswers: true,
        walletType: VAULT_TYPE
      })
      await openShareLink(ctx, silent, CONNECT_TITLE, 'phone')
      await waitForNoAnswer(ctx, 'phone')
      await ctx.checkpoint('no-answer', {
        on: 'phone',
        expect: [
          { text: CONNECT_TITLE },
          { text: NO_ANSWER },
          { text: TRY_AGAIN }
        ]
      })
      await closeSheet(ctx, { text: CONNECT_TITLE }, 'phone')
    }
  }
})
