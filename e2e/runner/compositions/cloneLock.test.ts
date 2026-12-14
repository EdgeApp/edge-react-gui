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
import { execFile, mustSucceed } from '../exec'
import { loggingExec } from '../test/lockedFetch'
import { type CacheContext, fetchOrigin, worktree } from './cache'
import {
  acquire,
  LOCK_FILE,
  LOCK_WAIT_MS,
  type LockHolder,
  lockRunId,
  pidAlive,
  readHolder,
  setLockRunId,
  takeOver,
  withCloneLock
} from './cloneLock'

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

/** A clock that moves only when the lock pauses. */
function fakeClock(): {
  now: () => Date
  pause: (ms: number) => Promise<void>
  pauses: () => number
} {
  let t = Date.parse(AT)
  let n = 0
  return {
    now: () => new Date(t),
    pause: async ms => {
      n++
      t += ms
    },
    pauses: () => n
  }
}

describe('cloneLock', () => {
  after(() => {
    rmSync(base, { recursive: true, force: true })
    setLockRunId(undefined)
  })

  it('takes the lock with the run id and pid, and releases it', async () => {
    const dir = fresh()
    const seen = await withCloneLock(dir, async () => readHolder(lockOf(dir)), {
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
      withCloneLock(dir, async () => {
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
    const holder = await acquire(dir, {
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
    const holder = await acquire(dir, {
      runId: 'run-a',
      alive: pid => pid !== 999999,
      say: line => lines.push(line)
    })
    assert.equal(holder.runId, 'run-a')
    assert.equal(readHolder(lockOf(dir))?.runId, 'run-a')
    assert.match(lines[0], /taking over .* from run run-dead \(pid 999999/)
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
      acquire(dir, {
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

  it('names an unreadable lock as an unknown run', async () => {
    const dir = fresh()
    writeFileSync(lockOf(dir), 'not json')
    const clock = fakeClock()
    await assert.rejects(
      acquire(dir, {
        waitMs: 1000,
        now: clock.now,
        pause: clock.pause
      }),
      /locked by an unknown run/
    )
  })

  it('throws what the file system throws, other than an existing lock', async () => {
    await assert.rejects(
      acquire(join(base, 'no-such-clone')),
      (error: NodeJS.ErrnoException) => error.code === 'ENOENT'
    )
  })

  it('is re-entrant within one flow, and serial between flows', async () => {
    const dir = fresh()
    const order: string[] = []
    const step = async (name: string): Promise<void> => {
      await withCloneLock(
        dir,
        async () => {
          order.push(`${name} in`)
          // A locked step calling another locked step:
          await withCloneLock(dir, async () => {
            await new Promise(resolve => setTimeout(resolve, 30))
          })
          order.push(`${name} out`)
        },
        { pollMs: 5 }
      )
    }
    await Promise.all([step('a'), step('b')])
    assert.deepEqual(order, ['a in', 'a out', 'b in', 'b out'])
    assert.equal(existsSync(lockOf(dir)), false)
  })

  it('leaves a lock alone that is no longer its own', async () => {
    const dir = fresh()
    await withCloneLock(dir, async () => {
      write(dir, { runId: 'run-b', pid: 4242, at: AT })
    })
    assert.equal(readHolder(lockOf(dir))?.runId, 'run-b')
  })

  it('puts back a lock another run took over first', () => {
    const dir = fresh()
    write(dir, { runId: 'run-c', pid: 4343, at: AT })
    takeOver(lockOf(dir), { runId: 'run-dead', pid: 999999, at: AT })
    assert.equal(readHolder(lockOf(dir))?.runId, 'run-c')
    // A lock already gone is nothing to take over:
    rmSync(lockOf(dir))
    takeOver(lockOf(dir), { runId: 'run-dead', pid: 999999, at: AT })
    assert.equal(existsSync(lockOf(dir)), false)
  })

  it('throws what the file system throws when moving a lock aside', () => {
    const dir = fresh()
    write(dir, { runId: 'run-dead', pid: 999999, at: AT })
    chmodSync(dir, 0o500)
    try {
      assert.throws(
        () => {
          takeOver(lockOf(dir), { runId: 'run-dead', pid: 999999, at: AT })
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

  describe('runs on one bare clone', () => {
    const source = join(base, 'source')
    const env = {
      ...process.env,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com'
    }
    const sourceGit = async (...args: string[]): Promise<string> =>
      mustSucceed(
        `git ${args[0]}`,
        await execFile('git', args, { cwd: source, env })
      ).trim()

    before(async () => {
      mkdirSync(source)
      await sourceGit('init', '--quiet', '--initial-branch=main')
      writeFileSync(join(source, 'README.md'), 'hello\n')
      await sourceGit('add', 'README.md')
      await sourceGit('commit', '--quiet', '--no-gpg-sign', '-m', 'first')
      for (let i = 0; i < 6; i++) await sourceGit('branch', `jon/branch-${i}`)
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
      // Two runs adding one worktree at once share it:
      const head = (
        await execFile('git', ['rev-parse', 'main'], { cwd: paths[0] })
      ).stdout.trim()
      const trees = await Promise.all(
        ['a', 'b'].map(
          async label =>
            await worktree(ctx(label), 'edge-fake-module', head, 'shared')
        )
      )
      assert.equal(trees[0], trees[1])
    })

    it('eight runs at once: each waits at most 7 × (the step + 1 s)', async () => {
      const dir = join(base, 'cache-eight')
      const log = join(base, 'eight.log')
      const STEP_MS = 300
      const ctx = (label: string): CacheContext => ({
        dir,
        exec: loggingExec(log, label),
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
        Math.max(...waits) <= 7 * (STEP_MS + 1000),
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
              resolve(error == null ? 0 : (error as any).code ?? 1)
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
