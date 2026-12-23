import {
  type CheckpointOptions,
  type EdgeE2eContext,
  STANDING_WALLET,
  type StandingWallet
} from '../core/context'
import { cliAnswer, FRESH_ACCOUNT } from './fakePeer'
import { TEST_SEED } from './seedPhrase'
import { settle } from './settle'

/** The peer's wallets at one moment, as `currency-wallets` answers them. */
export interface FakePeerWallets {
  loaded: Array<{ id: string; name: string; type: string }>
  /** The types of the active wallets it has not loaded. */
  unloaded?: string[]
}

export interface WalletRun {
  /** Everything the scenario did, in order: rigs, checkpoints, CLI calls. */
  steps: string[]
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
  /** What `ctx.standingKeys` answers. */
  standing?: StandingWallet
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
    standing = FAKE_STANDING
  } = opts
  const logs: string[] = []
  const cli = async (args: string[]): Promise<object> => {
    const [command, option = ''] = args
    steps.push(`cli ${command}`)
    let answer: object = {}
    if (command === 'engine-config') {
      answer = { plugins }
    } else if (command === 'currency-wallets') {
      const { loaded, unloaded = [] } = peer()
      answer = {
        currencyWallets: loaded,
        unloadedWallets: unloaded.map(walletType => ({ walletType }))
      }
    } else if (command === 'get-addresses') {
      const id = option.replace('--wallet-id=', '')
      answer = { addresses: [{ publicAddress: addressOf(id) }] }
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
    standingKeys: async (walletType: string) => {
      steps.push(`standingKeys ${walletType}`)
      return standing
    },
    log: (line: string) => logs.push(line),
    checkpoint: async (id: string, { expect = [] }: CheckpointOptions) => {
      steps.push(`checkpoint ${id} ${JSON.stringify(expect)}`)
    }
  } as unknown as EdgeE2eContext
  const error = await settle(
    scenario(ctx).then(
      () => undefined,
      (error: unknown) => error
    )
  )
  return { steps, logs, error }
}
