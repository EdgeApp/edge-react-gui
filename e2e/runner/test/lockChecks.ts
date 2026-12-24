// An exec wrapper for tests that each git command writing to a bare clone
// in a module cache holds that clone's lock, naming this process's run, and
// that the work between them (npm, a pack's shell steps) holds none.

import { join, relative, sep } from 'node:path'

import { LOCK_FILE, lockRunId, readHolder } from '../compositions/dirLock'
import type { Exec } from '../exec'

/**
 * The git commands that write a clone (its objects, refs, config or
 * worktrees) or reach origin from it.
 */
const WRITES = [
  /^fetch /,
  /^remote set-url /,
  /^worktree (?!list)/,
  /^add /,
  /^commit /,
  /^push (?!--dry-run)/,
  /(^| )maintenance run /
]

export interface LockChecked {
  exec: Exec
  /** Each write seen, as `<args> @ <clone>`, with whether its lock was held. */
  writes: Array<{ command: string; clone: string; locked: boolean }>
  /** The writes that ran with no lock of this run's on their clone. */
  unlocked: () => string[]
  /** Each command other than git run in a module-cache worktree. */
  work: Array<{ command: string; clone: string; locked: boolean }>
  /** The work that ran holding its clone's lock, which it never should. */
  lockedWork: () => string[]
}

/**
 * Wraps `exec`: before each git write, reads the lock of the clone it writes
 * (its cwd when that is a clone, else the clone of the worktree it runs in,
 * `<cacheDir>/worktrees/<module>/...` → `<cacheDir>/<module>.git`), and does
 * the same before any other command run in such a worktree.
 */
export function lockChecked(exec: Exec, cacheDir: string): LockChecked {
  const trees = join(cacheDir, 'worktrees')
  const cloneOf = (cwd: string): string | undefined => {
    if (cwd.endsWith('.git')) return cwd
    const inTrees = relative(trees, cwd)
    if (inTrees === '' || inTrees.startsWith('..')) return undefined
    return join(cacheDir, `${inTrees.split(sep)[0]}.git`)
  }
  const heldIn = (clone: string): boolean => {
    const holder = readHolder(join(clone, LOCK_FILE))
    return holder?.runId === lockRunId() && holder.pid === process.pid
  }
  const checked: LockChecked = {
    writes: [],
    unlocked: () =>
      checked.writes
        .filter(write => !write.locked)
        .map(write => `${write.command} @ ${write.clone}`),
    work: [],
    lockedWork: () =>
      checked.work
        .filter(item => item.locked)
        .map(item => `${item.command} @ ${item.clone}`),
    exec: async (file, args, options) => {
      const command = args.join(' ')
      const cwd = options?.cwd
      const clone = cwd == null ? undefined : cloneOf(cwd)
      if (file === 'git' && cwd != null && WRITES.some(w => w.test(command))) {
        const written = clone ?? join(cacheDir, 'unknown.git')
        checked.writes.push({
          command,
          clone: written,
          locked: heldIn(written)
        })
      } else if (file !== 'git' && clone != null) {
        checked.work.push({
          command: `${file} ${command}`,
          clone,
          locked: heldIn(clone)
        })
      }
      return await exec(file, args, options)
    }
  }
  return checked
}
