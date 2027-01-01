// The end-to-end checks of funds, leases and the escrow, with no real money and
// nothing that leaves this computer:
//
//   node -r sucrase/register e2e/runner/test/fundsBench.ts <scenario>
//
// `secrets`, `sweep`, `stuck`, `scenario`, `lane`, `selftest`, or `many`, the
// one that takes minutes: more leases than the pool has wallets, and more
// folders than one round of the way home takes. Each runs the runner's own
// `main`, in a process for each command, in the world of benchWorld.ts. It
// prints the command on a `$` line, what it said, its exit code and the objects
// that the escrow then has. Then it checks what became of the money, and a
// check that does not hold ends it with exit 1.
//
// At the end every file and line that the commands wrote is searched for every
// key, the pool's client key, its pin and its address.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'

import { CheckpointFailure } from '../../core/result'
import { TS_CHILD } from '../../fundPool/test/install'
import { main, readStackRef } from '../cli'
import { execLines } from '../exec'
import { spacesClient } from '../spaces'
import {
  BenchWorld,
  type CommandWorld,
  fastClock,
  HOURS,
  type LedgerLine,
  type PhoneDeed,
  SLOW
} from './benchWorld'
import { BUILD } from './fakeRun'

const MINUTES = 60 * 1000
const DAY = 24 * HOURS
/** Where a command's process finds what it is told. */
const WORLD = 'FUNDS_BENCH_WORLD'

// A command, in a process of its own ----------------------------------------

/** What a spec of the bench calls, beside its `ctx`. */
interface SpecBench {
  phone: (deed: PhoneDeed) => Promise<{ txid: string }>
  fail: () => void
}

async function runCommand(
  world: CommandWorld,
  args: string[]
): Promise<number> {
  const clock = fastClock(world.time)
  let session = ''
  const ask = async (body: object): Promise<any> => {
    const answer = await fetch(world.controlUrl, {
      ...{ method: 'POST', body: JSON.stringify(body) }
    })
    const text = await answer.text()
    if (!answer.ok) throw new Error(`The bench: ${text}`)
    return JSON.parse(text)
  }
  const specBench: SpecBench = {
    phone: async deed => await ask({ session, ...deed }),
    fail: () => {
      throw new CheckpointFailure('the scene is not there')
    }
  }
  ;(globalThis as any).fundsBench = specBench

  const print = (line: string): void => {
    console.log(line)
  }
  const [ios, android] = world.builds
  const handle = JSON.parse(readFileSync(world.handle, 'utf8'))
  const { apiKeys, ...stack } = handle
  return await main(args, {
    print,
    checkout: world.checkout,
    s3For: ({ region }, limitMs) =>
      spacesClient({ endpoint: world.spaceUrl, region, limitMs }),
    run: {
      ...clock,
      build: async () => {
        print('bench: a build was asked for')
        const { builds } = BUILD
        return {
          ...BUILD,
          builds: {
            ios: { ...builds.ios, ...ios },
            android: { ...builds.android, ...android }
          }
        }
      },
      stackUp: async (_checkout, _withs, _push, { onId } = {}) => {
        const id = `e2e-bench-20261204-120000-${randomUUID().slice(0, 4)}`
        onId?.(id)
        return { id, handle: stack, apiKeys }
      },
      stackDown: async () => {},
      // A handle file is read as ever. No machine has the stack of a lane:
      readStack: async ref =>
        await readStackRef(
          undefined as any,
          ref.startsWith('e2e-bench-') ? world.handle : ref
        ),
      edgeCli: async () => ({
        open: () => {
          const own = randomUUID()
          let withhold = false
          session = own
          return {
            run: async (cliArgs, env = {}) =>
              await ask({ session: own, args: cliArgs, env, withhold }),
            withholdAnswers: () => {
              withhold = true
            },
            close: async () => {},
            abort: () => {}
          }
        }
      })
    },
    escrow: clock,
    lanes: {
      stackImage: async () => undefined,
      laneProcess: async (laneArgs, line, stop) =>
        await execLines(
          process.execPath,
          [...TS_CHILD, __filename, ...laneArgs],
          { env: process.env, stop },
          line
        )
    }
  })
}

// The bench -------------------------------------------------------------------

interface Said {
  code: number | null
  text: string
}

interface CommandOptions {
  /** The exit code that it must have; null for one that a signal ends. */
  exit: number | null
  /** How much later than now its clock begins. */
  shiftMs?: number
  /** How fast its clock goes, when not as fast as ever. */
  speed?: number
  /** Ends it with SIGINT as it first reads a key, on its way home. */
  interrupt?: boolean
}

class Bench {
  checks = 0
  /** All that the commands wrote to the terminal. */
  private readonly said: string[] = []

  constructor(readonly world: BenchWorld) {}

  /** Fails the bench, loudly, when something is not as it must be. */
  check(what: string, isTrue: boolean): void {
    if (!isTrue) throw new Error(`NOT SO: ${what}`)
    ++this.checks
    console.log(`  ok: ${what}`)
  }

  same(what: string, actual: unknown, expected: unknown): void {
    assert.deepEqual(actual, expected, `NOT SO: ${what}`)
    this.check(what, true)
  }

  title(text: string): void {
    console.log(`\n# ${text}`)
  }

  /** A text with nothing in it that only this run knows. */
  shown(text: string): string {
    const { dir, addresses } = this.world
    let out = text.split(dir).join('$BENCH')
    for (const address of addresses) out = out.split(address).join('<address>')
    return out
  }

  private secrets(): string[] {
    const { keys, wifs, clientKey, pin, port, spaceSecret } = this.world
    return [
      ...[...keys, ...wifs, clientKey, pin, spaceSecret],
      `127.0.0.1:${port}`
    ]
  }

  private readonly holds = (text: string): boolean => {
    const lower = text.toLowerCase()
    return this.secrets().some(secret => lower.includes(secret.toLowerCase()))
  }

  async e2e(args: string[], options: CommandOptions): Promise<Said> {
    const { world } = this
    const { exit, shiftMs = 0, speed, interrupt = false } = options
    const child = spawn(process.execPath, [...TS_CHILD, __filename, ...args], {
      env: {
        ...world.env,
        [WORLD]: JSON.stringify(world.commandWorld(shiftMs, speed))
      },
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let text = ''
    for (const stream of [child.stdout, child.stderr]) {
      stream.on('data', part => {
        text += String(part)
      })
    }
    if (interrupt) {
      world.onKeyRead = () => {
        world.onKeyRead = () => {}
        child.kill('SIGINT')
      }
    }
    const code = await new Promise<number | null>(resolve => {
      child.on('close', resolve)
    })
    world.onKeyRead = () => {}
    world.checkAlive()

    this.said.push(text)
    const typed = args.map(arg => (/\s/.test(arg) ? `'${arg}'` : arg)).join(' ')
    console.log(this.shown(`\n$ npm run -s e2e -- ${typed}`))
    // Nothing is shown before it is known to hold no secret:
    if (this.holds(text)) throw new Error('NOT SO: a secret is in its output')
    console.log(this.shown(text.trimEnd()))
    console.log(code == null ? 'ended by SIGINT' : `exit ${code}`)
    this.showSpace()
    this.check(
      exit == null ? 'the signal ended it' : `it exits ${exit}`,
      code === exit
    )
    return { code, text }
  }

  private showSpace(): void {
    const names = this.world.space.names()
    console.log(names.length === 0 ? 'The Space is empty' : 'In the Space:')
    const folders = new Map<string, string[]>()
    for (const name of names) {
      const at = name.split('/').slice(0, 2).join('/')
      folders.set(at, [...(folders.get(at) ?? []), name])
    }
    for (const [folder, files] of folders) {
      if (files.length <= 8) for (const file of files) console.log(`  ${file}`)
      else console.log(`  ${folder}/… (${files.length} objects)`)
    }
  }

  /** Writes a spec of the bench's checkout, and answers its file. */
  spec(
    id: string,
    scenarios: Record<string, string>,
    more = 'showsKeys: true,'
  ): string {
    const file = join(
      ...[this.world.commandWorld(0).checkout, 'e2e', 'tests'],
      `${id}.e2e.ts`
    )
    mkdirSync(dirname(file), { recursive: true })
    const bodies = Object.entries(scenarios)
      .map(([name, body]) => `${name}: async ctx => {\n${body}\n}`)
      .join(',\n')
    writeFileSync(
      file,
      `const phone = cls => ({
  devices: [{ role: 'phone', needs: { class: cls }, simulator: 'never' }]
})
const { fundsBench } = globalThis
/** A wallet that the peer makes, before any money moves. */
const addWallet = async (ctx, type) => {
  const { stdout } = await ctx.cli([
    'create-currency-wallet', '--wallet-type=wallet:' + type, '--name=Second'
  ])
  return JSON.parse(stdout).walletId
}
export default {
  id: '${id}', title: 'Funds', kind: 'e2e', covers: [], stack: 'isolated',
  world: 'fixture', fixtures: ['hello'], apps: ['edge-ios', 'edge-android'],
  minutes: 1, cli: true, funds: true, ${more}
  surfaces: {
    'ios-app': phone('ios-phone'), 'android-app': phone('android-phone')
  },
  scenarios: { ${bodies} }
}
`
    )
    return file
  }

  /** Runs one scenario on the stack that is up, and answers its result. */
  async run(
    file: string,
    scenario: string,
    exit: number
  ): Promise<Said & { result: any; runDir: string; folder: string }> {
    const before = new Set(this.world.space.names())
    const said = await this.e2e(
      [
        ...['run', file, '--scenario', scenario, '--surface', 'ios-app'],
        ...['--stack', this.world.commandWorld(0).handle]
      ],
      { exit }
    )
    const [, path = ''] = /^result: (.*)$/m.exec(said.text) ?? []
    const [made = ''] = this.world.space
      .names()
      .filter(name => !before.has(name) && name.endsWith('/run.json'))
    return {
      ...said,
      result: JSON.parse(readFileSync(path, 'utf8')),
      runDir: dirname(path),
      folder: made.split('/')[1] ?? ''
    }
  }

  /** Searches all that was written for each secret. */
  searchFiles(): void {
    const { world } = this
    let files = 0
    const found: string[] = []
    const search = (name: string, text: string): void => {
      ++files
      if (this.holds(`${name}\n${text}`)) found.push(name)
    }
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name)
        if (entry.isDirectory()) {
          // The service's own settings name its address:
          if (path !== world.pool.dir) walk(path)
        } else if (entry.isFile()) {
          search(path, readFileSync(path, 'latin1'))
        }
      }
    }
    walk(world.dir)
    this.said.forEach((text, i) => {
      search(`the output of command ${i + 1}`, text)
    })
    for (const [name, body] of world.space.objects) {
      if (name.endsWith('/run.json')) search(name, body.toString())
    }
    // The service's log and ledger may name its address, and no key:
    const own = `${world.serviceLog}\n${JSON.stringify(world.ledger())}`
    const keys = [...world.keys, ...world.wifs, world.clientKey]
    if (keys.some(key => own.includes(key))) found.push("the service's files")

    this.title('Every file and line, searched')
    this.check(
      'the search finds a key where there is one',
      this.holds([...world.keys][0])
    )
    this.same(
      `${files} files and outputs hold none of ${
        this.secrets().length
      } secrets`,
      found.map(name => this.shown(name)),
      []
    )
    this.same('the Space refused no signature', world.space.refused, 0)
  }
}

/** What a run cost in the ledger, in micro-dollars, each payment once. */
const ledgerCost = (lines: LedgerLine[], runId: string): number =>
  lines
    .filter(({ run }) => run?.runId === runId)
    .reduce(
      (sum, { feeMicros = 0, spreadMicros = 0 }) =>
        sum + Number(feeMicros) + Number(spreadMicros),
      0
    )
const recordsOf = (world: BenchWorld, runId: string): LedgerLine[] =>
  world
    .ledger()
    .filter(({ kind, run }) => kind === 'record' && run?.runId === runId)

// The scenarios -----------------------------------------------------------------

type Scenario = (bench: Bench) => Promise<void>

/** The three secrets, listed by name. */
const secrets: Scenario = async bench => {
  const { world } = bench
  const names = ['E2E_POOL_URL', 'E2E_POOL_KEY', 'E2E_ESCROW_SPACE']
  const statesIn = (text: string): string[] =>
    names.map(name => new RegExp(`^${name}: (.*)$`, 'm').exec(text)?.[1] ?? '')
  bench.title('The three secrets are missing')
  world.setPoolSecrets(false)
  const without = await bench.e2e(['secrets', 'check'], { exit: 2 })
  bench.same(
    'the three are missing',
    statesIn(without.text),
    names.map(() => 'missing')
  )
  bench.title('The three secrets are there')
  world.setPoolSecrets(true)
  const all = await bench.e2e(['secrets', 'check'], { exit: 0 })
  bench.same(
    'the three are present',
    statesIn(all.text),
    names.map(() => 'present')
  )
  bench.check('no name is missing', !/: missing$/m.test(all.text))
}

/** What a crash left comes home, once its scenario is known to be dead. */
const sweep: Scenario = async bench => {
  const { world } = bench
  const { space } = world
  const both = { wallets: 1, wifs: 1 }
  const old = await world.seed({ ...both, ageMs: 73 * HOURS })
  const due = await world.seed({ ...both, ageMs: 4 * HOURS })
  const early = await world.seed({ ...both, ageMs: 2 * HOURS })
  const young = await world.seed({ ...both, ageMs: 10 * MINUTES })
  // Before all of these in a listing, so that only a whole one has them:
  const many = await world.seed({
    ...{ ageMs: 9 * DAY, ended: 'failed', wallets: 1 },
    change: run => {
      run.tried = [new Date().toISOString().slice(0, 10)]
      for (let n = 2; n < 1100; ++n) run.keys.push({ ...run.keys[0], n })
    }
  })
  for (const { n } of many.run.keys.slice(1)) {
    const name = `open/${many.name}/litecoin/${n}-My%20Litecoin.json`
    space.objects.set(name, Buffer.from('{}'))
  }
  bench.same('1,100 objects come first', world.keysOf(many.name).length, 1099)
  const snapshot = (folder = ''): string[] =>
    space
      .names(folder === '' ? '' : `open/${folder}/`)
      .map(name => `${name} ${String(space.objects.get(name))}`)
  const untouched = [...snapshot(early.name), ...snapshot(young.name)]

  bench.title('A dry run changes nothing')
  const everything = snapshot()
  const since = new Date(Date.now() - 5 * HOURS).toISOString()
  const dry = await bench.e2e(
    ['escrow', 'sweep', '--since', since, '--dry-run'],
    { exit: 0 }
  )
  bench.check(
    'the one of four hours is due',
    dry.text.includes(`${due.name}: due: 2 key(s) to recover`)
  )
  bench.check(
    'the one of two hours is passed over',
    dry.text.includes(`${early.name}: passed over until`)
  )
  bench.check('the one of 73 hours is not named', !dry.text.includes(old.name))
  bench.same('nothing in the Space changed', snapshot(), everything)
  bench.same('the pool was asked nothing', world.asked('POST /recover'), 0)

  bench.title('A sweep brings the money of both old ones home')
  const pages = space.morePages
  await bench.e2e(['escrow', 'sweep'], { exit: 0 })
  bench.check('the listing took a second page', space.morePages > pages)
  bench.same('four recoveries in the ledger', world.sent('recovery').length, 4)
  bench.same(
    'the one of 73 hours is swept, its run.json alone',
    [space.names(`swept/${old.name}/`), snapshot(old.name)],
    [[`swept/${old.name}/run.json`], []]
  )
  bench.same(
    'the one of four hours keeps its keys',
    world.keysOf(due.name).length,
    2
  )
  bench.same(
    'the ones of two hours and ten minutes are as they were',
    [...snapshot(early.name), ...snapshot(young.name)],
    untouched
  )

  bench.title('A second sweep asks for nothing')
  const asked = world.asked('POST /recover')
  bench.check('the first one did ask', asked > 0)
  const again = await bench.e2e(['escrow', 'sweep'], { exit: 0 })
  bench.same('no recover call', world.asked('POST /recover'), asked)
  bench.check(
    'the held one had its turn',
    again.text.includes(`${due.name}: passed over: it had its turn today`)
  )

  bench.title('Twelve folders of failed runs, one with a pending swap')
  const failed: string[] = []
  for (let i = 0; i < 12; ++i) {
    const folder = await world.seed({
      ...{ ageMs: 90 * MINUTES + i * MINUTES, ended: 'failed' },
      change: run => {
        if (i !== 5) return
        run.entries.push({
          ...{ kind: 'swap', currency: 'litecoin', nativeAmount: '50000' },
          ...{ txid: 'pendingswap1', feeNative: '1000', state: 'waiting' },
          received: { currency: 'dogecoin', nativeAmount: '30000000' },
          ...{ date: run.opened, payoutSeen: false }
        })
      }
    })
    failed.push(folder.name)
  }
  const [held] = failed.splice(5, 1)
  await bench.e2e(['escrow', 'sweep'], { exit: 0 })
  bench.same(
    'eleven are swept within the one patience',
    failed.filter(name => space.names(`swept/${name}/`).length !== 1),
    []
  )
  bench.same(
    'and leave no key',
    failed.flatMap(name => world.keysOf(name)),
    []
  )
  const [entry] = world.runOf(held).entries
  bench.same(
    'the held one keeps its key and its txid',
    [world.keysOf(held).length, entry.txid, entry.state],
    [1, 'pendingswap1', 'entered']
  )
  bench.same(
    'the money of all twelve is home',
    world.sent('recovery').length,
    16
  )
}

/** Three days that fail, and then a person. */
const stuck: Scenario = async bench => {
  const { world } = bench
  const { space, fake } = world
  const folder = await world.seed({ ageMs: 2 * HOURS, ended: 'failed' })
  const { name } = folder
  const refusal = {
    ...{ how: 'refuse', status: 400, code: 'BAD_REQUEST' },
    message: 'no such wallet'
  } as const
  fake.next('createCurrencyWallet', ...Array(99).fill(refusal))
  // The start of a UTC day, so that an hour more is the same day:
  const today = Date.parse(new Date().toISOString().slice(0, 10))
  const at = (days: number, hours: number): number =>
    today + days * DAY + hours * HOURS - Date.now()

  const days = (place = 'open'): number => world.runOf(name, place).tried.length
  bench.title('The first day, twice')
  await bench.e2e(['escrow', 'sweep'], { exit: 1, shiftMs: at(1, 3) })
  bench.same('one day is tried', days(), 1)
  await bench.e2e(['escrow', 'sweep'], { exit: 0, shiftMs: at(1, 5) })
  bench.same('it counts once', days(), 1)
  bench.title('The second day')
  await bench.e2e(['escrow', 'sweep'], { exit: 1, shiftMs: at(2, 3) })
  bench.same('two days are tried', days(), 2)
  bench.same('its key is still there', world.keysOf(name).length, 1)
  bench.title('The third day')
  await bench.e2e(['escrow', 'sweep'], { exit: 1, shiftMs: at(3, 3) })
  bench.same('three days are tried', days('stuck'), 3)
  bench.same(
    'it is under stuck/ with its key, and not under open/',
    [world.keysOf(name, 'stuck').length, space.names('open/')],
    [1, []]
  )
  bench.same('no money moved', world.sent('recovery').length, 0)

  bench.title('A later sweep names it and does not read it')
  const reads = space.reads.length
  const asked = world.asked('POST /recover')
  const later = await bench.e2e(['escrow', 'sweep'], {
    ...{ exit: 0, shiftMs: at(4, 3) }
  })
  bench.check(
    'it is named',
    later.text.includes(`stuck/${name}: waits for a person`)
  )
  bench.same('nothing was read', space.reads.length, reads)
  bench.same('the pool was asked nothing', world.asked('POST /recover'), asked)

  bench.title('A person mends the cause, and tries it alone')
  fake.clearFaults()
  await bench.e2e(['escrow', 'sweep', '--stuck', name], {
    ...{ exit: 0, shiftMs: at(4, 4) }
  })
  bench.same('it is swept', space.names(), [`swept/${name}/run.json`])
  bench.same('its money is home', world.sent('recovery').length, 1)
}

const FUND = `await ctx.freshAccount()
const second = await addWallet(ctx, 'litecoin')
const { walletId } = await ctx.fund('litecoin', '300000')`
const swapBody = (pushedMs: string): string => `await ctx.freshAccount()
const doge = await addWallet(ctx, 'dogecoin')
const { walletId } = await ctx.fund('litecoin', '300000')
await fundsBench.phone({ do: 'swap', from: walletId, to: doge,
  amount: '100000', received: '75000000', pushedMs: ${pushedMs} })
await fundsBench.phone({ do: 'wait' })`

/** One scenario, and each way that it can end. */
const scenario: Scenario = async bench => {
  const { world } = bench
  const { space } = world
  const file = bench.spec('cat/funds', {
    passes: `${FUND}
const key = await ctx.oneRunKey('litecoin')
await ctx.fund('litecoin', '200000', key)
await fundsBench.phone({ do: 'send', from: walletId, to: second, amount: '100000' })
const { txid } = await fundsBench.phone({ do: 'sweep', address: key.address, to: walletId })
await key.swept(walletId, txid)
await fundsBench.phone({ do: 'wait' })`,
    fails: `${FUND}
await fundsBench.phone({ do: 'wait' })
fundsBench.fail()`,
    swapInTime: swapBody('30000'),
    swapNever: swapBody('undefined')
  })
  const inOpen = (): string[] => space.names('open/')
  const costsAgree = (result: any, runId: string): void => {
    const cost = ledgerCost(world.ledger(), runId)
    bench.check('the run cost something', cost > 0)
    bench.same(
      `costUsd is the ledger's sum, $${cost / 1e6}`,
      Math.round(result.costUsd * 1e6),
      cost
    )
  }

  bench.title('It passes: a send, and a one-run key that the phone sweeps')
  const good = await bench.run(file, 'passes', 0)
  const { runId, keys } = world.runOf(good.folder, 'swept')
  bench.same('it had three keys', keys.length, 3)
  bench.same('all three are gone', inOpen(), [])
  const records = recordsOf(world, runId)
  bench.same(
    'the ledger has the send, and the sweep with its fee, each once',
    records.map(({ what, nativeAmount, feeNative }) => [
      ...[what, nativeAmount, feeNative]
    ]),
    [
      ['send', '100000', '1000'],
      ['send', '199000', '1000']
    ]
  )
  bench.same('two payments of the pool', world.sent('fund').length, 2)
  costsAgree(good.result, runId)

  bench.title('The Space takes no write: blocked, and nothing is paid')
  space.refusesWrites = true
  const blocked = await bench.run(file, 'passes', 2)
  space.refusesWrites = false
  bench.same('its status', blocked.result.status, 'blocked')
  bench.same('the pool paid nothing more', world.sent('fund').length, 2)
  bench.same('the Space has nothing of it', inOpen(), [])

  bench.title('It fails in the middle: its keys stay')
  const bad = await bench.run(file, 'fails', 1)
  bench.same('its status', bad.result.status, 'failed')
  bench.same('it was paid', world.sent('fund').length, 3)
  bench.same('both keys are there', world.keysOf(bad.folder).length, 2)
  bench.same(
    'its folder says that it failed',
    world.runOf(bad.folder).ended?.passed,
    false
  )

  bench.title('A phone swaps, and what it saved arrives in time')
  const inTime = await bench.run(file, 'swapInTime', 0)
  const swapRun = world.runOf(inTime.folder, 'swept').runId
  bench.same(
    'the ledger has the swap with its spread',
    recordsOf(world, swapRun).map(({ what, received, spreadMicros }) => [
      ...[what, received?.nativeAmount, spreadMicros]
    ]),
    [['swap', '75000000', 5000]]
  )
  bench.same('its keys are gone', world.keysOf(inTime.folder), [])
  costsAgree(inTime.result, swapRun)

  bench.title('A phone swaps, and what it saved never arrives')
  const never = await bench.run(file, 'swapNever', 0)
  const heldRun = world.runOf(never.folder).runId
  bench.same(
    'the ledger has a send',
    recordsOf(world, heldRun).map(({ what, spreadMicros }) => [
      ...[what, spreadMicros]
    ]),
    [['send', 0]]
  )
  bench.check(
    'the output names the missing spread',
    never.text.includes(
      'nothing explains this litecoin transaction: entered as a send. If it was a swap, its spread is not in the ledger'
    )
  )
  const held = world.keysOf(never.folder)
  bench.same('it had two keys', held.length, 2)
  const swept = await bench.e2e(['escrow', 'sweep'], {
    ...{ exit: 0, shiftMs: 2 * HOURS }
  })
  bench.check(
    'the sweep came to it, and it is held',
    swept.text.includes(`${never.folder}: held until`)
  )
  bench.same('every key is in place', world.keysOf(never.folder), held)
  bench.same(
    'the failed one is home by now',
    space.names(`swept/${bad.folder}/`).length,
    1
  )
}

interface LaneSaid extends Said {
  json: any
}

/** Writes the lanes of the bench's checkout. */
const writeLanes = (
  { world }: Bench,
  lanes: Array<{ name: string; scenarios: string[] }>
): void => {
  const rows = lanes.map((lane, i) => ({
    ...{ id: `LANE${i + 901}`, world: 'fixture', funds: true, push: 'capture' },
    ...lane
  }))
  writeFileSync(
    join(world.commandWorld(0).checkout, 'e2e', 'lanes.json'),
    JSON.stringify({ lanes: rows })
  )
}

/** A lane once a day on a surface, and its way home. */
const lane: Scenario = async bench => {
  const { world } = bench
  const { space } = world
  const one = `await ctx.freshAccount()
await ctx.fund('litecoin', '100000')
await fundsBench.phone({ do: 'wait' })`
  const two = `${FUND}
await fundsBench.phone({ do: 'wait' })`
  bench.spec('cat/lane', { a: one, b: two, c: one, d: two }, '')
  const scenarios = ['a', 'b', 'c', 'd'].map(name => `cat/lane#${name}`)
  writeLanes(bench, [{ name: 'funded', scenarios }])

  const run = async (
    exit: number,
    surface: string,
    ...flags: string[]
  ): Promise<LaneSaid> => {
    const said = await bench.e2e(
      ['lane', 'run', 'funded', '--surface', surface, ...flags],
      { exit }
    )
    const [, path = ''] = /^lane: (.*)$/m.exec(said.text) ?? []
    return { ...said, json: JSON.parse(readFileSync(path, 'utf8')) }
  }
  const isBuilt = ({ text }: Said): boolean =>
    text.includes('bench: a build was asked for')

  bench.title("The day before's folder is swept first")
  const before = await world.seed({
    ...{ ageMs: DAY, ended: 'failed', lane: 'funded' }
  })
  await bench.e2e(['escrow', 'sweep'], { exit: 0 })
  bench.same('it is home', space.names(), [`swept/${before.name}/run.json`])
  bench.check(
    'the ledger has an entry of today for it',
    world
      .sent('recovery')
      .some(({ run }) => String(run.scenario).startsWith('funded/'))
  )

  bench.title('The lane runs all the same')
  const writes = space.writes.length
  const peers = world.peers.size
  const first = await run(0, 'ios-app')
  bench.check('it was built', isBuilt(first))
  const wallets = [...world.peers.values()]
    .slice(peers)
    .reduce((sum, peer) => sum + peer.wallets.size, 0)
  const files = new Set(
    space.writes.slice(writes).filter(name => !name.endsWith('/run.json'))
  )
  bench.same('as many keys as wallets', [files.size, wallets], [6, 6])
  bench.same(
    'four scenarios, each with a folder of its own',
    new Set(first.json.scenarios.map((row: any) => row.fundsFolder)).size,
    4
  )
  bench.same('all four are home', space.names('open/'), [])

  bench.title('Not again on that surface today')
  const paid = world.sent('fund').length
  const second = await run(2, 'ios-app')
  bench.check('nothing was built', !isBuilt(second))
  bench.check(
    'it says why',
    second.json.reason.startsWith('funded already ran on ios-app today (UTC)')
  )
  bench.same('nothing was paid', world.sent('fund').length, paid)

  bench.title('But for a release candidate, and on the other surface')
  await run(0, 'ios-app', '--release-candidate')
  bench.same('four more payments', world.sent('fund').length, paid + 4)
  await run(0, 'android-app')
  bench.same('and four more', world.sent('fund').length, paid + 8)
  bench.same('all are home', space.names('open/'), [])

  bench.title('An interrupted way home of `lanes run`')
  const cut = await bench.e2e(
    [
      ...['lanes', 'run', '--lanes', 'funded', '--surface', 'ios-app'],
      '--release-candidate'
    ],
    { exit: null, interrupt: true }
  )
  const [, path = ''] = /(\S+lane\.json)$/m.exec(cut.text) ?? []
  const { status, scenarios: rows } = JSON.parse(readFileSync(path, 'utf8'))
  bench.same('lane.json has its status', [status, rows.length], ['passed', 4])
  const folders: string[] = rows.map((row: any) => row.fundsFolder)
  bench.check(
    'its keys are still there',
    folders.some(name => world.keysOf(name).length > 0)
  )
  await bench.e2e(['escrow', 'sweep'], { exit: 0, shiftMs: 2 * HOURS })
  bench.same('a sweep finishes the folders', space.names('open/'), [])
  bench.same(
    'each is swept',
    folders.map(name => space.names(`swept/${name}/`).length),
    [1, 1, 1, 1]
  )
}

/** The selftest. */
const selftest: Scenario = async bench => {
  const { world } = bench
  const { space } = world
  bench.title('Two keys, paid and brought home')
  const { handle } = world.commandWorld(0)
  await bench.e2e(['escrow', 'selftest', '--stack', handle], { exit: 0 })
  const names = space.names()
  bench.same(
    'both folders are swept, and nothing else is there',
    names.map(
      name => /^swept\/.*Z-(selftest-\w+)-none\/run.json$/.exec(name)?.[1]
    ),
    ['selftest-wif', 'selftest-wallet']
  )
  bench.same(
    'each was paid 200000',
    world.sent('fund').map(({ nativeAmount }) => nativeAmount),
    ['200000', '200000']
  )
  bench.same(
    'and each came home',
    new Set(world.sent('recovery').map(({ run }) => run.scenario)),
    new Set(['selftest-wallet/selftest', 'selftest-wif/selftest'])
  )
}

/** More leases than wallets, and more folders than one round of the way home. */
const many: Scenario = async bench => {
  const { world } = bench
  const { space } = world
  const lease = `await ctx.freshAccount()
await ctx.lease('litecoin')`
  bench.spec('cat/lease', { a: lease, b: lease, c: lease }, '')
  const one = `await ctx.freshAccount()
await ctx.fund('litecoin', '100000')
await fundsBench.phone({ do: 'wait' })`
  bench.spec('cat/many', { a: one, b: one, c: one, d: one, e: one, f: one }, '')
  const fleet = ['one', 'two', 'three']
  writeLanes(bench, [
    { name: 'leases', scenarios: ['a', 'b', 'c'].map(n => `cat/lease#${n}`) },
    ...fleet.map(name => ({
      name,
      scenarios: ['a', 'b', 'c', 'd', 'e', 'f'].map(n => `cat/many#${n}`)
    }))
  ])
  bench.title('Three scenarios in a row borrow the one spend wallet')
  await bench.e2e(['lane', 'run', 'leases', '--surface', 'ios-app'], {
    ...{ exit: 0, speed: SLOW }
  })
  const lines = world.ledger()
  const count = (kind: string): number =>
    lines.filter(line => line.kind === kind).length
  bench.same(
    'three leases, all released',
    [count('lease'), count('released')],
    [3, 3]
  )

  bench.title('Three lanes leave eighteen folders to `lanes run`')
  const { text } = await bench.e2e(
    ['lanes', 'run', '--lanes', fleet.join(','), '--surface', 'ios-app'],
    { exit: 0 }
  )
  bench.same('eighteen payments', world.sent('fund').length, 18)
  bench.same(
    'eighteen are home',
    text.match(/^funds: .*: all is home$/gm)?.length,
    18
  )
  bench.same('nothing is left', space.names('open/'), [])
}

const SCENARIOS: Record<string, Scenario> = {
  ...{ secrets, sweep, stuck, scenario, lane, selftest, many }
}

async function runBench(name: string): Promise<number> {
  const play = Object.hasOwn(SCENARIOS, name) ? SCENARIOS[name] : undefined
  if (play == null) {
    console.error(`usage: fundsBench.ts ${Object.keys(SCENARIOS).join('|')}`)
    return 2
  }
  // The world's own files go where the search looks for them, too:
  const dir = mkdtempSync(join(process.env.TMPDIR ?? '/tmp', 'funds-bench-'))
  process.env.TMPDIR = join(dir, 'tmp')
  mkdirSync(process.env.TMPDIR)
  const world = await BenchWorld.open(dir)
  const bench = new Bench(world)
  try {
    await play(bench)
    bench.searchFiles()
  } catch (error) {
    console.error(`What was written is left in ${dir}`)
    throw error
  } finally {
    await world.stop()
  }
  rmSync(dir, { recursive: true, force: true })
  console.log(`\n${name}: all ${bench.checks} checks hold`)
  return 0
}

if (require.main === module) {
  const args = process.argv.slice(2)
  const told = process.env[WORLD]
  const work =
    told == null ? runBench(args[0]) : runCommand(JSON.parse(told), args)
  work.then(
    code => {
      // Not before all that was printed is written:
      process.stdout.write('', () => process.exit(code))
    },
    (error: unknown) => {
      console.error(String((error as Error)?.message ?? error))
      process.exit(1)
    }
  )
}
