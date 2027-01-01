/** What an account and its wallets keep, and which of it other devices see. */
import { asArray, asBoolean, asObject, asString } from 'cleaners'

import { EXIT } from '../../../src/cli/client/exitCodes'
import type { Group } from '../groups'
import { sameNames } from '../inventory'

const USDC = 'a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
const USDT = 'dac17f958d2ee523a2206206994597c13d831ec7'

const STORE = 'cliStack'
/** Text that quoting or a wrong encoding would change. */
const VALUE = '{"text":"caf\u00e9 \u2713 \\"quoted\\"","n":1}'

/** The core uploads no deletion, so other devices keep the item. */
const DELETE_BUG = 'https://github.com/EdgeApp/edge-core-js/issues/769'

/**
 * How many syncs may pass before a change is there: two, since the first can
 * come before the core has saved it. The core also syncs by itself, every 30
 * seconds on each device. On a slow computer two looks can last longer than
 * that, so one change may come without the command. The proof is that every
 * change of the group comes within two looks.
 */
const SYNC_LOOKS = 2
/** A few more, for a change that a filed bug says never comes. */
const BUG_LOOKS = 4

const asWallet = asObject({ walletId: asString, fiatCurrencyCode: asString })
const asTokens = asObject({ enabledTokenIds: asArray(asString) })
/** In order, so that the same items always read the same. */
const asItemIds = asObject({
  itemIds: (raw: unknown) => asArray(asString)(raw).sort()
})
const asStoreIds = asObject({ storeIds: asArray(asString) })
const asLocalSettings = asObject({
  spamFilterOn: asBoolean,
  trusted: asBoolean
})

export const group: Group = {
  name: 'walletData',
  engines: 2,
  proves: [
    'change-enabled-token-ids',
    'delete-item',
    'delete-store',
    'get-item',
    'list-item-ids',
    'list-store-ids',
    'local-settings',
    'set-fiat-currency-code',
    'set-item',
    'sync',
    'wallet-sync',
    'wallet-tokens'
  ],
  refuses: {},

  async run(ctx) {
    const { equal, refused, poll, knownBug, accounts } = ctx
    const one = ctx.device('one')
    const two = ctx.device('two')
    const account = await accounts.make(one)
    const { walletId } = await one.read(
      ['create-currency-wallet', '--wallet-type=wallet:ethereum'],
      asWallet
    )
    await accounts.signIn(two, account)
    await two.ok(['wait-for-all-wallets'])
    const wallet = `--wallet-id=${walletId}`

    /** Syncs both devices until the second one's answer is as it must be. */
    const reaches = async <T>(
      label: string,
      syncArgs: string[],
      args: string[],
      asAnswer: (raw: unknown) => T,
      isRight: (seen: T) => boolean,
      looks: number = SYNC_LOOKS
    ): Promise<void> => {
      await poll(
        label,
        async () => {
          await one.ok(syncArgs)
          await two.ok(syncArgs)
          return await two.read(args, asAnswer)
        },
        seen => (isRight(seen) ? seen : undefined),
        { looks }
      )
    }

    // The wallet's own settings:
    const tokensReach = async (
      label: string,
      tokenIds: string[]
    ): Promise<void> => {
      await reaches(
        label,
        ['wallet-sync', wallet],
        ['wallet-tokens', wallet],
        asTokens,
        seen => sameNames(seen.enabledTokenIds, tokenIds)
      )
    }
    equal(
      'A new wallet has no tokens on',
      await two.read(['wallet-tokens', wallet], asTokens),
      { enabledTokenIds: [] }
    )
    await one.ok([
      'change-enabled-token-ids',
      wallet,
      `--token-ids=${USDC},${USDT}`
    ])
    await tokensReach('The other device sees both tokens', [USDC, USDT])
    await one.ok(['change-enabled-token-ids', wallet, `--remove=${USDC}`])
    await tokensReach('The other device sees one turned off', [USDT])

    await one.ok(['set-fiat-currency-code', wallet, '--fiat-currency-code=EUR'])
    await reaches(
      'The other device sees the wallet’s fiat currency',
      ['wallet-sync', wallet],
      ['wallet-info', wallet],
      asWallet,
      seen => seen.fiatCurrencyCode === 'iso:EUR'
    )

    // The account's data store:
    const store = `--store-id=${STORE}`
    const itemsReach = async (
      label: string,
      itemIds: string[],
      looks?: number
    ): Promise<void> => {
      await reaches(
        label,
        ['sync'],
        ['list-item-ids', store],
        asItemIds,
        seen => sameNames(seen.itemIds, itemIds),
        looks
      )
    }
    await one.ok(['set-item', store, '--item-id=first', `--value=${VALUE}`])
    await one.ok(['set-item', store, '--item-id=second', '--value=2'])
    await itemsReach('The other device lists both items', ['first', 'second'])
    equal(
      'It reads the item as it was written',
      await two.read(
        ['get-item', store, '--item-id=first'],
        asObject({ value: asString })
      ),
      { value: VALUE }
    )
    const hasStore = ({ storeIds }: ReturnType<typeof asStoreIds>): boolean =>
      storeIds.includes(STORE)
    equal(
      'It lists the store',
      hasStore(await two.read(['list-store-ids'], asStoreIds)),
      true
    )
    await one.ok(['delete-item', store, '--item-id=first'])
    equal(
      'A deleted item is gone',
      await one.read(['list-item-ids', store], asItemIds),
      { itemIds: ['second'] }
    )
    refused(
      'Reading it is refused',
      await one.run(['get-item', store, '--item-id=first']),
      'NOT_FOUND',
      EXIT.NOT_FOUND
    )
    // Syncs work after the delete, so the known bug is the delete's own:
    await one.ok(['set-item', store, '--item-id=second', '--value=3'])
    await reaches(
      'The other device reads an item written again',
      ['sync'],
      ['get-item', store, '--item-id=second'],
      asObject({ value: asString }),
      seen => seen.value === '3'
    )
    await knownBug(
      DELETE_BUG,
      'the CLI answered: {"itemIds":["first","second"]}',
      async () => {
        await itemsReach(
          'A deleted item is gone elsewhere',
          ['second'],
          BUG_LOOKS
        )
      }
    )
    await one.ok(['delete-store', store])
    equal(
      'A deleted store is gone',
      hasStore(await one.read(['list-store-ids'], asStoreIds)),
      false
    )

    // Settings that stay on their device:
    const localSettings = async (
      device: typeof one
    ): Promise<ReturnType<typeof asLocalSettings>> =>
      await device.read(['local-settings'], asLocalSettings)
    equal('The spam filter is on at first', await localSettings(one), {
      spamFilterOn: true,
      trusted: true
    })
    await one.ok(['local-settings', '--spam-filter-on=false'])
    await one.ok(['sync'])
    await two.ok(['sync'])
    equal('Turned off, it stays on elsewhere', await localSettings(two), {
      spamFilterOn: true,
      trusted: true
    })
    await one.stopEngine()
    await accounts.signIn(one, account)
    equal('It is still off after an engine restart', await localSettings(one), {
      spamFilterOn: false,
      trusted: true
    })
  }
}
