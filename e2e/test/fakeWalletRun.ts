import {
  type CheckpointOptions,
  type EdgeE2eContext,
  type OneRunKey,
  STANDING_WALLET,
  type StandingWallet
} from '../core/context'
import { CheckpointFailure } from '../core/result'
import { cliAnswer, FRESH_ACCOUNT } from './fakePeer'
import { TEST_SEED } from './seedPhrase'
import { settle } from './settle'

/** The peer's wallets at one moment, as `currency-wallets` answers them. */
export interface FakePeerWallets {
  loaded: Array<{ id: string; name: string; type: string }>
  /** The types of the active wallets it has not loaded. */
  unloaded?: string[]
}

/** A transaction of the peer's wallet, as `get-transactions` lists it. */
export interface FakePeerTx {
  txid: string
  metadata?: { name?: string; category?: string; notes?: string }
}

/** The peer's view of a wallet's transactions at one moment. */
export interface FakePeerTransactions {
  /** What `get-num-transactions` answers. */
  count: number
  /**
   * What `get-transactions` lists, newest first: `--limit=1` answers the
   * first, `--search-string` those whose txid holds it. None by default.
   */
  listed?: FakePeerTx[]
}

export interface WalletRun {
  /** Everything the scenario did, in order: rigs, checkpoints, CLI calls. */
  steps: string[]
  /** Every CLI call's arguments, in order. */
  calls: string[][]
  logs: string[]
  /** What ended the scenario, if it failed. */
  error: unknown
}

export interface WalletRunOptions {
  /** The steps, which the test's stand-ins for the rigs add to as well. */
  steps: string[]
  /** The plugins the CLI has on. */
  plugins: string[]
  peer: () => FakePeerWallets
  /** A wallet's first address, by its id. */
  addressOf?: (walletId: string) => string
  /** Whether a wallet has a Segwit address as well; none has by default. */
  isSegwit?: (walletId: string) => boolean
  /** What `ctx.oneRunPrivateKey` answers for a wallet type. */
  privateKey?: (walletType: string) => OneRunKey
  /** What `ctx.standingKeys` answers. */
  standing?: StandingWallet
  /** The peer's transactions, by wallet id, at each look. */
  transactions?: (walletId: string) => FakePeerTransactions
  /** Each `save-tx-metadata`'s wallet, txid and metadata. */
  onSaveTxMetadata?: (walletId: string, txid: string, metadata: object) => void
  /** Each `login-with-password`, a new login of the peer. */
  onLogin?: () => void
  /** The peer's answer to a command, before any of the fake's own. */
  answers?: (command: string) => object | undefined
  /**
   * What the phone shows at a checkpoint, which then fails on an expected
   * text or id that is not among them. By default every checkpoint passes.
   */
  shows?: () => string[]
}

/** What `ctx.standingKeys` answers by default. */
export const FAKE_STANDING: StandingWallet = {
  walletId: 'standing-wallet-1',
  name: STANDING_WALLET,
  transactions: 7
}

/**
 * Runs a wallet scenario to its end on Jest's fake clock, over a scripted CLI
 * peer. The test mocks the rigs that touch the phone.
 */
export async function runWalletSpec(
  scenario: (ctx: EdgeE2eContext) => Promise<void>,
  opts: WalletRunOptions
): Promise<WalletRun> {
  const {
    steps,
    plugins,
    peer,
    addressOf = () => '',
    isSegwit = () => false,
    privateKey = () => ({ key: '', importsInto: [], isAddress: () => false }),
    standing = FAKE_STANDING,
    transactions = (): FakePeerTransactions => ({ count: 0 }),
    onSaveTxMetadata = () => {},
    onLogin = () => {},
    answers = () => undefined,
    shows
  } = opts
  const logs: string[] = []
  const calls: string[][] = []
  const cli = async (args: string[]): Promise<object> => {
    const [command, option = ''] = args
    calls.push(args)
    steps.push(`cli ${command}`)
    /** The value of a `--name=value` argument. */
    const flag = (name: string): string =>
      args.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ??
      ''
    const given = answers(command)
    let answer: object = given ?? {}
    if (given != null) {
      // Answered.
    } else if (command === 'engine-config') {
      answer = { plugins }
    } else if (command === 'currency-wallets') {
      const { loaded, unloaded = [] } = peer()
      answer = {
        currencyWallets: loaded,
        unloadedWallets: unloaded.map(walletType => ({ walletType }))
      }
    } else if (command === 'wait-for-all-wallets') {
      const { unloaded = [] } = peer()
      answer = {
        unloadedWallets: unloaded.map(walletType => ({
          pluginId: null,
          walletType
        }))
      }
    } else if (command === 'login-with-password') {
      onLogin()
    } else if (command === 'get-addresses') {
      const id = option.replace('--wallet-id=', '')
      const publicAddress = addressOf(id)
      answer = {
        addresses: [
          ...(isSegwit(id)
            ? [{ addressType: 'segwitAddress', publicAddress }]
            : []),
          { addressType: 'publicAddress', publicAddress }
        ]
      }
    } else if (command === 'get-num-transactions') {
      answer = { numTransactions: transactions(flag('wallet-id')).count }
    } else if (command === 'get-transactions') {
      const { listed = [] } = transactions(flag('wallet-id'))
      const search = flag('search-string')
      const matched =
        search === '' ? listed : listed.filter(tx => tx.txid.includes(search))
      answer = {
        transactions: args.includes('--limit=1') ? matched.slice(0, 1) : matched
      }
    } else if (command === 'save-tx-metadata') {
      onSaveTxMetadata(
        flag('wallet-id'),
        flag('txid'),
        JSON.parse(flag('metadata')) as object
      )
      answer = { ok: true }
    }
    return { ...cliAnswer(answer), json: answer }
  }
  const ctx = {
    device: () => ({}),
    platform: () => 'android',
    cli,
    freshAccount: async () => {
      steps.push('freshAccount')
      return FRESH_ACCOUNT
    },
    oneRunSeed: async () => {
      steps.push('oneRunSeed')
      return TEST_SEED
    },
    oneRunPrivateKey: async (walletType: string) => {
      steps.push(`oneRunPrivateKey ${walletType}`)
      return privateKey(walletType)
    },
    standingKeys: async (walletType: string) => {
      steps.push(`standingKeys ${walletType}`)
      return standing
    },
    photoLibrary: {
      add: async (name: string, text: string | null) => {
        steps.push(`photo ${name} ${text ?? 'without a code'}`)
        return { name, mark: `mark of ${name}` }
      },
      addAll: async (texts: Record<string, string | null>) => {
        steps.push(`photos ${Object.keys(texts).join(' ')}`)
        for (const [name, text] of Object.entries(texts))
          steps.push(`photo ${name} ${text ?? 'without a code'}`)
        return Object.fromEntries(
          Object.keys(texts).map(name => [
            name,
            { name, mark: `mark of ${name}` }
          ])
        )
      }
    },
    installOver: async (name: string) => {
      steps.push(`install ${name}`)
      return { name, commit: '', id: '1', buildNumber: '1' }
    },
    log: (line: string) => logs.push(line),
    checkpoint: async (
      id: string,
      { expect = [], screenshot }: CheckpointOptions
    ) => {
      steps.push(
        `checkpoint ${id} ${JSON.stringify(expect)}${
          screenshot === false ? ' (no screenshot)' : ''
        }`
      )
      const shown = shows?.()
      if (shown == null) return
      const missing = expect.filter(({ id, text }) => {
        const pattern = new RegExp(text ?? id ?? '')
        return !shown.some(label => pattern.test(label))
      })
      if (missing.length > 0)
        throw new CheckpointFailure(
          `Checkpoint ${id}: not visible: ${JSON.stringify(missing)}`
        )
    }
  } as unknown as EdgeE2eContext
  const error = await settle(
    scenario(ctx).then(
      () => undefined,
      (error: unknown) => error
    )
  )
  return { steps, calls, logs, error }
}
