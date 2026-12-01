import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { makeControlClient, readStackHandle } from './core/control'
import { openNodeContext } from './core/edgeNode'
import {
  buildWorld,
  type OpenContext,
  readApiKeys,
  verifyWorld,
  type WorldSpec,
  writeWorld
} from './core/worlds'
import { isWorldName, readWorld } from './stack/world'

const E2E_DIR = __dirname
const USAGE = `Usage:
  npm run -s e2e -- world build <world> --stack <handle file> [--api-keys <file>]
  npm run -s e2e -- world verify <world> --stack <handle file> [--api-keys <file>]`

export interface CliDeps {
  log: (line: string) => void
  /** `e2e/fixtures/worlds`, where each world's `world.ts` and files live. */
  worldsDir: string
  /** `e2e/fixtures/stack/apiKeys.json`, unless `--api-keys` names another. */
  apiKeysPath: string
  openContext: OpenContext
  fetch: typeof fetch
  /** Loads a world's `world.ts`. */
  loadSpec: (path: string) => WorldSpec
}

export const defaultDeps: CliDeps = {
  log: line => {
    console.log(line)
  },
  worldsDir: join(E2E_DIR, 'fixtures', 'worlds'),
  apiKeysPath: join(E2E_DIR, 'fixtures', 'stack', 'apiKeys.json'),
  openContext: async opts => await openNodeContext(opts),
  fetch,
  loadSpec: path => require(path).world
}

/** Splits `--name value` pairs from the positional arguments. */
export function parseArgs(argv: string[]): {
  args: string[]
  flags: Record<string, string>
} {
  const args: string[] = []
  const flags: Record<string, string> = {}
  for (let i = 0; i < argv.length; ++i) {
    const arg = argv[i]
    if (arg.startsWith('--')) {
      const value = argv[i + 1]
      if (value == null || value.startsWith('--')) {
        throw new UsageError(`${arg} needs a value`)
      }
      flags[arg.slice(2)] = value
      ++i
    } else {
      args.push(arg)
    }
  }
  return { args, flags }
}

class UsageError extends Error {}

async function worldCommand(
  verb: string | undefined,
  world: string | undefined,
  flags: Record<string, string>,
  deps: CliDeps
): Promise<number> {
  if (verb !== 'build' && verb !== 'verify') throw new UsageError(USAGE)
  if (world == null || !isWorldName(world)) {
    throw new UsageError(`A world name is required\n${USAGE}`)
  }
  if (flags.stack == null) throw new UsageError(`--stack is required\n${USAGE}`)

  const handle = readStackHandle(flags.stack)
  const { harness } = readApiKeys(flags['api-keys'] ?? deps.apiKeysPath)
  const scratchDir = mkdtempSync(join(tmpdir(), 'edge-e2e-world-'))
  const worldDeps = {
    control: makeControlClient(handle.control, deps.fetch),
    openContext: deps.openContext,
    log: deps.log,
    scratchDir
  }
  const dir = join(deps.worldsDir, world)
  try {
    if (verb === 'build') {
      const spec = deps.loadSpec(join(dir, 'world.ts'))
      const files = await buildWorld(
        world,
        spec,
        harness,
        handle.hosts,
        worldDeps
      )
      writeWorld(dir, files)
      const counts = Object.entries(files.couch)
        .map(([db, docs]) => `${db} ${docs.length}`)
        .join(', ')
      deps.log(`world ${world}: written to ${dir} (${counts})`)
      return 0
    }
    const report = await verifyWorld(
      world,
      readWorld(deps.worldsDir, world),
      harness,
      handle.hosts,
      worldDeps
    )
    for (const problem of report.problems) deps.log(`problem: ${problem}`)
    deps.log(`world ${world}: ${report.ok ? 'verified' : 'FAILED'}`)
    return report.ok ? 0 : 1
  } finally {
    rmSync(scratchDir, { recursive: true, force: true })
  }
}

/** Runs one command; returns the process exit code. */
export async function main(
  argv: string[],
  deps: CliDeps = defaultDeps
): Promise<number> {
  try {
    const { args, flags } = parseArgs(argv)
    const [command, ...rest] = args
    if (command === 'world') {
      return await worldCommand(rest[0], rest[1], flags, deps)
    }
    throw new UsageError(USAGE)
  } catch (error: unknown) {
    if (error instanceof UsageError) {
      deps.log(error.message)
      return 2
    }
    // Not `instanceof Error`: errors from Node's own modules may come from another realm.
    const { message } = (error ?? {}) as { message?: unknown }
    deps.log(`error: ${typeof message === 'string' ? message : String(error)}`)
    return 3
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    code => process.exit(code),
    (error: unknown) => {
      console.error(error)
      process.exit(3)
    }
  )
}
