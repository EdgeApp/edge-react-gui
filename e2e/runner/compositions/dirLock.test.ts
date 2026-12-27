import assert from 'node:assert/strict'
import { execFile as nodeExecFile } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'

import { Blocked } from '../errors'
import { execFile } from '../exec'
import { fakeClock } from '../test/fakeClock'
import { fixtureGit } from '../test/fakes'
import { FETCH_HOLD_MS, loggingExec } from '../test/lockedFetch'
import { type CacheContext, fetchOrigin, worktree } from './cache'
import {
  acquire,
  holderAlive,
  LOCK_FILE,
  LOCK_WAIT_MS,
  type LockHolder,
  type LockOptions,
  lockRunId,
  type LockUse,
  lstartTime,
  pidAlive,
  PROCESS_STARTED,
  processAlive,
  processStarted,
  readHolder,
  setLockRunId,
  takeOver,
  withDirLock
} from './dirLock'

const base = mkdtempSync(join(tmpdir(), 'edge-e2e-lock-'))
let count = 0
const fresh = (): string => {
  const dir = join(base, `clone-${++count}`)
  mkdirSync(dir)
  return dir
}
const lockOf = (dir: string): string => join(dir, LOCK_FILE)
const write = (dir: string, holder: LockHolder): void => {
  writeFileSync(lockOf(dir), `${JSON.stringify(holder)}\n`)
}
const AT = '2026-12-13T16:00:00.000Z'
const USE: LockUse = { label: 'module cache', step: 'its git step' }
const ME: LockHolder = { runId: 'run-me', pid: process.pid, at: AT }

/** withDirLock with the clone lock's lines. */
const locked = async <T>(
  dir: string,
  fn: (holder: LockHolder) => Promise<T>,
  options: LockOptions & { children?: boolean } = {}
): Promise<T> => await withDirLock(dir, fn, { ...USE, ...options })

describe('dirLock', () => {
  after(() => {
    rmSync(base, { recursive: true, force: true })
    setLockRunId(undefined)
  })

  it('takes the lock with the run id and pid, and releases it', async () => {
    const dir = fresh()
    const seen = await locked(dir, async () => readHolder(lockOf(dir)), {
      runId: 'run-a'
    })
    assert.equal(seen?.runId, 'run-a')
    assert.equal(seen?.pid, process.pid)
    assert.equal(existsSync(lockOf(dir)), false)
    // No temporary file is left beside it:
    assert.deepEqual(
      readdirSync(dir).filter(name => name.startsWith(LOCK_FILE)),
      []
    )
  })

  it('releases the lock when the step throws', async () => {
    const dir = fresh()
    await assert.rejects(
      locked(dir, async () => {
        throw new Error('git broke')
      }),
      /git broke/
    )
    assert.equal(existsSync(lockOf(dir)), false)
  })

  it('names this process run, or its pid before a run starts', () => {
    setLockRunId(undefined)
    assert.equal(lockRunId(), `pid-${process.pid}`)
    setLockRunId('20261213-1600-abcd')
    assert.equal(lockRunId(), '20261213-1600-abcd')
    setLockRunId(undefined)
  })

  it('waits for a live holder, and takes the lock once it is released', async () => {
    const dir = fresh()
    write(dir, { runId: 'run-b', pid: 4242, at: AT })
    const lines: string[] = []
    let polls = 0
    const holder = await acquire(dir, USE, {
      runId: 'run-a',
      alive: () => true,
      say: line => lines.push(line),
      pause: async () => {
        if (++polls === 3) rmSync(lockOf(dir))
      }
    })
    assert.equal(holder.runId, 'run-a')
    assert.equal(polls, 3)
    assert.equal(readHolder(lockOf(dir))?.runId, 'run-a')
    // Said once, not once per poll:
    assert.deepEqual(lines, [
      `module cache: waiting for run run-b (pid 4242, since ${AT}) to finish its git step`
    ])
  })

  it('takes over a lock whose process is gone', async () => {
    const dir = fresh()
    write(dir, { runId: 'run-dead', pid: 999999, at: AT })
    const lines: string[] = []
    const holder = await acquire(dir, USE, {
      runId: 'run-a',
      alive: other => other.pid !== 999999,
      say: line => lines.push(line)
    })
    assert.equal(holder.runId, 'run-a')
    assert.equal(readHolder(lockOf(dir))?.runId, 'run-a')
    assert.match(lines[0], /took over .* from run run-dead \(pid 999999/)
    assert.deepEqual(
      readdirSync(dir).filter(name => name !== LOCK_FILE),
      []
    )
  })

  it('blocks after 10 minutes, naming the run that holds the lock', async () => {
    const dir = fresh()
    write(dir, { runId: 'run-b', pid: 4242, at: AT })
    const clock = fakeClock()
    await assert.rejects(
      acquire(dir, USE, {
        alive: () => true,
        now: clock.now,
        pause: clock.pause,
        // The longest wait each time: a poll a second.
        random: () => 0.9999999
      }),
      (error: Error) => {
        assert.ok(error instanceof Blocked)
        assert.match(error.message, /locked by run run-b \(pid 4242/)
        assert.match(error.message, /waited 10 minutes/)
        assert.match(error.message, new RegExp(`remove ${lockOf(dir)}`))
        return true
      }
    )
    assert.equal(clock.pauses(), LOCK_WAIT_MS / 1000)
    // The holder's lock is left alone:
    assert.equal(readHolder(lockOf(dir))?.runId, 'run-b')
  })

  it("waits past its own 10 minutes for a live holder whose step's limit has not run out", async () => {
    const dir = fresh()
    const clock = fakeClock()
    const start = clock.now().getTime()
    // A fetch still receiving on a slow link: its limit is an hour, and it
    // ends 11 minutes into this run's wait.
    write(dir, {
      runId: 'run-b',
      pid: 4242,
      at: AT,
      until: new Date(start + 60 * 60 * 1000).toISOString()
    })
    const holder = await acquire(dir, USE, {
      runId: 'run-a',
      alive: () => true,
      now: clock.now,
      pause: async ms => {
        await clock.pause(ms)
        if (clock.elapsed() >= 11 * 60 * 1000 && existsSync(lockOf(dir)))
          rmSync(lockOf(dir))
      },
      random: () => 0.9999999
    })
    assert.equal(holder.runId, 'run-a')
    assert.ok(clock.elapsed() >= 11 * 60 * 1000)
    // One that never lets go blocks 10 minutes past its limit:
    const stuck = fresh()
    const later = fakeClock()
    write(stuck, {
      runId: 'run-b',
      pid: 4242,
      at: AT,
      until: new Date(later.now().getTime() + 60 * 60 * 1000).toISOString()
    })
    await assert.rejects(
      acquire(stuck, USE, {
        alive: () => true,
        now: later.now,
        pause: later.pause,
        random: () => 0.9999999
      }),
      (error: Error) => {
        assert.ok(error instanceof Blocked)
        assert.match(error.message, /locked by run run-b .*waited 70 minutes/)
        return true
      }
    )
    assert.equal(later.elapsed(), 70 * 60 * 1000)
  })

  it('names when its step must end: a child given a time limit, or the use', async () => {
    const clone = fresh()
    const limit = 60 * 60 * 1000
    const before = Date.now()
    const noted = await locked(
      clone,
      async () => {
        await execFile('true', [], { timeoutMs: limit })
        return readHolder(lockOf(clone))
      },
      { children: true }
    )
    const until = Date.parse(noted?.until ?? '')
    assert.ok(until >= before + limit && until <= Date.now() + limit)
    // A download's lock names it as it is taken:
    const dir = fresh()
    const clock = fakeClock()
    const taken = await acquire(
      dir,
      { ...USE, holdMs: limit },
      {
        now: clock.now
      }
    )
    assert.equal(
      readHolder(lockOf(dir))?.until,
      new Date(clock.now().getTime() + limit).toISOString()
    )
    assert.equal(taken.until, readHolder(lockOf(dir))?.until)
  })

  it('names an unreadable lock as an unknown run', async () => {
    const dir = fresh()
    writeFileSync(lockOf(dir), 'not json')
    const clock = fakeClock()
    await assert.rejects(
      acquire(dir, USE, {
        waitMs: 1000,
        now: clock.now,
        pause: clock.pause
      }),
      /locked by an unknown run/
    )
  })

  it('throws what the file system throws, other than an existing lock', async () => {
    await assert.rejects(
      acquire(join(base, 'no-such-clone'), USE),
      (error: NodeJS.ErrnoException) => error.code === 'ENOENT'
    )
  })

  it('is serial between flows, and refuses a flow that asks again for a lock it holds', async () => {
    const dir = fresh()
    const order: string[] = []
    const step = async (name: string): Promise<void> => {
      await locked(
        dir,
        async () => {
          order.push(`${name} in`)
          await new Promise(resolve => setTimeout(resolve, 30))
          order.push(`${name} out`)
        },
        { pollMs: 5 }
      )
    }
    await Promise.all([step('a'), step('b')])
    assert.deepEqual(order, ['a in', 'a out', 'b in', 'b out'])
    // A locked step asking for the same lock (or a promise it started):
    await assert.rejects(
      locked(dir, async () => {
        await Promise.all([locked(dir, async () => {})])
      }),
      (error: Error) => {
        assert.equal(error.name, 'HarnessFault')
        assert.match(error.message, /asked for .* while holding it/)
        return true
      }
    )
    assert.equal(existsSync(lockOf(dir)), false)
    // Another directory's lock is its own:
    const other = fresh()
    assert.equal(
      await locked(dir, async () => await locked(other, async () => 'both')),
      'both'
    )
  })

  it('leaves a lock alone that is no longer its own', async () => {
    const dir = fresh()
    await locked(dir, async () => {
      write(dir, { runId: 'run-b', pid: 4242, at: AT })
    })
    assert.equal(readHolder(lockOf(dir))?.runId, 'run-b')
    // Nor one naming another run of this pid, taken at the same moment:
    rmSync(lockOf(dir))
    await locked(dir, async holder => {
      write(dir, { ...holder, runId: 'run-c' })
    })
    assert.equal(readHolder(lockOf(dir))?.runId, 'run-c')
  })

  it('passes the step the holder it took', async () => {
    const dir = fresh()
    const seen = await locked(dir, async holder => holder, { runId: 'run-a' })
    assert.equal(seen.runId, 'run-a')
    assert.equal(seen.pid, process.pid)
    assert.equal(seen.started, PROCESS_STARTED.toISOString())
  })

  it('notes a child only in a lock that still names this run', async () => {
    const dir = fresh()
    const other: LockHolder = { runId: 'run-b', pid: 4242, at: AT }
    const warnings: string[] = []
    const warn = (warning: Error): void => {
      warnings.push(warning.message)
    }
    process.on('warning', warn)
    try {
      await locked(
        dir,
        async () => {
          // Another run took the lock over meanwhile:
          write(dir, other)
          await execFile('true', [])
        },
        { children: true }
      )
      await new Promise(resolve => setImmediate(resolve))
    } finally {
      process.off('warning', warn)
    }
    assert.deepEqual(readHolder(lockOf(dir)), other)
    assert.ok(
      warnings.some(line => line.includes('the lock no longer names this run'))
    )
    // Nor while another run is taking it over (its guard exists):
    const guarded = fresh()
    await locked(
      guarded,
      async holder => {
        const guard = `${lockOf(guarded)}.takeover-${holder.pid}-${Date.parse(
          holder.at
        )}`
        writeFileSync(guard, '{}\n')
        await execFile('true', [])
        assert.equal(readHolder(lockOf(guarded))?.child, undefined)
        rmSync(guard)
      },
      { children: true }
    )
  })

  it('takes over only the stale lock it read, one run at a time', () => {
    const dir = fresh()
    const stale: LockHolder = { runId: 'run-dead', pid: 999999, at: AT }
    // Waiter 2 read the stale lock; waiter 1 then took it over and made its
    // own. Waiter 2's takeover finds a live lock, and leaves it:
    write(dir, { runId: 'run-1', pid: 4343, at: AT })
    assert.equal(takeOver(lockOf(dir), stale, ME), false)
    assert.equal(readHolder(lockOf(dir))?.runId, 'run-1')
    // While another run takes over the stale lock (its guard exists), a
    // takeover waits its turn and removes nothing:
    write(dir, stale)
    const guard = `${lockOf(dir)}.takeover-999999-${Date.parse(AT)}`
    writeFileSync(guard, '{}\n')
    assert.equal(takeOver(lockOf(dir), stale, ME), false)
    assert.equal(readHolder(lockOf(dir))?.runId, 'run-dead')
    rmSync(guard)
    // Then it does, leaving no guard:
    assert.equal(takeOver(lockOf(dir), stale, ME), true)
    assert.equal(existsSync(lockOf(dir)), false)
    assert.deepEqual(readdirSync(dir), [])
    // A lock already gone is nothing to take over:
    assert.equal(takeOver(lockOf(dir), stale, ME), false)
  })

  it('never removes a live lock when takeovers and a new lock interleave', async () => {
    const dir = fresh()
    const stale: LockHolder = { runId: 'run-dead', pid: 999999, at: AT }
    write(dir, stale)
    const dead = (holder: LockHolder): boolean => holder.pid !== 999999
    // Runs 1 and 2 both read the stale lock. Run 1 takes it over and holds
    // the lock; run 2's takeover comes after, and run 3 asks meanwhile:
    const one = await acquire(dir, USE, { runId: 'run-1', alive: dead })
    assert.equal(takeOver(lockOf(dir), stale, ME), false)
    const clock = fakeClock()
    await assert.rejects(
      acquire(dir, USE, {
        runId: 'run-3',
        alive: dead,
        waitMs: 3000,
        now: clock.now,
        pause: clock.pause
      }),
      /locked by run run-1/
    )
    assert.equal(readHolder(lockOf(dir))?.at, one.at)
    assert.equal(readHolder(lockOf(dir))?.runId, 'run-1')
  })

  it('throws what the file system throws when taking over', () => {
    const dir = fresh()
    write(dir, { runId: 'run-dead', pid: 999999, at: AT })
    chmodSync(dir, 0o500)
    try {
      assert.throws(
        () => {
          takeOver(lockOf(dir), { runId: 'run-dead', pid: 999999, at: AT }, ME)
        },
        (error: NodeJS.ErrnoException) => error.code === 'EACCES'
      )
    } finally {
      chmodSync(dir, 0o700)
    }
  })

  it('tells live pids from gone ones', () => {
    assert.equal(pidAlive(process.pid), true)
    assert.equal(pidAlive(999999), false)
    // Another user's process answers EPERM, and is alive:
    assert.equal(pidAlive(1), true)
  })

  it("takes a holder's pid for gone when it names a process started at another time", async () => {
    const started = processStarted(process.pid)
    assert.ok(started != null)
    assert.ok(Math.abs(started - (Date.now() - process.uptime() * 1000)) < 2000)
    assert.equal(processStarted(999999), undefined)
    const own = PROCESS_STARTED.toISOString()
    // This process, noted with its own start, lives:
    assert.equal(
      holderAlive({ runId: 'run-a', pid: process.pid, started: own, at: AT }),
      true
    )
    // A lock from before a reboot, whose pid now names this process:
    const reused: LockHolder = {
      runId: 'run-old',
      pid: process.pid,
      started: '2026-01-01T00:00:00.000Z',
      at: '2026-01-01T00:00:01.000Z'
    }
    assert.equal(holderAlive(reused), false)
    // ps unable to say: the pid alone decides:
    assert.equal(
      holderAlive(reused, () => undefined),
      true
    )
    // A noted start later than ps's is a live holder (ps cuts it to the
    // second, and a start is noted once node has loaded), however much
    // later; only a start ps puts later than the noted one is another
    // process:
    const noted = { pid: process.pid, started: AT }
    const at = Date.parse(AT)
    assert.equal(
      processAlive(noted, () => at - 5000),
      true
    )
    assert.equal(
      processAlive(noted, () => at + 1500),
      true
    )
    assert.equal(
      processAlive(noted, () => at + 5000),
      false
    )
    const dir = fresh()
    write(dir, reused)
    const lines: string[] = []
    const holder = await acquire(dir, USE, {
      runId: 'run-a',
      say: line => lines.push(line)
    })
    assert.equal(holder.runId, 'run-a')
    assert.equal(holder.started, own)
    assert.match(lines[0], /took over .* from run run-old/)
  })

  it('reads ps in UTC, so a fall-back hour is never misread', () => {
    const zone = process.env.TZ
    process.env.TZ = 'America/Los_Angeles'
    try {
      assert.equal(
        lstartTime('Sun Nov  1 09:30:00 2026'),
        Date.parse('2026-11-01T09:30:00Z')
      )
      assert.equal(lstartTime('not a time'), undefined)
    } finally {
      if (zone == null) delete process.env.TZ
      else process.env.TZ = zone
    }
  })

  it('asks ps again on each poll, so a pid reused while it waits is seen', async () => {
    const dir = fresh()
    const own = PROCESS_STARTED.toISOString()
    // A holder named by this live pid and its own start:
    write(dir, { runId: 'run-b', pid: process.pid, started: own, at: AT })
    let asked = 0
    const lines: string[] = []
    const clock = fakeClock()
    const holder = await acquire(dir, USE, {
      runId: 'run-a',
      waitMs: 10_000,
      now: clock.now,
      pause: clock.pause,
      say: line => lines.push(line),
      // Two polls see the holder's process; then it dies and a new process
      // takes its pid:
      started: () =>
        ++asked <= 2
          ? PROCESS_STARTED.getTime()
          : PROCESS_STARTED.getTime() + 60_000
    })
    assert.equal(holder.runId, 'run-a')
    assert.equal(asked, 3)
    assert.match(lines[1], /took over .* from run run-b/)
  })

  it('keeps a lock live while the child its step ran lives', async () => {
    const own = PROCESS_STARTED.toISOString()
    // The holder is gone but its git lives on:
    const orphaned: LockHolder = {
      runId: 'run-killed',
      pid: 999999,
      at: AT,
      child: { pid: process.pid, started: own }
    }
    assert.equal(holderAlive(orphaned), true)
    assert.equal(holderAlive({ ...orphaned, child: { pid: 999998 } }), false)
    const dir = fresh()
    write(dir, orphaned)
    const clock = fakeClock()
    await assert.rejects(
      acquire(dir, USE, {
        waitMs: 3000,
        now: clock.now,
        pause: clock.pause
      }),
      /locked by run run-killed/
    )
    // A clone lock records each child its step runs, as it starts:
    const clone = fresh()
    const seen = await locked(
      clone,
      async () =>
        await execFile('sh', [
          '-c',
          `sleep 0.3; echo $$; cat ${lockOf(clone)}`
        ]),
      { children: true }
    )
    const [pid, text] = seen.stdout.split('\n')
    assert.equal(JSON.parse(text).child.pid, Number(pid))
    // Other locks record none:
    const plain = fresh()
    const unseen = await locked(
      plain,
      async () =>
        await execFile('sh', ['-c', `sleep 0.3; cat ${lockOf(plain)}`])
    )
    assert.equal(JSON.parse(unseen.stdout).child, undefined)
  })

  describe('runs on one bare clone', () => {
    const source = join(base, 'source')

    before(() => {
      mkdirSync(source)
      fixtureGit(source, 'init', '--quiet', '--initial-branch=main')
      writeFileSync(join(source, 'README.md'), 'hello\n')
      fixtureGit(source, 'add', 'README.md')
      fixtureGit(source, 'commit', '--quiet', '--no-gpg-sign', '-m', 'first')
      for (let i = 0; i < 6; i++)
        fixtureGit(source, 'branch', `jon/branch-${i}`)
    })

    /** Answers whether any two fetches in a log overlapped. */
    const overlaps = (log: string): boolean => {
      let open = 0
      for (const line of readFileSync(log, 'utf8').trim().split('\n')) {
        open += line.startsWith('start') ? 1 : -1
        if (open > 1) return true
      }
      return false
    }

    it('from one checkout: every run finishes, fetching in turn', async () => {
      const dir = join(base, 'cache-one')
      const log = join(base, 'one.log')
      const ctx = (label: string): CacheContext => ({
        dir,
        exec: loggingExec(log, label),
        say: () => {},
        remoteFor: () => source,
        lock: { pollMs: 10 }
      })
      // The clone exists first, as in any cache that ran before:
      await fetchOrigin(ctx('setup'), 'edge-fake-module')
      writeFileSync(log, '')
      const paths = await Promise.all(
        ['a', 'b', 'c'].map(
          async label => await fetchOrigin(ctx(label), 'edge-fake-module')
        )
      )
      assert.equal(new Set(paths).size, 1)
      assert.equal(
        readFileSync(log, 'utf8').trim().split('\n').length,
        6,
        'three fetches, each started and ended'
      )
      assert.equal(overlaps(log), false)
      assert.equal(existsSync(lockOf(paths[0])), false)
      // Two runs never share a worktree: of two adding one label at once,
      // one adds it and the other is refused:
      const head = (
        await execFile('git', ['rev-parse', 'main'], { cwd: paths[0] })
      ).stdout.trim()
      const trees = await Promise.allSettled(
        ['a', 'b'].map(
          async label =>
            await worktree(ctx(label), 'edge-fake-module', head, 'shared')
        )
      )
      assert.deepEqual(trees.map(tree => tree.status).sort(), [
        'fulfilled',
        'rejected'
      ])
      for (const tree of trees)
        if (tree.status === 'rejected')
          assert.equal(tree.reason.name, 'HarnessFault')
    })

    it('eight runs at once: each waits at most 7 × (the step + 1 s)', async () => {
      const dir = join(base, 'cache-eight')
      const log = join(base, 'eight.log')
      // A fixed-length fake step: each fetch is the hold alone, and origin's
      // URL is answered without git, so nothing but the lock is timed.
      const ctx = (label: string): CacheContext => ({
        dir,
        exec: loggingExec(log, label, { remote: source }),
        say: () => {},
        remoteFor: () => source
        // The real poll: at least once a second, with jitter.
      })
      await fetchOrigin(ctx('setup'), 'edge-fake-module')
      writeFileSync(log, '')
      const runs = Array.from({ length: 8 }, (_, i) => `run-${i}`)
      const waits = await Promise.all(
        runs.map(async label => {
          const asked = Date.now()
          await fetchOrigin(ctx(label), 'edge-fake-module')
          const started = Number(
            readFileSync(log, 'utf8')
              .split('\n')
              .find(line => line.startsWith(`start ${label} `))!
              .split(' ')[2]
          )
          return started - asked
        })
      )
      assert.equal(overlaps(log), false)
      assert.ok(
        Math.max(...waits) <= 7 * (FETCH_HOLD_MS + 1000),
        `longest wait ${Math.max(...waits)} ms`
      )
    })

    it('from two checkouts: both processes finish, fetching in turn', async () => {
      const dir = join(base, 'cache-two')
      const log = join(base, 'two.log')
      writeFileSync(log, '')
      const child = async (runId: string): Promise<number> =>
        await new Promise(resolve => {
          nodeExecFile(
            process.execPath,
            [
              '-r',
              'sucrase/register',
              join(__dirname, '..', 'test', 'lockedFetch.ts'),
              dir,
              source,
              log,
              runId
            ],
            { cwd: join(__dirname, '..', '..', '..') },
            error => {
              resolve(
                error == null
                  ? 0
                  : typeof error.code === 'number'
                  ? error.code
                  : 1
              )
            }
          )
        })
      // Neither clone exists yet: the first clones race too.
      const codes = await Promise.all([child('run-x'), child('run-y')])
      assert.deepEqual(codes, [0, 0])
      const lines = readFileSync(log, 'utf8').trim().split('\n')
      assert.equal(lines.length, 4)
      assert.equal(overlaps(log), false)
      assert.deepEqual(
        readdirSync(dir).filter(name => name.includes('.tmp-')),
        []
      )
      assert.equal(existsSync(lockOf(join(dir, 'edge-fake-module.git'))), false)
    })
  })
})
