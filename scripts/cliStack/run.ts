/** Runs groups at once, cleans up after each, and writes `result.json`. */
import { AsyncLocalStorage } from 'async_hooks'
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { base16 } from 'rfc4648'

import { sleep } from '../../src/util/sleep'
import { Accounts } from './accounts'
import { describeError, makeChecks } from './checks'
import { type Crash, findCrashes } from './crashes'
import { type CliPaths, Device, type EnginePlaces } from './device'
import type { Group, GroupContext } from './groups'
import { type FoundSecret, Secrets } from './secrets'

export interface GroupResult {
  name: string
  /** `skipped` when the run was interrupted before it began. */
  status: 'passed' | 'failed' | 'skipped'
  seconds: number
  /** Each check that held, in order. */
  checks: string[]
  failure?: string
  /** What the clean-up could not do, and any transcript that is not whole. */
  problems: string[]
  accounts: Array<{ account: string; deleted: boolean }>
  /** Devices whose engine did not stop and was killed. */
  enginesKilled: string[]
  /**
   * The commands in `proves` that never succeeded, and those in `refuses`
   * that were never refused as a check said. They fail a full run.
   */
  unproven: string[]
}

export interface SuiteResult {
  passed: boolean
  stack: string
  /**
   * The run ended early: by Ctrl-C or another signal, by an error that
   * nothing waited for, or because its output was closed.
   */
  interrupted: boolean
  seconds: number
  engines: { bound: number; peak: number }
  secretsFound: FoundSecret[]
  /** Engines that crashed. Only a crash with no `knownBug` fails the run. */
  crashes: Array<Crash & { engine: string }>
  /**
   * What went wrong in no group, such as an engine alive after the last, or
   * a log that could not be searched.
   */
  problems: string[]
  groups: GroupResult[]
}

/** Told once that the run must end early. */
export class Interruption {
  happened = false
  /** The first error that nothing waited for, also one after Ctrl-C. */
  error?: string
  private announce: () => void = () => {}
  private readonly told = new Promise<void>(resolve => {
    this.announce = resolve
  })

  interrupt(error?: string): void {
    this.error ??= error
    this.happened = true
    this.announce()
  }

  assertRunning(): void {
    if (this.happened) throw new Error('The run was interrupted')
  }

  async sleep(ms: number): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const over = new Promise<void>(resolve => {
      timer = setTimeout(resolve, ms)
    })
    await Promise.race([over, this.told])
    clearTimeout(timer)
    this.assertRunning()
  }
}

/** The bound on engines alive at once, over all groups. */
class EngineBound {
  readonly bound: number
  peak = 0
  private free: number
  private alive = 0
  private readonly waiting: Array<{ count: number; go: () => void }> = []

  constructor(bound: number) {
    this.bound = bound
    this.free = bound
  }

  /**
   * Waits for a group's whole number of engines, in turn, so no group waits
   * for one while it holds others.
   */
  async reserve(count: number): Promise<void> {
    await new Promise<void>(resolve => {
      this.waiting.push({ count, go: resolve })
      this.admit()
    })
  }

  giveBack(count: number): void {
    this.free += count
    this.admit()
  }

  private admit(): void {
    while (this.waiting.length > 0 && this.waiting[0].count <= this.free) {
      const next = this.waiting.shift()
      if (next == null) return
      this.free -= next.count
      next.go()
    }
  }

  /** The places of one group that has reserved its engines. */
  placesFor(group: Group): EnginePlaces & { live: Set<string> } {
    const live = new Set<string>()
    return {
      live,
      take: device => {
        if (live.has(device)) return
        if (live.size >= group.engines) {
          throw new Error(
            `The ${group.name} group declares ${group.engines} engines at once, and "${device}" would start one more: call done() on a device first, or raise \`engines\``
          )
        }
        live.add(device)
        this.peak = Math.max(this.peak, ++this.alive)
      },
      release: device => {
        if (live.delete(device)) this.alive--
      }
    }
  }
}

export interface SuiteOptions {
  stack: string
  groups: Group[]
  /** True when every claimed command must be proven. */
  full: boolean
  jobs: number
  engines: number
  /** Where the transcripts, the engine logs and `result.json` go. */
  out: string
  paths: CliPaths
  say: (line: string) => void
  interruption: Interruption
}

/** Set in the code a group runs, and not in its clean-up. */
const inGroup = new AsyncLocalStorage<boolean>()

export async function runSuite(opts: SuiteOptions): Promise<SuiteResult> {
  const { stack, groups, full, jobs, out, paths, interruption } = opts
  const started = Date.now()
  fs.mkdirSync(out, { recursive: true, mode: 0o700 })
  const secrets = new Secrets()
  const say = (line: string): void => {
    opts.say(secrets.hide(line))
  }
  const bound = new EngineBound(opts.engines)
  const devices: Array<{ device: Device; group: string }> = []
  const runId = base16.stringify(crypto.randomBytes(4)).toLowerCase()
  let names = 0

  const runGroup = async (group: Group): Promise<GroupResult> => {
    const began = Date.now()
    const own: Device[] = []
    const checks: string[] = []
    const problems: string[] = []
    const answered = new Set<string>()
    const refused = new Set<string>()
    const places = bound.placesFor(group)
    let over = false
    let failure: string | undefined

    const dir = path.join(out, group.name)
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })

    const proved = (command: string): void => {
      if (!over) answered.add(command)
    }
    /**
     * Ends the group's own code once the run is interrupted or the group is
     * over: what a failed `Promise.all` leaves behind would else go on during
     * the clean-up, which itself may still start what it needs.
     */
    const assertRunning = (): void => {
      if (inGroup.getStore() !== true) return
      interruption.assertRunning()
      if (over) throw new Error(`The ${group.name} group is over`)
    }
    const wait = async (ms: number): Promise<void> => {
      if (inGroup.getStore() !== true) {
        await sleep(ms)
        return
      }
      await interruption.sleep(ms)
      assertRunning()
    }
    const accounts = new Accounts({
      secrets,
      makeName: () => `clistack-${runId}-${++names}`,
      sleep: wait
    })
    const ctx: GroupContext = {
      ...makeChecks({
        passed: label => {
          checks.push(label)
          say(`OK    ${group.name}: ${label}`)
        },
        refusedCommand: command => refused.add(command),
        sleep: wait
      }),
      stack,
      accounts,
      secrets,
      sleep: wait,
      proved,
      device: name => {
        assertRunning()
        if (own.some(device => device.name === name)) {
          throw new Error(`The ${group.name} group has two devices "${name}"`)
        }
        const device = new Device({
          name,
          stack,
          paths,
          secrets,
          places,
          out: dir,
          answered: proved,
          assertRunning
        })
        own.push(device)
        devices.push({ device, group: group.name })
        return device
      }
    }

    try {
      await inGroup.run(true, async () => {
        await group.run(ctx)
      })
    } catch (error) {
      // Ctrl-C can end a command as it starts, which then reads as its fault:
      failure = interruption.happened
        ? 'The run was interrupted'
        : describeError(error)
      say(`FAIL  ${group.name}: ${failure}`)
    }

    over = true
    // Calls the group left open come first: one may still make an account.
    for (const device of own) {
      await device.settle().catch((error: unknown) => {
        problems.push(`${device.name}: ${describeError(error)}`)
      })
    }
    problems.push(...(await accounts.cleanUp(own, [...places.live])))
    problems.push(...own.flatMap(device => device.transcriptProblem ?? []))
    const enginesKilled = own
      .filter(device => device.engineKilled)
      .map(device => device.name)
    for (const name of enginesKilled) {
      say(`KILL  ${group.name}: the engine of ${name} did not stop by itself`)
    }
    for (const problem of problems) {
      say(`FAIL  ${group.name}, at its end: ${problem}`)
    }

    const unproven = [
      ...group.proves.filter(command => !answered.has(command)),
      ...Object.keys(group.refuses).filter(command => !refused.has(command))
    ]
    if (full && failure == null && unproven.length > 0) {
      failure = `claims commands it never proved: ${unproven.join(', ')}`
      say(`FAIL  ${group.name}: ${failure}`)
    }
    const passed = failure == null && problems.length === 0
    const seconds = secondsSince(began)
    say(`${passed ? 'PASS' : 'FAIL'}  ${group.name}, ${seconds} s`)
    return {
      name: group.name,
      status: passed ? 'passed' : 'failed',
      seconds,
      checks,
      failure,
      problems,
      accounts: accounts.all.map(({ label, deleted }) => ({
        account: label,
        deleted
      })),
      enginesKilled,
      unproven
    }
  }

  const results = new Map<string, GroupResult>()
  const queue = [...groups]
  const worker = async (): Promise<void> => {
    for (let group = queue.shift(); group != null; group = queue.shift()) {
      await bound.reserve(group.engines)
      try {
        results.set(
          group.name,
          interruption.happened ? skipped(group) : await runGroup(group)
        )
      } finally {
        bound.giveBack(group.engines)
      }
    }
  }
  await Promise.all(Array.from({ length: jobs }, worker))

  const { secretsFound, crashes, problems } = searchLogs(devices, secrets, out)
  for (const { file, kind } of secretsFound) {
    say(`FAIL  a ${kind} of this run is in ${file}`)
  }
  for (const { engine, error, knownBug } of crashes) {
    say(
      knownBug == null
        ? `FAIL  the engine of ${engine} crashed: ${error}`
        : `KNOWN the engine of ${engine} crashed: ${knownBug}`
    )
  }
  if (interruption.error != null) problems.push(interruption.error)
  for (const { device, group } of devices) {
    const name = path.join(group, device.name)
    try {
      if ((await device.enginePids()).length === 0) device.remove()
      else problems.push(`${name}: an engine is still running`)
    } catch (error) {
      problems.push(`${name}: its home stays: ${describeError(error)}`)
    }
  }
  for (const problem of problems) say(`FAIL  ${problem}`)

  const ordered = groups.flatMap(group => results.get(group.name) ?? [])
  const found: SuiteResult = {
    passed:
      !interruption.happened &&
      secretsFound.length === 0 &&
      problems.length === 0 &&
      crashes.every(({ knownBug }) => knownBug != null) &&
      ordered.every(group => group.status === 'passed'),
    stack,
    interrupted: interruption.happened,
    seconds: secondsSince(started),
    engines: { bound: bound.bound, peak: bound.peak },
    secretsFound,
    crashes,
    problems,
    groups: ordered
  }
  // Only now, because the clean-up can still learn a secret:
  const result: SuiteResult = JSON.parse(
    JSON.stringify(found),
    (_name, value: unknown) =>
      typeof value === 'string' ? secrets.hide(value) : value
  )
  fs.writeFileSync(
    path.join(out, 'result.json'),
    JSON.stringify(result, null, 2) + '\n'
  )
  return result
}

const secondsSince = (began: number): number =>
  Math.round((Date.now() - began) / 1000)

const skipped = (group: Group): GroupResult => ({
  name: group.name,
  status: 'skipped',
  seconds: 0,
  checks: [],
  problems: [],
  accounts: [],
  enginesKilled: [],
  unproven: []
})

/**
 * Searches the transcripts and the engines' logs as they were written, then
 * keeps each with every secret hidden. A file that cannot be read or kept is
 * a problem, and the others are still searched.
 */
function searchLogs(
  devices: Array<{ device: Device; group: string }>,
  secrets: Secrets,
  out: string
): Pick<SuiteResult, 'secretsFound' | 'crashes' | 'problems'> {
  const secretsFound: FoundSecret[] = []
  const crashes: SuiteResult['crashes'] = []
  const problems: string[] = []
  const attempt = (what: string, fn: () => void): void => {
    try {
      fn()
    } catch (error) {
      problems.push(`${what}: ${describeError(error)}`)
    }
  }

  /** Calls `read` with the text, secrets and all. */
  const searchAndKeep = (
    file: string,
    name: string,
    read: (text: string) => void = () => {}
  ): void => {
    attempt(`${name} was not searched and kept`, () => {
      const text = fs.readFileSync(file, 'utf8')
      read(text)
      for (const kind of secrets.find(text)) {
        secretsFound.push({ file: name, kind })
      }
      const copy = path.join(out, name)
      const hidden = secrets.hide(text)
      // A transcript is its own copy, which a failed write would destroy:
      if (copy !== file || hidden !== text) {
        fs.writeFileSync(copy, hidden, { mode: 0o600 })
      }
    })
  }

  for (const { device, group } of devices) {
    const engine = path.join(group, device.name)
    const transcript = `${engine}.log`
    searchAndKeep(path.join(out, transcript), transcript)
    attempt(`${engine}: its engine's logs were not searched`, () => {
      const texts: string[] = []
      for (const log of device.engineLogs()) {
        searchAndKeep(log.path, path.join(group, log.name), text => {
          texts.push(text)
        })
      }
      for (const { error, knownBug } of findCrashes(texts)) {
        crashes.push({ engine, error: secrets.hide(error), knownBug })
      }
    })
  }
  return { secretsFound, crashes, problems }
}
