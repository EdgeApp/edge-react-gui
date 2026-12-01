import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { makeControlClient, readStackHandle } from './core/control'
import { openNodeContext } from './core/edgeNode'
import { defaultLoaders, type Loaders, validateTree } from './core/validate'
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
  npm run -s e2e -- list [--json]
  npm run -s e2e -- validate [--strict]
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
  /** The `e2e` directory whose specs `list` and `validate` read. */
  e2eDir: string
  loaders: Loaders
}

export const defaultDeps: CliDeps = {
  log: line => {
    console.log(line)
  },
  worldsDir: join(E2E_DIR, 'fixtures', 'worlds'),
  apiKeysPath: join(E2E_DIR, 'fixtures', 'stack', 'apiKeys.json'),
  openContext: async opts => await openNodeContext(opts),
  fetch,
  loadSpec: path => require(path).world,
  e2eDir: E2E_DIR,
  loaders: defaultLoaders
}

/** Flags that take no value. */
const BOOLEAN_FLAGS = ['--json', '--strict']

/** Splits `--name value` pairs and value-less flags from the positional arguments. */
export function parseArgs(argv: string[]): {
  args: string[]
  flags: Record<string, string>
} {
  const args: string[] = []
  const flags: Record<string, string> = {}
  for (let i = 0; i < argv.length; ++i) {
    const arg = argv[i]
    if (BOOLEAN_FLAGS.includes(arg)) {
      flags[arg.slice(2)] = 'true'
    } else if (arg.startsWith('--')) {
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

/** Prints every spec's `<id>#<scenario>`, with its surfaces and worlds. */
function listCommand(flags: Record<string, string>, deps: CliDeps): number {
  const { specs, problems } = validateTree(deps.e2eDir, false, deps.loaders)
  const rows = specs.flatMap(({ spec }) =>
    Object.keys(spec.scenarios).map(scenario => ({
      id: `${spec.id}#${scenario}`,
      surfaces: Object.keys(spec.surfaces),
      worlds: spec.worlds ?? []
    }))
  )
  if (flags.json === 'true') {
    deps.log(JSON.stringify(rows, null, 2))
  } else {
    for (const row of rows) {
      deps.log(
        `${row.id}  ${row.surfaces.join(',')}  worlds: ${
          row.worlds.length > 0 ? row.worlds.join(',') : '-'
        }`
      )
    }
  }
  for (const problem of problems) deps.log(`problem: ${problem}`)
  return problems.length === 0 ? 0 : 1
}

/** Checks every spec, and with `--strict` lints tests and rigs too. */
function validateCommand(flags: Record<string, string>, deps: CliDeps): number {
  const strict = flags.strict === 'true'
  const { specs, problems } = validateTree(deps.e2eDir, strict, deps.loaders)
  for (const problem of problems) deps.log(problem)
  deps.log(
    `${specs.length} specs, ${problems.length} problems${
      strict ? ' (strict)' : ''
    }`
  )
  return problems.length === 0 ? 0 : 1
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
    if (command === 'list') return listCommand(flags, deps)
    if (command === 'validate') return validateCommand(flags, deps)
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
