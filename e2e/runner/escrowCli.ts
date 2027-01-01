// `escrow sweep`, `escrow setup` and `escrow selftest`, for cli.ts:
//
//   - `sweep` brings home what a crash, a failure or a hold left in the escrow.
//     It decides which folders are due and says what became of each; settle.ts
//     does the work, and alone deletes a key;
//   - `setup` sets the bucket's one lifecycle rule, by hand and once;
//   - `selftest` pays two keys and brings the money home (escrowSelftest.ts).

import { errorMessage } from '../../src/util/errorMessage'
import { Blocked, EXIT_CODES, HarnessFault, setupStatusOf } from './errors'
import {
  type Escrow,
  type EscrowFolder,
  folderTime,
  type Place
} from './escrow'
import {
  runSelftest,
  type SelftestDeps,
  type SelftestOptions
} from './escrowSelftest'
import { openFunds } from './fundsAccess'
import { type openPool, realSleep } from './pool'
import { remember } from './redact'
import {
  FOLDERS_AT_ONCE,
  type Hold,
  holdOf,
  Places,
  type Settled,
  settleFolders,
  unfitOf
} from './settle'
import { SpaceRefusal, type SpacesClient } from './spaces'
import { SECRETS, type Space, type TestingSecrets } from './testingSecrets'

const MINUTES = 60 * 1000
const HOURS = 60 * MINUTES
const DAYS = 24 * HOURS

/** A folder is left alone for this long after it was opened. */
const SETTLED_MS = HOURS
/**
 * One whose scenario has not ended is left alone for longer, since it may
 * still run. README.md, "Escrow", says why three hours.
 */
const DIED_MS = 3 * HOURS
const PATIENCE_MS = 45 * MINUTES
/** With `--since` further back than this, one listing takes less time. */
const LISTED_DAYS = 31

const SWEPT_RULE = { prefix: 'swept/', days: 30 }
const SWEPT_TEXT = `${SWEPT_RULE.prefix} is deleted after ${SWEPT_RULE.days} days`

export interface EscrowCommandDeps {
  secrets: TestingSecrets
  s3For: (space: Space) => SpacesClient
  env: NodeJS.ProcessEnv
  say: (line: string) => void
  now?: () => Date
  sleep?: (ms: number) => Promise<void>
  /** Makes the pool's client (tests answer a fake). */
  openPool?: typeof openPool
}

export interface SweepOptions {
  since?: string
  dryRun: boolean
  /** One folder under `stuck/`, and no other. */
  stuck?: string
}

/** Reads `--since`: a UTC day, or a time with its zone. */
export function sinceOf(text: string | undefined): Date | undefined {
  if (text == null) return undefined
  const isIso =
    /^\d{4}-\d\d-\d\d(T\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d))?$/
  const date = new Date(isIso.test(text) ? text : NaN)
  // A day that its month does not have is taken for one of the next month:
  const day = text.slice(0, 10)
  if (Number.isNaN(date.getTime()) || dayOf(new Date(day)) !== day) {
    throw new Blocked(
      `--since takes a UTC day or a time with its zone, as 2026-01-31 or 2026-01-31T08:00:00Z, not ${text}`
    )
  }
  return date
}

const dayOf = (date: Date): string => date.toISOString().slice(0, 10)

const heldText = ({ until, why }: Hold): string =>
  `held until ${until.toISOString()} (${why})`

/** Why a sweep passes a folder over that is old enough and adds up. */
function passedOver(
  folder: EscrowFolder,
  /** The time in its name. */
  opened: Date,
  now: Date
): string | undefined {
  const { ended, unread, tried, heldTurn } = folder.run
  const due = opened.getTime() + DIED_MS
  if (ended == null && unread == null && now.getTime() < due) {
    const until = new Date(due).toISOString()
    return `passed over until ${until}: its scenario has not ended, or died`
  }
  const today = dayOf(now)
  if (tried.includes(today)) return 'passed over: a sweep tried it today'
  const hold = holdOf(folder, now)
  if (hold != null && heldTurn === today) {
    return `passed over: it had its turn today, and is ${heldText(hold)}`
  }
}

/** What a sweep says of a folder, and whether that is a failure. */
function lineOf(settled: Settled): { line: string; isLeft: boolean } {
  const { state, reason = '', hold } = settled
  switch (state) {
    case 'swept':
      return { line: 'swept', isLeft: false }
    case 'held': {
      const held = hold == null ? 'its hold just ended' : heldText(hold)
      const rest = reason === '' ? '' : `. Not all came home: ${reason}`
      return { line: `${held}${rest}`, isLeft: false }
    }
    case 'left':
      return { line: `left: ${reason}`, isLeft: true }
    case 'stuck':
      return { line: `moved to stuck/: ${reason}`, isLeft: true }
    case 'no turn':
      return { line: 'left for the next sweep: no time for it', isLeft: true }
    case 'down':
      return {
        line: 'left for the next sweep: the pool is down',
        isLeft: true
      }
    case 'unfit':
      return { line: `not touched: ${reason}`, isLeft: true }
    case 'error':
      return { line: `not finished: ${reason}`, isLeft: true }
  }
}

/** Says what became of a folder, and answers the exit code it asks for. */
function tellOf(folder: Settled, say: (line: string) => void): number {
  const { line, isLeft } = lineOf(folder)
  say(`${folder.folder}: ${line}`)
  if (folder.state === 'down') return EXIT_CODES.blocked
  if (folder.state === 'error') return EXIT_CODES[setupStatusOf(folder.error)]
  return isLeft || folder.refused > 0 ? EXIT_CODES.failed : EXIT_CODES.passed
}

/** `escrow sweep`; answers the exit code. */
export async function sweepEscrow(
  deps: EscrowCommandDeps,
  options: SweepOptions
): Promise<number> {
  const {
    secrets,
    s3For,
    say,
    now = () => new Date(),
    sleep = realSleep
  } = deps
  const { dryRun, stuck } = options
  if (stuck != null && options.since != null) {
    throw new Blocked('--stuck names one folder, so it takes no --since')
  }
  const since = sinceOf(options.since)
  // All of them before anything is done, so that a missing one blocks here:
  const { pool, escrow } = await openFunds({
    secrets,
    s3For,
    now,
    sleep,
    open: deps.openPool
  })
  const start = now()

  const place: Place = stuck == null ? 'open' : 'stuck'
  const lists =
    stuck != null
      ? [await escrow.list(place, `${stuck}/`)]
      : await listOpen(escrow, since, start)
  const listed = lists
    .flatMap(({ folders }) => folders)
    .filter(({ name }) => since == null || folderTime(name)! >= since)
  if (stuck != null && listed.length !== 1) {
    throw new Blocked(`the escrow has no folder ${stuck} under stuck/`)
  }
  for (const stray of lists.flatMap(({ strays }) => strays)) {
    say(`${stray}: passed over: it is in no folder of the escrow's`)
  }

  let code = 0
  const fail = (exitCode: number): void => {
    code = Math.max(code, exitCode)
  }
  const places = new Places(FOLDERS_AT_ONCE)
  const loads = await Promise.all(
    listed.map(async item => {
      const opened = folderTime(item.name)!
      const age = start.getTime() - opened.getTime()
      const isYoung = stuck == null && age < SETTLED_MS
      if (isYoung) return { item, opened, isYoung }
      try {
        const folder = await places.take(
          item.name,
          async () => await escrow.load(item)
        )
        return { item, opened, isYoung, folder }
      } catch (error) {
        return { item, opened, isYoung, error }
      }
    })
  )
  const due: EscrowFolder[] = []
  for (const { item, opened, isYoung, folder, error } of loads) {
    const tell = (line: string): void => {
      say(`${item.name}: ${line}`)
    }
    if (isYoung) {
      tell('passed over: it is not an hour old')
      continue
    }
    if (error != null) {
      // The others are not held up by it:
      fail(EXIT_CODES[setupStatusOf(error)])
      tell(`not finished: ${errorMessage(error)}`)
      continue
    }
    // Another process finished it since the listing:
    if (folder == null) continue
    const unfit = unfitOf(folder)
    if (unfit != null) {
      fail(EXIT_CODES.failed)
      tell(`not touched: ${unfit}`)
      continue
    }
    const why = stuck == null ? passedOver(folder, opened, start) : undefined
    if (why != null) {
      tell(why)
      continue
    }
    const { ended, unread } = folder.run
    if (ended == null) {
      tell(
        unread?.length === 0
          ? 'its end was not seen whole: what it sent or swapped last may not be in the ledger'
          : 'its wallets were not all read: what they sent or swapped is not in the ledger'
      )
    }
    if (dryRun) {
      const { entries } = folder.run
      const waiting = entries.filter(({ state }) => state === 'waiting').length
      const hold = holdOf(folder, start)
      tell(
        `due: ${
          folder.keys.length
        } key(s) to recover and ${waiting} payment(s) to enter${
          hold == null ? '' : `, and then ${heldText(hold)}`
        }`
      )
      continue
    }
    due.push(folder)
  }

  const settled =
    due.length === 0
      ? []
      : await settleFolders({ pool, now, sleep, say }, due, {
          keepKeys: false,
          patienceMs: PATIENCE_MS,
          repeats: true,
          isSweep: stuck == null
        })
  for (const folder of settled) fail(tellOf(folder, say))

  // By name only, so that a person sees what waits for them:
  try {
    const { folders } = await escrow.list('stuck')
    for (const { name } of folders) say(`stuck/${name}: waits for a person`)
  } catch (error) {
    say(`stuck/: not listed: ${errorMessage(error)}`)
    // What the sweep itself came to says more:
    if (code === 0) fail(EXIT_CODES[setupStatusOf(error)])
  }
  if (listed.length === 0) say('No folder to sweep.')
  return code
}

/** Lists `open/`, by the day from `since` on. */
async function listOpen(
  escrow: Escrow,
  since: Date | undefined,
  now: Date
): Promise<Array<Awaited<ReturnType<Escrow['list']>>>> {
  if (since == null || now.getTime() - since.getTime() > LISTED_DAYS * DAYS) {
    return [await escrow.list('open')]
  }
  const lists: Array<Awaited<ReturnType<Escrow['list']>>> = []
  const today = dayOf(now)
  for (let time = since; dayOf(time) <= today; ) {
    lists.push(await escrow.list('open', dayOf(time)))
    time = new Date(time.getTime() + DAYS)
  }
  return lists
}

const KEY_ID = 'EDGE_E2E_SPACES_KEY_ID'
const KEY_SECRET = 'EDGE_E2E_SPACES_SECRET'

/** `escrow setup`: the rule that deletes what was swept, after 30 days. */
export async function setUpEscrow(deps: EscrowCommandDeps): Promise<void> {
  const { secrets, s3For, env, say } = deps
  const { [KEY_ID]: accessKey = '', [KEY_SECRET]: secretKey = '' } = env
  remember([accessKey, secretKey])
  for (const [name, value] of [
    [KEY_ID, accessKey],
    [KEY_SECRET, secretKey]
  ]) {
    if (value === '') {
      throw new Blocked(
        `escrow setup needs a full-access Spaces key in ${KEY_ID} and ${KEY_SECRET}: ${name} is not set`
      )
    }
  }
  const space = await secrets.space(SECRETS.escrowSpace)
  const s3 = s3For(space)
  const key = { accessKey, secretKey }

  const allowed = async <T>(work: Promise<T>): Promise<T> =>
    await work.catch((error: unknown) => {
      if (error instanceof SpaceRefusal && error.status === 403) {
        throw new Blocked(
          `the key in ${KEY_ID} may not set the escrow's rule: it takes a full-access key, and one limited to the bucket cannot`
        )
      }
      throw error
    })
  /** Whether the rule is there; any other one is not ours to replace. */
  const isSet = async (): Promise<boolean> => {
    const rules = await allowed(s3.getLifecycle(key, space.bucket))
    if (rules.length === 0) return false
    const [rule] = rules
    if (
      rules.length === 1 &&
      rule?.prefix === SWEPT_RULE.prefix &&
      rule.days === SWEPT_RULE.days
    ) {
      return true
    }
    throw new Blocked(
      'the escrow bucket has another lifecycle rule, which a write would replace: a person removes it first'
    )
  }

  if (await isSet()) {
    say(`escrow: the rule is there already: ${SWEPT_TEXT}`)
    return
  }
  await allowed(s3.setLifecycle(key, space.bucket, SWEPT_RULE))
  if (!(await isSet())) {
    throw new HarnessFault('the escrow bucket does not show the rule it took')
  }
  say(`escrow: the rule is set: ${SWEPT_TEXT}`)
}

/** `escrow selftest`; answers the exit code: 0 only when all came home. */
export async function selftestEscrow(
  deps: SelftestDeps,
  options: SelftestOptions
): Promise<number> {
  let code = EXIT_CODES.passed
  const { settled, leaked } = await runSelftest(deps, options)
  for (const folder of settled) {
    code = Math.max(
      code,
      tellOf(folder, deps.say),
      folder.state === 'swept' ? EXIT_CODES.passed : EXIT_CODES.failed
    )
  }
  // Only now, so that it is known what became of the money:
  if (leaked != null) throw new HarnessFault(leaked)
  return code
}
