// The service's commands, as README.md has a person type them. `serve` is the
// service itself, which launchd runs. The others make what it needs, look at
// it, or close a payment that only a person can judge.
//
// Whatever is printed goes through `hide`, and an error that nobody foresaw is
// named by its place and not its words, which could quote a value.

import { randomBytes, X509Certificate } from 'node:crypto'
import {
  closeSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createSecureContext } from 'node:tls'
import { parseArgs } from 'node:util'

import { hide } from '../runner/redact'
import { Budget } from './budget'
import { ClientKeys } from './clientKeys'
import {
  asName,
  asPlain,
  type ChainConfig,
  type PoolConfig,
  readPoolConfig,
  readPrivateFile,
  readStartFiles
} from './config'
import {
  type Clock,
  type CurrencyWallets,
  EngineClient,
  realClock
} from './engineClient'
import { OwnError, unforeseen, wordsOf } from './errors'
import { Holdings } from './holdings'
import { Leases } from './leases'
import {
  canVoidSaved,
  initLedger,
  type IntentLine,
  Ledger,
  LedgerInUse,
  sameTxid
} from './ledger'
import { IS_ABSENT, type LandingCheck, rulesOf } from './plugins'
import { Prices } from './prices'
import { Recoveries } from './recover'
import { Requests } from './requests'
import { poolRoutes } from './routes'
import { hidingLog, pinOf, PoolServer } from './server'
import { Spender } from './spend'
import { Stopping } from './stopping'
import { SessionKeeper, Upkeep } from './upkeep'
import { WalletMaker } from './walletMaker'

const USAGE = `Usage: node -r sucrase/register e2e/fundPool/cli.ts <command> --config <pool.json>
  init-ledger                       makes the ledger, once and never again
  mint-key <name>                   prints a new client key, and keeps its hash
  check                             looks at the settings, the files and the engine
  serve                             runs the service
  settle <intent id> --sent <txid>  enters that an open payment is on the chain
  settle <intent id> --not-sent     enters that a payment can never land`

/** The command line is not one of the commands. */
class UsageError extends OwnError {}

/** A command cannot do what it was asked. */
class CommandError extends OwnError {}

export interface CliDeps {
  print: (line: string) => void
  clock: Clock
  /** What tells the service to stop, as `process` does. */
  signals: NodeJS.EventEmitter
}

const realDeps: CliDeps = {
  print: line => {
    console.log(line)
  },
  clock: realClock,
  signals: process
}

interface Settlement {
  intentId: string
  /** Null when it can never land. */
  sentTxid: string | null
}

type Command = (config: PoolConfig, deps: CliDeps) => number | Promise<number>

/** Reads a command line. An option that its command does not take is refused. */
function parseCommand(argv: string[]): { configPath: string; run: Command } {
  let parsed
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        config: { type: 'string' },
        sent: { type: 'string' },
        'not-sent': { type: 'boolean' }
      }
    })
  } catch (error: any) {
    // Node's own words, which name the option:
    throw new UsageError(String(error?.message))
  }
  const { values, positionals } = parsed
  const { config: configPath, sent, 'not-sent': notSent = false } = values
  const [name, ...rest] = positionals

  const plain = new Map<string, Command>([
    ['init-ledger', makeLedger],
    ['check', check],
    ['serve', serve]
  ])
  let run = plain.get(name)
  let wanted = 0
  if (name === 'mint-key') {
    wanted = 1
    run = (config, deps) => mintKey(config, rest[0], deps)
  } else if (name === 'settle') {
    wanted = 1
    if ((sent == null) === !notSent) {
      throw new UsageError('settle takes --sent <txid> or --not-sent')
    }
    const settlement = { intentId: rest[0], sentTxid: sent ?? null }
    run = (config, deps) => settle(config, settlement, deps)
  } else if (sent != null || notSent) {
    throw new UsageError('Only settle takes --sent or --not-sent')
  }
  if (run == null) throw new UsageError('There is no such command')
  if (rest.length !== wanted) {
    throw new UsageError(
      `${name} takes ${wanted === 0 ? 'no name or id' : 'one name or id'}`
    )
  }
  if (configPath == null) throw new UsageError('--config is needed')
  return { configPath, run }
}

// ---------------------------------------------------------------------------
// The service

/**
 * Runs until it is told to stop, or until an error that nothing caught, and has
 * then finished what it must.
 */
async function serve(config: PoolConfig, deps: CliDeps): Promise<number> {
  const { clock, print, signals } = deps
  const { cert, key, clients } = readStartFiles(config)
  const clientKeys = new ClientKeys(clients)
  const write = hidingLog(print, clock)
  // Nothing may end or fail because its line cannot be written:
  const log = (line: string): void => {
    try {
      write(line)
    } catch {}
  }
  const ledger = new Ledger(config.ledgerDir, clock.now)

  // Listened to from here on, so that no signal ends it halfway:
  let stop = (): void => {}
  const told = new Promise<void>(resolve => {
    stop = resolve
  })
  // It cannot be trusted after that, but a payment under way still ends well:
  let code = 0
  const fail = (error: unknown): void => {
    // Once is enough: what the stop itself causes must not log without end.
    if (code !== 0) return
    code = 1
    log(unforeseen(error))
    stop()
  }
  signals.on('SIGTERM', stop)
  signals.on('SIGINT', stop)
  signals.on('uncaughtException', fail)

  try {
    const { chains, maxLeaseMinutes } = config
    const engine = engineOf(config, clock)
    const stopping = new Stopping()
    const budget = new Budget(ledger, clock.now)
    const prices = new Prices(engine)
    const requests = new Requests()
    const spender = new Spender({
      chains,
      engine,
      ledger,
      budget,
      prices,
      requests,
      clock,
      stopping,
      log
    })
    const holdings = new Holdings({ engine, ledger, spender, stopping })
    // One maker for both, since its creations must run one at a time:
    const maker = new WalletMaker({ engine, clock, stopping })
    const shared = {
      chains,
      engine,
      ledger,
      requests,
      spender,
      holdings,
      maker,
      clock,
      stopping,
      log
    }
    const leases = new Leases({ ...shared, budget })
    const recoveries = new Recoveries(shared)
    const keeper = new SessionKeeper(engine, clock)
    const server = new PoolServer({
      tls: { cert, key },
      clients: clientKeys,
      routes: poolRoutes({
        chains,
        engine,
        ledger,
        budget,
        prices,
        spender,
        leases,
        recoveries,
        maxLeaseMinutes,
        keeper,
        clock,
        stopping,
        log
      }),
      clock,
      log,
      stopping,
      finish: async () => {
        await spender.finish()
      }
    })

    // Before the jobs, which may send, so that a second service sends nothing:
    const { host, port } = config.listen
    await server.listen(host, port).catch((error: unknown) => {
      throw new CommandError(
        `The service cannot listen where the settings say (${String(
          (error as NodeJS.ErrnoException).code
        )})`
      )
    })
    const upkeep = new Upkeep(clock, log)
    upkeep.start('The touch of the session', async () => {
      await keeper.touch()
    })
    upkeep.start('The look at open payments', async () => {
      await spender.reconcile()
    })
    upkeep.start('The look at the funding wallets', async () => {
      await spender.refreshFunding()
    })
    leases.start(upkeep)
    recoveries.start(upkeep)
    const { size } = ledger.state.open
    log(`The service has started, with ${countOf(size, 'open payment')}`)

    await told
    log('The service is stopping')
    const stopped = server.stop()
    upkeep.stop()
    leases.stop()
    await stopped
    log('The service has stopped')
    return code
  } finally {
    signals.off('SIGTERM', stop)
    signals.off('SIGINT', stop)
    signals.off('uncaughtException', fail)
    ledger.close()
  }
}

const engineOf = (config: PoolConfig, clock: Clock): EngineClient =>
  new EngineClient({
    engineRunDir: config.engineRunDir,
    fundingWalletIds: [...config.chains.values()].map(
      ({ fundingWalletId }) => fundingWalletId
    ),
    clock
  })

// ---------------------------------------------------------------------------
// The look

/** Looks at each part by itself, so that one that is wrong hides no other. */
async function check(config: PoolConfig, deps: CliDeps): Promise<number> {
  const { clock, print } = deps
  let isGood = true
  const look = async <T>(
    part: string,
    work: () => Promise<T> | T,
    words: (found: T) => string
  ): Promise<T | undefined> => {
    try {
      const found = await work()
      print(`ok      ${part}: ${words(found)}`)
      return found
    } catch (error) {
      isGood = false
      print(`FAILED  ${part}: ${hide(wordsOf(error))}`)
    }
  }

  await look('settings', () => [...config.chains.keys()].join(', '), String)
  await look(
    'certificate',
    () => readPin(config),
    ({ pin, until }) => `good until ${until}, with the pin ${pin}`
  )
  await look(
    'client keys',
    () => new ClientKeys(readPrivateFile(config.clients)).names.join(', '),
    String
  )
  await look('ledger', () => readLedger(config, clock), String)
  const wallets = await look(
    'engine',
    async () => await engineOf(config, clock).currencyWallets(),
    ({ currencyWallets }) =>
      `signed in, with ${countOf(currencyWallets.length, 'wallet')} loaded`
  )
  if (wallets != null) {
    for (const [name, chain] of config.chains) {
      await look(name, () => readChain(chain, wallets), String)
    }
  }
  return isGood ? 0 : 1
}

function readPin({ tls }: PoolConfig): { pin: string; until: string } {
  const key = readPrivateFile(tls.key)
  let cert: string
  try {
    cert = readFileSync(tls.cert, 'utf8')
  } catch {
    throw new CommandError('The certificate cannot be read')
  }
  try {
    createSecureContext({ cert, key })
    const { validTo } = new X509Certificate(cert)
    return {
      pin: pinOf(cert),
      until: new Date(validTo).toISOString().slice(0, 10)
    }
  } catch {
    throw new CommandError('The certificate and the key do not fit together')
  }
}

function readLedger({ ledgerDir }: PoolConfig, clock: Clock): string {
  try {
    const ledger = new Ledger(ledgerDir, clock.now)
    const { size } = ledger.state.open
    ledger.close()
    return `it loads, with ${countOf(size, 'open payment')}`
  } catch (error) {
    if (error instanceof LedgerInUse) return 'in use, as by a running service'
    throw error
  }
}

/** Whether a chain's wallets are the ones the settings mean, and synced. */
function readChain(
  { assets, fundingWalletId, pluginId, spendWallets, walletType }: ChainConfig,
  { currencyWallets }: CurrencyWallets
): string {
  const loaded = new Map(
    currencyWallets.map(wallet => [wallet.walletId, wallet])
  )
  const funding = loaded.get(fundingWalletId)
  if (funding == null) {
    throw new CommandError(
      'The funding wallet is not loaded yet, or not in this account'
    )
  }
  const spending = (spendWallets ?? []).flatMap(
    ({ walletId }) => loaded.get(walletId) ?? []
  )
  for (const wallet of [funding, ...spending]) {
    if (wallet.type !== walletType || wallet.pluginId !== pluginId) {
      throw new CommandError('One of its wallets is of another type')
    }
  }
  for (const [currency, { tokenId }] of assets) {
    if (tokenId != null && !funding.enabledTokenIds.includes(tokenId)) {
      throw new CommandError(`The funding wallet has ${currency} not enabled`)
    }
  }
  const { totalRatio } = funding.syncStatus
  if (totalRatio !== 1) {
    throw new CommandError(
      `The funding wallet is ${Math.floor(totalRatio * 100)}% synced`
    )
  }
  return `the funding wallet is synced${
    spendWallets == null
      ? ''
      : `, and ${spending.length} of ${countOf(
          spendWallets.length,
          'spend wallet'
        )} loaded`
  }`
}

// ---------------------------------------------------------------------------
// The files

function makeLedger(config: PoolConfig, { clock, print }: CliDeps): number {
  initLedger(config.ledgerDir, clock.now())
  print('The ledger is made. Never make another one in its place')
  return 0
}

/** Prints a new key, the only time anyone sees it, and keeps its hash. */
function mintKey(
  { clients: path }: PoolConfig,
  name: string,
  { print }: CliDeps
): number {
  try {
    asName(name)
  } catch (error: any) {
    throw new UsageError(String(error?.message))
  }
  let clients: ClientKeys | undefined
  if (lstatSync(path, { throwIfNoEntry: false }) != null) {
    clients = new ClientKeys(readPrivateFile(path))
    if (clients.names.includes(name)) {
      throw new CommandError('There is a client of this name already')
    }
  }
  const key = randomBytes(32).toString('base64url')
  try {
    replaceFile(path, ClientKeys.add(clients, name, key))
  } catch (error: any) {
    throw new CommandError(
      `The clients' file cannot be written (${String(error?.code)})`
    )
  }
  print(key)
  return 0
}

/** Has a private file hold a text, or what it held before, and never a part. */
function replaceFile(path: string, text: string): void {
  const unfinished = `${path}.${process.pid}.tmp`
  const fd = openSync(unfinished, 'wx', 0o600)
  try {
    try {
      writeFileSync(fd, text)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameSync(unfinished, path)
  } catch (error) {
    rmSync(unfinished, { force: true })
    throw error
  }
}

/** What `settle --not-sent` asks of a payment. */
function checkOf({ pluginId, purpose }: IntentLine): LandingCheck {
  const { neverLands } = rulesOf(pluginId)
  // These two go to the pool itself, so that they pay nobody twice:
  return purpose === 'return' || purpose === 'recovery'
    ? { ...neverLands, words: IS_ABSENT }
    : neverLands
}

/** Closes a payment by what a person saw on its chain. */
function settle(
  config: PoolConfig,
  { intentId, sentTxid: given }: Settlement,
  { clock, print }: CliDeps
): number {
  if (given != null) {
    try {
      asPlain(given)
    } catch {
      throw new UsageError('A txid has letters and digits only')
    }
  }
  // The lock keeps the service out, which has its own copy of the state:
  const ledger = new Ledger(config.ledgerDir, clock.now)
  try {
    const payment = ledger.state.intents.get(intentId)
    if (payment == null) {
      throw new CommandError('The ledger has no payment with this id')
    }
    const { line } = payment
    const what = `The ${line.purpose} of ${line.nativeAmount} ${line.currency}`
    if (given == null) {
      const { waitMs, words } = checkOf(line)
      const until = Date.parse(line.at) + waitMs
      // The ledger refuses these whatever the time is, and says so:
      const isOver =
        payment.void || (payment.saved && !canVoidSaved(line.pluginId))
      if (!isOver && clock.now().getTime() < until) {
        throw new CommandError(
          `The chain can still take this payment. Say so again after ${new Date(
            until
          ).toISOString()}, and only when this is true. ${words}. If it is there, enter it with --sent`
        )
      }
      ledger.append({ kind: 'void', intent: intentId, reason: 'settled' })
      print(`${what} is entered as not sent, and its fee is given back`)
      print(
        `This must be true, or the payment can be made twice. ${words}. If any of it is not true, leave the service stopped and ask for help`
      )
      return 0
    }
    const known = payment.sentTxid ?? line.txid
    if (known != null && sameTxid(known) !== sameTxid(given)) {
      throw new CommandError('The payment has another txid than this one')
    }
    if (payment.sentTxid == null) {
      ledger.append({ kind: 'sent', intent: intentId, txid: given })
    }
    ledger.append({ kind: 'saved', intent: intentId })
    print(`${what} is entered as sent`)
    return 0
  } finally {
    ledger.close()
  }
}

// ---------------------------------------------------------------------------

const countOf = (count: number, what: string): string =>
  `${count} ${what}${count === 1 ? '' : 's'}`

/** Runs one command. Answers the code to exit with. */
export async function main(
  argv: string[],
  deps: CliDeps = realDeps
): Promise<number> {
  try {
    const { configPath, run } = parseCommand(argv)
    return await run(readPoolConfig(configPath), deps)
  } catch (error) {
    if (error instanceof UsageError) {
      deps.print(`error: ${hide(error.message)}\n${USAGE}`)
      return 2
    }
    deps.print(`error: ${hide(wordsOf(error))}`)
    return 1
  }
}

if (require.main === module) {
  // A pipe whose reader is gone, or a full disk, fails after the write, and
  // with nobody listening that is an uncaught exception:
  for (const stream of [process.stdout, process.stderr]) {
    stream.on('error', () => {})
  }
  // A call to the engine can still be out after a stop, so the end is explicit:
  main(process.argv.slice(2)).then(
    code => process.exit(code),
    () => process.exit(1)
  )
}
