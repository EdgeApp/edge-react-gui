import fs from 'fs'
import os from 'os'
import path from 'path'

import { type CliPaths, cliPaths } from '../device'

export interface StandIn {
  paths: CliPaths
  /** A directory of its own, removed by `remove`. */
  root: string
  /** Usernames and login ids "the servers" have. */
  accounts: () => string[]
  /** Every command a process was started for. */
  calls: () => string[]
  /** What goes wrong from now on; see `edgeCli.js`. */
  setFaults: (faults: Record<string, Record<string, unknown>>) => void
  /** Lets a command answer that a `waits` fault holds. */
  letGo: () => void
  /** See `edgeEngine.js`. */
  setEngine: (settings: Record<string, unknown>) => void
  remove: () => void
}

/** A copy of the stand-in CLI and engine, with "servers" of its own. */
export function makeStandIn(): StandIn {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'stand-in-'))
  )
  const state = path.join(root, 'state')
  fs.mkdirSync(state)
  for (const file of ['edgeCli.js', 'edgeEngine.js']) {
    fs.copyFileSync(path.join(__dirname, file), path.join(root, file))
  }
  const writeState = (file: string, value: unknown): void => {
    fs.writeFileSync(path.join(state, file), JSON.stringify(value))
  }
  return {
    paths: cliPaths(root, 'edgeCli.js'),
    root,
    accounts: () =>
      fs
        .readdirSync(state)
        .filter(name => name.startsWith('account-'))
        .map(name => name.replace('account-', '')),
    calls: () => {
      const log = path.join(state, 'calls.log')
      if (!fs.existsSync(log)) return []
      return fs.readFileSync(log, 'utf8').trim().split('\n')
    },
    setFaults: faults => {
      writeState('faults.json', faults)
    },
    letGo: () => {
      writeState('go', true)
    },
    setEngine: settings => {
      writeState('engine.json', settings)
    },
    remove: () => {
      fs.rmSync(root, { recursive: true, force: true })
    }
  }
}
