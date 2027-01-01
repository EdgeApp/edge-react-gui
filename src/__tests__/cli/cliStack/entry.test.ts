import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import { spawn, spawnSync } from 'child_process'
import fs from 'fs'
import path from 'path'

import { loadGroups } from '../../../../scripts/cliStack/groups'
import { inventoryTable } from '../../../../scripts/cliStack/inventory'
import {
  makeStandIn,
  type StandIn
} from '../../../../scripts/cliStack/standIn/makeStandIn'
import { sleep } from '../../../util/sleep'

// These tests start processes, which a busy computer does slowly:
jest.setTimeout(60_000)

const ROOT = path.resolve(__dirname, '../../../..')

let standIn: StandIn
beforeEach(() => {
  jest.useRealTimers()
  standIn = makeStandIn()
})
afterEach(() => {
  standIn.remove()
  jest.useFakeTimers()
})

const entryEnv = (): NodeJS.ProcessEnv => ({
  ...process.env,
  EDGE_CLI_BIN: path.join(standIn.root, 'edgeCli.js')
})

/** `npm run test:cli:stack -- <args>`, with the stand-in for the CLI. */
const runEntry = (
  ...args: string[]
): { status: number | null; stdout: string; stderr: string } =>
  spawnSync(
    process.execPath,
    ['-r', 'sucrase/register', 'scripts/testCliStack.ts', ...args],
    {
      cwd: ROOT,
      encoding: 'utf8',
      env: entryEnv()
    }
  )

describe('testCliStack', () => {
  it('exits 2 for bad arguments, and says why', () => {
    const bare = runEntry()
    expect(bare.status).toBe(2)
    expect(bare.stderr).toContain('--stack is required')
    expect(bare.stderr).not.toMatch(/^\s+at /m)
    const unknown = runEntry('--stacks', 'p01')
    expect(unknown.status).toBe(2)
    expect(unknown.stderr).toContain('--stacks')
  })

  it('lists every command without a stack', () => {
    const { status, stdout } = runEntry('--list')
    expect(status).toBe(0)
    expect(stdout.trim()).toBe(inventoryTable(loadGroups()))
  })

  it('exits 1 when a group fails', () => {
    const out = path.join(standIn.root, 'out')
    const { status, stdout } = runEntry(
      ...['--stack', 'p01', '--only', 'engine', '--out', out]
    )
    expect(status).toBe(1)
    expect(stdout).toContain('FAIL  engine: help must answer')
    expect(stdout).toContain('0 of 1 groups passed on p01')
  })

  it.each(['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGUSR2', 'closed output'] as const)(
    'lets a command finish and cleans up, on %s',
    async cause => {
      // SIGUSR2 stands for an error that nothing waits for:
      const preload = path.join(standIn.root, 'preload.js')
      fs.writeFileSync(
        preload,
        "process.on('SIGUSR2', () => { Promise.reject(new Error('Nobody waits')) })"
      )
      standIn.setFaults({ help: { waits: true } })
      const out = path.join(standIn.root, 'out')
      const entry = spawn(
        process.execPath,
        [
          ...['-r', 'sucrase/register', '-r', preload],
          'scripts/testCliStack.ts',
          ...['--stack', 'p01', '--only', 'engine', '--out', out]
        ],
        // A process group of its own, as a terminal gives a command:
        {
          cwd: ROOT,
          env: entryEnv(),
          detached: true,
          stdio: ['ignore', 'pipe', 'inherit']
        }
      )
      let stdout = ''
      entry.stdout.setEncoding('utf8').on('data', (text: string) => {
        stdout += text
      })
      const end: { status?: number | string | null } = {}
      entry.once('close', (code, killedBy) => {
        end.status = code ?? killedBy
      })
      const signalAll = (name: NodeJS.Signals): void => {
        if (entry.pid != null && end.status === undefined) {
          process.kill(-entry.pid, name)
        }
      }
      const until = async (isSo: () => boolean): Promise<void> => {
        const limit = Date.now() + 20_000
        while (!isSo() && end.status === undefined && Date.now() < limit) {
          await sleep(20)
        }
      }

      try {
        await until(() => standIn.calls().includes('help'))
        if (cause === 'closed output') {
          // As `| head` does. The suite finds out when it next prints:
          entry.stdout.destroy()
        } else {
          signalAll(cause)
          await until(() => /^(?:Interrupted|Ending the run): /m.test(stdout))
        }
        standIn.letGo()
        await until(() => false)
      } finally {
        standIn.letGo()
        signalAll('SIGKILL')
      }

      expect(end).toEqual({ status: 1 })
      const result = JSON.parse(
        fs.readFileSync(path.join(out, 'result.json'), 'utf8')
      )
      expect(result).toMatchObject({
        passed: false,
        interrupted: true,
        problems:
          cause === 'SIGUSR2'
            ? [expect.stringMatching(/^Error: Nobody waits\n\s+at /)]
            : []
      })
      const transcript = fs.readFileSync(
        path.join(out, 'engine/one.log'),
        'utf8'
      )
      expect(transcript).toMatch(/^\$ edge-cli .* help$/m)
      expect(transcript.match(/^\[.*\]$/gm)).toEqual([
        expect.stringMatching(/^\[exit 0, /)
      ])
    },
    90_000
  )
})
