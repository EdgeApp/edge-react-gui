import '../../../cli/commands/all'

import { describe, expect, it } from '@jest/globals'
import fs from 'fs'
import os from 'os'
import path from 'path'

import { type Group, loadGroups } from '../../../../scripts/cliStack/groups'
import {
  inventoryProblems,
  inventoryTable,
  NOT_RUN,
  OWNERS
} from '../../../../scripts/cliStack/inventory'
import { listCommands } from '../../../cli/command'

const ROOT = path.resolve(__dirname, '../../../..')

const claimsOf = (name: string): Group => ({
  name,
  engines: 1,
  proves: OWNERS[name].proves,
  refuses: Object.fromEntries(
    (OWNERS[name].refuses ?? []).map(command => [command, 'Because'])
  ),
  run: async () => {}
})

const everyGroup = (): Group[] => Object.keys(OWNERS).map(claimsOf)

describe('the inventory', () => {
  it('accounts for every command once, and matches every group', () => {
    expect(inventoryProblems(listCommands(), loadGroups(), ROOT)).toEqual([])
  })

  it('says what is wrong', () => {
    const commands = listCommands().filter(name => name !== 'touch')
    const problems = inventoryProblems(
      [...commands, 'brand-new'],
      [{ ...claimsOf('engine'), proves: ['help'] }, claimsOf('twoFactor')],
      '/nowhere'
    )
    expect(problems).toContain('brand-new is accounted for nowhere')
    expect(problems).toContain('touch (engine) is no command of the CLI')
    expect(problems).toContain(
      'engine does not claim exactly its row in OWNERS'
    )
    expect(problems).toContain('split: scripts/testCliFake.ts does not exist')
    expect(problems.filter(line => line.includes('twoFactor'))).toEqual([])

    const stranger = { ...claimsOf('engine'), name: 'stranger' }
    expect(
      inventoryProblems(listCommands(), [...everyGroup(), stranger], ROOT)
    ).toEqual(['stranger has no row in OWNERS'])
  })

  it('needs a file for every group', () => {
    const others = everyGroup().filter(({ name }) => name !== 'admin')
    expect(inventoryProblems(listCommands(), others, ROOT)).toEqual([
      'admin has no file in groups/'
    ])
  })

  it('is the table in the README', () => {
    const readme = fs.readFileSync(
      path.join(ROOT, 'scripts/cliStack/README.md'),
      'utf8'
    )
    const table = readme.slice(readme.indexOf('| Command | What proves it |'))
    expect(table.trim()).toBe(inventoryTable(loadGroups()))
  })

  it('refuses a command found in two places', () => {
    const { split } = NOT_RUN
    NOT_RUN.touch = split
    try {
      expect(inventoryProblems(listCommands(), everyGroup(), ROOT)).toEqual([
        'touch is accounted for twice: engine, NOT_RUN'
      ])
    } finally {
      delete NOT_RUN.touch
    }
  })

  it('refuses a note on a command the group does not prove', () => {
    const { notes } = OWNERS.wallets
    OWNERS.wallets.notes = { sync: 'Nothing much' }
    try {
      expect(inventoryProblems(listCommands(), everyGroup(), ROOT)).toEqual([
        'wallets has a note on sync, which it does not prove'
      ])
      expect(inventoryTable(everyGroup())).toContain(
        '| `sync` | `walletData` |'
      )
    } finally {
      OWNERS.wallets.notes = notes
    }
  })

  it('lists every command, with what proves it', () => {
    const lines = inventoryTable([claimsOf('twoFactor')]).split('\n')
    expect(lines).toHaveLength(2 + listCommands().length)
    expect(lines).toContain('| `help` | `engine` |')
    expect(lines).toContain(
      '| `request-otp-reset` | `twoFactor`, only refused: Because |'
    )
    expect(lines).toContain(
      '| `cancel-otp-reset` | `twoFactor` (only that it leaves 2FA as it was: a stack has no reset to cancel) |'
    )
    expect(lines).toContain(
      '| `sweep-private-keys` | Not run. Moves funds. Proven by `scripts/testCliFake.ts` (only its refusals) |'
    )
  })
})

describe('loadGroups', () => {
  it('refuses a file whose group has another name', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'groups-'))
    fs.writeFileSync(
      path.join(dir, 'one.ts'),
      "module.exports = { group: { name: 'two' } }"
    )
    expect(() => loadGroups(dir)).toThrow('must export a group named "one"')
    fs.rmSync(dir, { recursive: true, force: true })
  })
})
