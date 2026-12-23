// Test helpers for a secret world in a run, a lane and the check after it:
// its files, its committed half in a checkout, a CLI that answers for its
// accounts, and a clock two loops can wait on at once.

import {
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'

import type { WorldAccount, WorldFiles, WorldWallet } from '../../stack/world'
import type { EdgeCli, SessionOptions } from '../edgeCli'
import type { RunDeps } from '../run'

export const CAPTURED_AT = '2026-12-20T10:00:00.000Z'
/** An EVM wallet's count in the blob. */
export const NONCE = 987654

/** A wallet of an account: `btc` and `eth` below are the ones tests use. */
const walletOf = (role: string, type: string): WorldWallet => ({
  name: `${role} ${type}`,
  type: `wallet:${type}`,
  id: `wallet-id-${role}-${type}`,
  receiveAddress:
    type === 'ethereum'
      ? `0x${Buffer.from(role.padEnd(20, '_')).toString('hex').slice(0, 40)}`
      : `bc1qfixture${role}`,
  ...(type === 'ethereum' ? { nonce: NONCE } : {})
})

const accountOf = (role: string, types: string[]): WorldAccount => ({
  role,
  username: `secret keeper ${role}`,
  password: `Pa55-"word"-${role}`,
  pin: '4821',
  ipValidation: 'bypass',
  loginId: Buffer.from(role).toString('base64'),
  loginIds: [Buffer.from(role).toString('base64')],
  repos: [],
  wallets: types.map(type => walletOf(role, type))
})

/** A world's files: role → its wallets' plugin ids, Bitcoin and Ethereum unless given. */
export const secretFiles = (
  world: string,
  roles: Record<string, string[]> = { user: ['bitcoin', 'ethereum'] }
): WorldFiles => ({
  accounts: {
    world,
    capturedAt: CAPTURED_AT,
    accounts: Object.entries(roles).map(([role, types]) =>
      accountOf(role, types)
    )
  },
  couch: { 'login-logins': [{ _id: `doc-of-${world}`, _rev: '1-a' }] }
})

/** The files of a world that a checkout commits, with a pin of no blob unless given. */
export function writeSecretWorld(
  checkout: string,
  files: WorldFiles,
  options: { capturedAt?: string; pin?: string } = {}
): string {
  const { world, accounts } = files.accounts
  const { capturedAt = CAPTURED_AT, pin = 'a'.repeat(64) } = options
  const dir = join(checkout, 'e2e', 'fixtures', 'worlds', world)
  mkdirSync(dir, { recursive: true })
  const declared = accounts.map(({ role, ipValidation, wallets }) => ({
    role,
    ipValidation,
    wallets: wallets.map(({ type, name }) => ({ type, name }))
  }))
  writeFileSync(
    join(dir, 'world.ts'),
    `export const world = ${JSON.stringify({ accounts: declared })}\n`
  )
  writeFileSync(join(dir, 'expected.json'), JSON.stringify({ capturedAt }))
  writeFileSync(join(dir, 'pin.sha256'), `${pin}\n`)
  return dir
}

/** Every text of a world that no line, record or request may hold. */
export const privateTexts = (files: WorldFiles): string[] =>
  files.accounts.accounts.flatMap(({ username, password, wallets }) => [
    username,
    password,
    JSON.stringify(password).slice(1, -1),
    String(NONCE),
    ...wallets.flatMap(({ receiveAddress = '' }) => [
      receiveAddress,
      receiveAddress.toLowerCase()
    ])
  ])

/** Every file under a directory, as its path and its text. */
export const textsUnder = (dir: string): string[] =>
  (readdirSync(dir, { recursive: true }) as string[])
    .map(name => join(dir, name))
    .filter(path => statSync(path).isFile())
    .map(path => `${path}\n${readFileSync(path, 'utf8')}`)

/** Records the arguments of each restore, and restores as before. */
export function recordRestores(
  deps: Pick<RunDeps, 'control'>,
  handle: Parameters<RunDeps['control']>[0]
): unknown[][] {
  const sent: unknown[][] = []
  const control = deps.control(handle)
  deps.control = () => ({
    ...control,
    restoreWorld: async (...args) => {
      sent.push(args)
      return await control.restoreWorld(...args)
    }
  })
  return sent
}

export interface FakeTransaction {
  txid: string
  isSend: boolean
  date?: string
  /** A token's; the coin's when absent. */
  tokenId?: string
}

/** How the CLI finds one account. */
export interface FakeHistory {
  /** Its history wallets' sync ratio, by the time since its sign-in; 1 by default. */
  ratio?: (ms: number) => number
  transactions?: FakeTransaction[]
  /** Its first history wallet is not listed. */
  missing?: boolean
  enabledTokenIds?: string[]
  detectedTokenIds?: string[]
  /** The command that fails for it. */
  fails?: string
  /** Its wallets are listed with no `syncStatus`. */
  noSyncStatus?: boolean
}

/** An account that sent one transaction since the capture. */
export const SPENT: FakeHistory = {
  transactions: [{ txid: 'a', isSend: true }]
}
/** An account whose wallets never finish syncing. */
export const NEVER_SYNCS: FakeHistory = { ratio: () => 0.5 }

/** A clock that several loops wait on at once: it moves to the next wake when all wait. */
export function fakeTimeline(start = Date.parse('2026-12-20T12:00:00.000Z')): {
  now: () => number
  sleep: (ms: number) => Promise<void>
  elapsed: () => number
  /** Each wait's length, in order. */
  waits: number[]
} {
  let t = start
  const waits: number[] = []
  const sleepers: Array<{ at: number; wake: () => void }> = []
  const step = (): void => {
    sleepers.sort((a, b) => a.at - b.at)
    const next = sleepers.shift()
    if (next == null) return
    t = Math.max(t, next.at)
    next.wake()
    if (sleepers.length > 0) setImmediate(step)
  }
  return {
    now: () => t,
    elapsed: () => t - start,
    waits,
    sleep: async ms => {
      waits.push(ms)
      await new Promise<void>(resolve => {
        sleepers.push({ at: t + ms, wake: resolve })
        if (sleepers.length === 1) setImmediate(step)
      })
    }
  }
}

/** A CLI whose accounts are a world's, each found as `histories` says by role. */
export function fakeHistoryCli(
  files: WorldFiles,
  histories: Record<string, FakeHistory>,
  now: () => number,
  /** Awaited in each call, to make it take time. */
  during: (command: string) => Promise<void> = async () => {}
): {
  cli: EdgeCli
  opened: SessionOptions[]
  calls: Array<{ args: string[]; env: Record<string, string>; role?: string }>
  closed: () => number
  /** How many sessions were aborted. */
  aborted: () => number
} {
  const opened: SessionOptions[] = []
  const calls: ReturnType<typeof fakeHistoryCli>['calls'] = []
  const since = new Map<string, number>()
  let closed = 0
  let aborted = 0
  const { accounts } = files.accounts
  const flag = (args: string[], name: string): string | undefined =>
    args.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3)
  const answerTo = (
    account: WorldAccount,
    args: string[]
  ): object | undefined => {
    const history = histories[account.role] ?? {}
    const { ratio = () => 1, transactions = [] } = history
    const session = `sess_${account.role}`
    const [command] = args
    if (history.fails === command) return undefined
    if (command === 'login-with-password') {
      since.set(session, now())
      return { sessionId: session }
    }
    if (command === 'logout') return { ok: true }
    if (command === 'currency-wallets') {
      const age = now() - since.get(session)!
      const synced = ratio(age)
      return {
        currencyWallets: account.wallets
          .filter((_, i) => history.missing !== true || i > 0)
          .map(({ id, type }) => {
            // With no scan key, an EVM wallet's never gets further:
            const totalRatio = type === 'wallet:ethereum' ? 0.25 : synced
            return {
              walletId: id,
              ...(history.noSyncStatus === true
                ? {}
                : { syncStatus: { totalRatio } }),
              syncRatio: `${Math.round(totalRatio * 100)}%`,
              enabledTokenIds: history.enabledTokenIds ?? [],
              detectedTokenIds: history.detectedTokenIds ?? []
            }
          })
      }
    }
    const from = Date.parse(flag(args, 'start-date') ?? '')
    // With no end date, a plugin stops at now:
    const end = flag(args, 'end-date')
    const to = end == null ? now() : Date.parse(end)
    return {
      transactions: transactions
        .filter(
          ({ tokenId, date = new Date(now()).toISOString() }) =>
            tokenId === flag(args, 'token-id') &&
            Date.parse(date) >= from &&
            Date.parse(date) <= to
        )
        .map(({ txid, isSend }) => ({ txid, isSend, ourReceiveAddresses: [] }))
    }
  }
  return {
    opened,
    calls,
    closed: () => closed,
    aborted: () => aborted,
    cli: {
      open: options => {
        opened.push(options)
        return {
          withholdAnswers: () => {},
          run: async (args, env) => {
            const account = accounts.find(
              ({ role, username, password }) =>
                env.EDGE_CLI_SESSION === `sess_${role}` ||
                (args.includes(`--username=${username}`) &&
                  env.EDGE_CLI_PASSWORD === password)
            )
            calls.push({ args, env, role: account?.role })
            await during(args[0])
            const answer = account == null ? undefined : answerTo(account, args)
            return answer == null
              ? {
                  code: 4,
                  stdout: '',
                  stderr: JSON.stringify(
                    {
                      error: {
                        code: 'REFUSED',
                        message: `no, ${account?.username ?? ''}`,
                        status: 400
                      }
                    },
                    null,
                    2
                  )
                }
              : { code: 0, stdout: JSON.stringify(answer), stderr: '' }
          },
          close: async () => {
            ++closed
          },
          abort: () => {
            ++aborted
          }
        }
      }
    }
  }
}
