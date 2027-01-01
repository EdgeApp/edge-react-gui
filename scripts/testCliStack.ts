/**
 * Runs the real Edge CLI against a real end-to-end stack. What only real
 * servers, several devices or real processes can prove is here; argument
 * parsing and answers' shapes are `testCliFake.ts`'s.
 *
 *   npm run test:cli:stack -- --stack p07
 *
 * See `scripts/cliStack/README.md`.
 */
import '../src/cli/commands/all'

import fs from 'fs'
import os from 'os'
import path from 'path'

import { listCommands } from '../src/cli/command'
import { ArgsError, parseSuiteArgs } from './cliStack/args'
import { describeError } from './cliStack/checks'
import { cliPaths, OUTLIVED_SIGNALS } from './cliStack/device'
import { loadGroups } from './cliStack/groups'
import { inventoryProblems, inventoryTable } from './cliStack/inventory'
import { Interruption, runSuite } from './cliStack/run'

const ROOT = path.resolve(__dirname, '..')

async function main(): Promise<number> {
  const loaded = loadGroups()
  const args = parseSuiteArgs(process.argv.slice(2), loaded)
  if (args.list) {
    console.log(inventoryTable(loaded))
    return 0
  }

  const { stack, groups, full, jobs, engines } = args
  const problems = inventoryProblems(listCommands(), loaded, ROOT)
  if (full && problems.length > 0) throw new Error(problems.join('\n'))

  const out =
    args.out == null
      ? fs.mkdtempSync(path.join(os.tmpdir(), 'cli-stack-'))
      : path.resolve(args.out)
  const interruption = new Interruption()
  const onSignal = (): void => {
    console.log(
      interruption.happened
        ? 'Still cleaning up'
        : 'Interrupted: deleting the accounts and stopping the engines'
    )
    interruption.interrupt()
  }
  // Each of these would else end the process with its accounts and engines
  // left behind. The output fails when its reader, such as `head`, is gone:
  for (const signal of OUTLIVED_SIGNALS) process.on(signal, onSignal)
  process.stdout.on('error', () => {
    interruption.interrupt()
  })
  process.on('unhandledRejection', error => {
    console.log('Ending the run: something failed that nothing waited for')
    interruption.interrupt(describeError(error))
  })

  const result = await runSuite({
    stack,
    groups,
    full,
    jobs,
    engines,
    out,
    paths: cliPaths(ROOT, process.env.EDGE_CLI_BIN),
    say: line => {
      console.log(line)
    },
    interruption
  })
  const passed = result.groups.filter(({ status }) => status === 'passed')
  console.log(
    `\n${passed.length} of ${groups.length} groups passed on ${stack} in ${result.seconds} s, with at most ${result.engines.peak} engines at once. Logs: ${out}`
  )
  return result.passed ? 0 : 1
}

main()
  .then(code => {
    process.exitCode = code
  })
  .catch((error: unknown) => {
    const isArgs = error instanceof ArgsError
    console.error(isArgs ? error.message : describeError(error))
    process.exitCode = isArgs ? 2 : 1
  })
