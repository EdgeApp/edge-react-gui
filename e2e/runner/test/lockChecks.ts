// An exec wrapper for tests that each git command writing to a bare clone
// in a module cache holds that clone's lock, naming this process's run.

import { join, relative, sep } from 'node:path'

import { LOCK_FILE, lockRunId, readHolder } from '../compositions/dirLock'
import type { Exec } from '../exec'

/** The git commands that write a clone's objects, refs or config. */
const WRITES = [
  /^fetch /,
  /^remote set-url /,
  /^worktree /,
  /^add /,
  /^commit /,
  /^push (?!--dry-run)/
]

export interface LockChecked {
  exec: Exec
  /** Each write seen, as `<args> @ <clone>`, with whether its lock was held. */
  writes: Array<{ command: string; clone: string; locked: boolean }>
  /** The writes that ran with no lock of this run's on their clone. */
  unlocked: () => string[]
}

/**
 * Wraps `exec`: before each git write, reads the lock of the clone it writes
 * (its cwd when that is a clone, else the clone of the worktree it runs in,
 * `<cacheDir>/worktrees/<module>/...` → `<cacheDir>/<module>.git`).
 */
export function lockChecked(exec: Exec, cacheDir: string): LockChecked {
  const checked: LockChecked = {
    writes: [],
    unlocked: () =>
      checked.writes
        .filter(write => !write.locked)
        .map(write => `${write.command} @ ${write.clone}`),
    exec: async (file, args, options) => {
      const command = args.join(' ')
      const cwd = options?.cwd
      if (file === 'git' && cwd != null && WRITES.some(w => w.test(command))) {
        const inTrees = relative(join(cacheDir, 'worktrees'), cwd)
        const clone = cwd.endsWith('.git')
          ? cwd
          : join(cacheDir, `${inTrees.split(sep)[0]}.git`)
        const holder = readHolder(join(clone, LOCK_FILE))
        checked.writes.push({
          command,
          clone,
          locked: holder?.runId === lockRunId() && holder.pid === process.pid
        })
      }
      return await exec(file, args, options)
    }
  }
  return checked
}
