/** Wallets made, changed, exported and imported, across devices. */
import {
  asArray,
  asBoolean,
  asEither,
  asNumber,
  asObject,
  asString,
  asUnknown,
  asValue
} from 'cleaners'
import path from 'path'

import { asWalletId } from '../answers'
import type { Device } from '../device'
import type { Group } from '../groups'

const BITCOIN = 'wallet:bitcoin'
const ETHEREUM = 'wallet:ethereum'

/**
 * `account.sync` takes another device's changes without reading them again, so
 * its wallet states stay old until the next sign-in.
 */
const SYNC_BUG = 'https://github.com/EdgeApp/edge-core-js/issues/768'

const asWallet = asObject({
  walletId: asString,
  type: asString,
  name: asEither(asString, asValue(null)),
  paused: asBoolean
})
const asWallets = asObject({ currencyWallets: asArray(asWallet) })
const asBatch = asObject({
  results: asArray(asObject({ ok: asValue(true), wallet: asWallet }))
})
const asKeyInfo = asObject({
  id: asString,
  type: asString,
  archived: asBoolean
})
const asAddresses = asObject({
  addresses: asArray(
    asObject({ addressType: asString, publicAddress: asString })
  )
})
const asKey = asObject({ key: asString })
const asRawKeys = asObject(asUnknown)
const asDump = asObject({ walletId: asString, walletType: asString })
const asPrefs = asObject({
  key: asString,
  prefs: asEither(
    asObject({
      isExportCsv: asBoolean,
      isExportQbo: asBoolean,
      isExportBitwave: asBoolean
    }),
    asValue(null)
  )
})

const inWallet = (command: string, walletId: string): string[] => [
  command,
  `--wallet-id=${walletId}`
]

/** The wallet's receive addresses, without their balances. */
async function addressesOf(device: Device, walletId: string): Promise<unknown> {
  const { addresses } = await device.read(
    inWallet('get-addresses', walletId),
    asAddresses
  )
  if (addresses.length === 0) throw new Error('get-addresses answered none')
  return addresses
}

export const group: Group = {
  name: 'wallets',
  engines: 2,
  proves: [
    'all-keys',
    'balance-map',
    'change-paused',
    'change-wallet-states',
    'create-currency-wallet',
    'create-currency-wallets',
    'create-wallet',
    'currency-wallets',
    'dump-data',
    'export-prefs',
    'get-addresses',
    'get-display-private-key',
    'get-display-public-key',
    'get-num-transactions',
    'get-raw-private-key',
    'get-raw-public-key',
    'get-transactions',
    'get-wallet-info',
    'list-splittable-wallet-types',
    'rename-wallet',
    'resync-blockchain',
    'wait-for-all-wallets',
    'wallet-info'
  ],
  refuses: {},

  async run(ctx) {
    const { check, equal, poll, knownBug, accounts, secrets } = ctx
    const one = ctx.device('one')
    const two = ctx.device('two')
    const account = await accounts.make(one)

    // Made one by one, and as a batch:
    const create = async (type: string, name: string): Promise<string> => {
      const wallet = await one.read(
        ['create-currency-wallet', `--wallet-type=${type}`, `--name=${name}`],
        asWallet
      )
      equal(
        `${name} is made as asked`,
        [wallet.type, wallet.name],
        [type, name]
      )
      return wallet.walletId
    }
    const bitcoin = await create(BITCOIN, 'First bitcoin')
    const ethereum = await create(ETHEREUM, 'First ethereum')
    const wanted = [
      { walletType: BITCOIN, name: 'Second bitcoin' },
      { walletType: ETHEREUM, name: 'Second ethereum' }
    ]
    const { results } = await one.read(
      ['create-currency-wallets', '--create-wallets=@env'],
      asBatch,
      { env: { EDGE_CLI_CREATE_WALLETS: JSON.stringify(wanted) } }
    )
    equal(
      'The batch makes each wallet as asked',
      results.map(({ wallet: { type, name } }) => ({ walletType: type, name })),
      wanted
    )
    const ids = [
      bitcoin,
      ethereum,
      ...results.map(({ wallet }) => wallet.walletId)
    ]
    const second = ids[2]
    equal('Each has an id of its own', new Set(ids).size, ids.length)

    // The same on another device:
    await accounts.signIn(two, account)
    const { unloadedWallets } = await two.read(
      ['wait-for-all-wallets'],
      asObject({ unloadedWallets: asArray(asUnknown) })
    )
    equal('Every wallet loads on a second device', unloadedWallets, [])
    const { currencyWallets } = await two.read(['currency-wallets'], asWallets)
    equal(
      'It lists the same wallets',
      currencyWallets.map(wallet => wallet.walletId).sort(),
      [...ids].sort()
    )
    for (const id of ids) {
      equal(
        'It has the same addresses',
        await addressesOf(two, id),
        await addressesOf(one, id)
      )
    }
    for (const id of [bitcoin, ethereum]) {
      const display = inWallet('get-display-public-key', id)
      const { key } = await one.read(display, asKey)
      check('get-display-public-key answers a key', key !== '')
      equal(
        'get-display-public-key answers the same on both devices',
        await two.read(display, asKey),
        { key }
      )
      const raw = inWallet('get-raw-public-key', id)
      const keys = await one.read(raw, asRawKeys)
      check('get-raw-public-key answers a key', Object.keys(keys).length > 0)
      equal(
        'get-raw-public-key answers the same on both devices',
        await two.read(raw, asRawKeys),
        keys
      )
    }

    // An empty wallet:
    for (const [id, currencyCode] of [
      [bitcoin, 'BTC'],
      [ethereum, 'ETH']
    ]) {
      const { balances } = await one.read(
        inWallet('balance-map', id),
        asObject({
          balances: asArray(
            asObject({
              tokenId: asEither(asString, asValue(null)),
              currencyCode: asString,
              nativeAmount: asString
            })
          )
        })
      )
      equal(`A new ${currencyCode} wallet holds nothing`, balances, [
        { tokenId: null, currencyCode, nativeAmount: '0' }
      ])
      equal(
        `A new ${currencyCode} wallet has no transactions`,
        await one.read(
          inWallet('get-transactions', id),
          asObject({ transactions: asArray(asUnknown), total: asNumber })
        ),
        { transactions: [], total: 0 }
      )
      equal(
        `A new ${currencyCode} wallet counts none`,
        await one.read(
          inWallet('get-num-transactions', id),
          asObject({ numTransactions: asNumber })
        ),
        { numTransactions: 0 }
      )
    }

    // Changes that reach the other device:
    const walletChange = async <T>(
      label: string,
      args: string[],
      asAnswer: (raw: unknown) => T,
      find: (seen: T) => boolean
    ): Promise<void> => {
      await poll(
        label,
        async () => {
          await one.ok(inWallet('wallet-sync', bitcoin))
          await two.ok(inWallet('wallet-sync', bitcoin))
          return await two.read(args, asAnswer)
        },
        seen => (find(seen) ? seen : undefined)
      )
    }

    await one.ok([...inWallet('rename-wallet', bitcoin), '--name=Renamed'])
    await walletChange(
      'The other device sees the new name',
      inWallet('wallet-info', bitcoin),
      asWallet,
      wallet => wallet.name === 'Renamed'
    )

    equal(
      'No export preferences are saved at first',
      await two.read(inWallet('export-prefs', bitcoin), asPrefs),
      { key: 'BTC', prefs: null }
    )
    await one.ok([
      ...inWallet('get-transactions', bitcoin),
      '--export-format=csv',
      `--out=${path.join(one.home, 'export.csv')}`,
      '--save-export-prefs'
    ])
    await walletChange(
      'The other device sees the export preferences',
      inWallet('export-prefs', bitcoin),
      asPrefs,
      ({ prefs }) =>
        prefs?.isExportCsv === true &&
        !prefs.isExportQbo &&
        !prefs.isExportBitwave
    )

    const setArchived = async (
      id: string,
      archived: boolean
    ): Promise<void> => {
      await one.ok([
        ...inWallet('change-wallet-states', id),
        `--archived=${String(archived)}`
      ])
      await one.ok(['sync'])
    }
    const listsOnTwo = async (id: string): Promise<boolean> => {
      const { currencyWallets } = await two.read(
        ['currency-wallets'],
        asWallets
      )
      return currencyWallets.some(wallet => wallet.walletId === id)
    }
    // The other device's own timer brings these, since `sync` there does not:
    // see the known bug below.
    const listingReaches = async (
      label: string,
      listed: boolean
    ): Promise<void> => {
      await poll(
        label,
        async () => await listsOnTwo(bitcoin),
        seen => (seen === listed ? true : undefined)
      )
    }
    await setArchived(bitcoin, true)
    await listingReaches('An archived wallet leaves the other device', false)
    const { allKeys } = await two.read(
      ['all-keys'],
      asObject({ allKeys: asArray(asKeyInfo) })
    )
    equal(
      'all-keys still has it, marked archived',
      allKeys
        .filter(info => ids.includes(info.id) && info.archived)
        .map(info => info.id),
      [bitcoin]
    )
    equal(
      'get-wallet-info says so too',
      await two.read(['get-wallet-info', `--id=${bitcoin}`], asKeyInfo),
      { id: bitcoin, type: BITCOIN, archived: true }
    )
    await setArchived(bitcoin, false)
    await listingReaches('A restored wallet is back on the other device', true)

    await knownBug(SYNC_BUG, 'sync shows what another device', async () => {
      // More than once, since the timer may get in before a `sync`:
      for (const archived of [true, false, true]) {
        await setArchived(second, archived)
        await two.ok(['sync'])
        await poll(
          'sync shows what another device archived or restored',
          async () => await listsOnTwo(second),
          listed => (listed === !archived ? true : undefined),
          { timeoutMs: 5000 }
        )
      }
    })

    // What stays on its own device:
    for (const paused of [true, false]) {
      await one.ok([
        ...inWallet('change-paused', ethereum),
        `--paused=${String(paused)}`
      ])
      equal(
        paused ? 'A paused wallet says so' : 'A resumed wallet says so',
        (await one.read(inWallet('wallet-info', ethereum), asWallet)).paused,
        paused
      )
    }
    equal(
      'dump-data is about the wallet asked for',
      await one.read(inWallet('dump-data', ethereum), asDump),
      { walletId: ethereum, walletType: ETHEREUM }
    )
    const { walletTypes } = await one.read(
      inWallet('list-splittable-wallet-types', ethereum),
      asObject({ walletTypes: asArray(asString) })
    )
    check(
      'An ethereum wallet can split into another EVM chain',
      walletTypes.includes('wallet:ethereumclassic'),
      walletTypes
    )
    const before = await addressesOf(one, ethereum)
    await one.ok(inWallet('resync-blockchain', ethereum))
    equal(
      'A resync keeps the addresses',
      await addressesOf(one, ethereum),
      before
    )

    // Its keys, in another account:
    await two.done()
    const three = ctx.device('three')
    await accounts.make(three)
    const exported = async (walletId: string): Promise<string> =>
      (await one.read(inWallet('get-display-private-key', walletId), asKey)).key
    const seed = await exported(bitcoin)
    const [, phrase, privateKey] =
      /^Seed Phrase:\n(.+)\n\nPrivate Key:\n(.+)$/.exec(
        await exported(ethereum)
      ) ?? []
    check(
      'An ethereum export has a seed phrase and a private key',
      phrase != null && privateKey != null,
      'another form'
    )
    // Each alone, since the export was only remembered whole:
    secrets.remember('seed phrase', phrase)
    secrets.remember('private key', privateKey)

    for (const [type, walletId, text] of [
      [BITCOIN, bitcoin, seed],
      [ETHEREUM, ethereum, phrase]
    ]) {
      const addresses = await addressesOf(one, walletId)
      const imported = await three.read(
        [
          'create-currency-wallet',
          `--wallet-type=${type}`,
          '--import-text=@env'
        ],
        asWallet,
        { env: { EDGE_CLI_IMPORT_TEXT: text } }
      )
      equal(
        `A ${type} seed imported elsewhere has the same addresses`,
        await addressesOf(three, imported.walletId),
        addresses
      )

      // Its storage keys name a repo that already exists, so the core has to
      // make new ones:
      const { dataKey, syncKey, ...keys } = await one.read(
        inWallet('get-raw-private-key', walletId),
        asRawKeys
      )
      check(
        `The raw ${type} keys have storage keys`,
        dataKey != null && syncKey != null
      )
      const { walletId: rawId } = await three.read(
        ['create-wallet', `--type=${type}`, '--keys=@env'],
        asWalletId,
        { env: { EDGE_CLI_WALLET_KEYS: JSON.stringify(keys) } }
      )
      await three.ok(['wait-for-all-wallets'])
      equal(
        `Raw ${type} keys used elsewhere have the same addresses`,
        await addressesOf(three, rawId),
        addresses
      )
    }
  }
}
