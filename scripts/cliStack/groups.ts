/** What a group is, and how the suite finds them. */
import fs from 'fs'
import path from 'path'

import type { Accounts } from './accounts'
import type { Checks } from './checks'
import type { Device } from './device'
import type { Secrets } from './secrets'

export interface GroupContext extends Checks {
  /** The stack's name, such as `p07`. */
  stack: string
  /** A new device: a home of its own, with no engine yet. */
  device: (name: string) => Device
  accounts: Accounts
  secrets: Secrets
  /** Waits, and ends the group at once when the run is interrupted. */
  sleep: (ms: number) => Promise<void>
  /**
   * Counts a command as proven that does not exit 0 when it works, such as
   * `subscribe`. Every other command counts by its successful answer.
   */
  proved: (command: string) => void
}

/** One file of `groups/`, exported as `group`. */
export interface Group {
  /** The file's name. */
  name: string
  /** The most engines it ever has alive at once, its clean-up included. */
  engines: number
  /** The commands it proves: each must answer successfully in the group. */
  proves: string[]
  /** The commands a stack can only refuse, each with why. */
  refuses: Record<string, string>
  run: (ctx: GroupContext) => Promise<void>
}

const GROUPS_DIR = path.join(__dirname, 'groups')

/** Every group in the directory, by name. */
export function loadGroups(dir: string = GROUPS_DIR): Group[] {
  return fs
    .readdirSync(dir)
    .filter(file => file.endsWith('.ts'))
    .sort((a, b) => a.localeCompare(b))
    .map(file => {
      const { group } = require(path.join(dir, file)) as { group?: Group }
      const name = path.basename(file, '.ts')
      if (group?.name !== name) {
        throw new Error(`groups/${file} must export a group named "${name}"`)
      }
      return group
    })
}
