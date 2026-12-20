import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'

import { makeControlClient, readStackHandle } from './core/control'
import { minutesOf } from './core/e2eSpec'
import { openNodeContext } from './core/edgeNode'
import { normalizedNeeds } from './core/harness'
import { checkTree, laneLabel, lanesOf, readLanes } from './core/lanes'
import { writeManifest } from './core/manifest'
import { selectScenarios } from './core/select'
import {
  defaultLoaders,
  type LoadedSpec,
  type Loaders,
  type ValidateReport,
  validateTree
} from './core/validate'
import {
  buildWorld,
  isSecretWorld,
  type OpenContext,
  readApiKeys,
  verifyWorld,
  type WorldSpec,
  writeWorld
} from './core/worlds'
import { isWorldName, readWorld } from './stack/world'

const E2E_DIR = __dirname

/** The runner's commands, which this command line hands to `runner/cli.ts` as typed. */
export const RUNNER_COMMANDS = [
  'run',
  'lane',
  'lanes',
  'stack',
  'build',
  'builds',
  'devices',
  'goldens',
  'secrets'
]

const USAGE = `Usage:
  npm run -s e2e -- list [--surface s] [--json]
  npm run -s e2e -- needs <test file | spec id> --json
  npm run -s e2e -- validate [--strict]
  npm run -s e2e -- manifest
  npm run -s e2e -- select --changed <file>… | --base <ref>
  npm run -s e2e -- world build <world> --stack <handle file> [--api-keys <file>]
  npm run -s e2e -- world verify <world> --stack <handle file> [--api-keys <file>]
  npm run -s e2e -- world capture <world> --stack <id|handle file> --secret --accounts <file> [--as <name>] [--api-keys <file>]
  npm run -s e2e -- ${RUNNER_COMMANDS.join(
    '|'
  )} …   (the runner: e2e/runner/README.md)`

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
  /** The `e2e` directory whose specs the spec commands read. */
  e2eDir: string
  loaders: Loaders
  /** The files changed since a ref, relative to the repository root. */
  changedSince: (ref: string) => string[]
  /** Where the caller typed the command, for paths given relative to it. */
  cwd: string
  /** The runner's command line, given a runner command and its arguments. */
  runner: (argv: string[]) => Promise<number>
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
  loaders: defaultLoaders,
  // npm runs scripts from the package root, and records where it was called:
  cwd: process.env.INIT_CWD ?? process.cwd(),
  // Loaded only for a runner command, so the authoring commands never load it:
  runner: async argv =>
    await (
      require('./runner/cli') as { main: (argv: string[]) => Promise<number> }
    ).main(argv),
  changedSince: ref =>
    execFileSync('git', ['diff', '--name-only', `${ref}...HEAD`], {
      cwd: dirname(E2E_DIR),
      encoding: 'utf8'
    })
      .split('\n')
      .filter(line => line !== '')
}

/** Flags that take no value. */
const BOOLEAN_FLAGS = ['--json', '--secret', '--strict']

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
  if (isSecretWorld(world)) {
    // A build writes accounts.json, with the credentials, into the checkout:
    throw new UsageError(
      `${world} is a secret world, which is captured and never built: world capture`
    )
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

/** Prints every spec's `<id>#<scenario>`, with its surfaces and fixtures. */
function listCommand(flags: Record<string, string>, deps: CliDeps): number {
  const { specs, problems } = validateTree(deps.e2eDir, false, deps.loaders)
  const rows = specs
    .filter(
      ({ spec }) =>
        flags.surface == null ||
        Object.keys(spec.surfaces).includes(flags.surface)
    )
    .flatMap(({ spec }) =>
      Object.keys(spec.scenarios).map(scenario => ({
        id: `${spec.id}#${scenario}`,
        kind: spec.kind,
        surfaces: Object.keys(spec.surfaces),
        fixtures: spec.fixtures ?? [],
        minutes: minutesOf(spec, scenario)
      }))
    )
  if (flags.json === 'true') {
    deps.log(JSON.stringify(rows, null, 2))
  } else {
    for (const row of rows) {
      deps.log(
        `${row.id}  ${row.surfaces.join(',')}  fixtures: ${
          row.fixtures.length > 0 ? row.fixtures.join(',') : '-'
        }`
      )
    }
  }
  for (const problem of problems) deps.log(`problem: ${problem}`)
  return problems.length === 0 ? 0 : 1
}

/**
 * The spec a test file (relative to where the caller typed it) or a spec id
 * names, among the valid ones. When none matches, the problems that name
 * its file say why.
 */
function findSpec(
  target: string,
  { specs, problems }: ValidateReport,
  deps: CliDeps
): LoadedSpec {
  const file = resolve(deps.cwd, target)
  const found = specs.find(
    ({ spec, file: path }) => path === file || spec.id === target
  )
  if (found != null) return found
  const names = [file, join(deps.e2eDir, 'tests', `${target}.e2e.ts`)].map(
    path => `${relative(deps.e2eDir, path)}:`
  )
  for (const problem of problems) {
    if (names.some(name => problem.startsWith(name))) {
      deps.log(`problem: ${problem}`)
    }
  }
  throw new UsageError(`No valid spec ${target}`)
}

/** Prints a spec's needs as the runner reads them. */
function needsCommand(
  target: string | undefined,
  flags: Record<string, string>,
  deps: CliDeps
): number {
  if (target == null || flags.json !== 'true') {
    throw new UsageError(
      `needs takes a test file or spec id, and --json\n${USAGE}`
    )
  }
  const report = validateTree(deps.e2eDir, false, deps.loaders)
  const { spec } = findSpec(target, report, deps)
  deps.log(JSON.stringify(normalizedNeeds(spec), null, 2))
  return 0
}

/** Rewrites `e2e/manifest.json` from the specs. */
function manifestCommand(deps: CliDeps): number {
  const { specs, problems } = validateTree(deps.e2eDir, false, deps.loaders)
  for (const problem of problems) deps.log(`problem: ${problem}`)
  if (problems.length > 0) return 1
  deps.log(`${writeManifest(deps.e2eDir, specs)}: ${specs.length} specs`)
  return 0
}

/**
 * A `--changed` file as an absolute path: relative to where the caller typed
 * it, or to the repository root when only that names a file. A path that
 * names no file in either form is kept as typed, with a warning.
 */
function typedPath(path: string, root: string, deps: CliDeps): string {
  const typed = resolve(deps.cwd, path)
  if (existsSync(typed)) return typed
  const fromRoot = resolve(root, path)
  if (existsSync(fromRoot)) return fromRoot
  deps.log(`warning: ${path} names no file`)
  return typed
}

/** Prints the scenarios the changed files touch, one per line, each with its lane. */
function selectCommand(
  rest: string[],
  flags: Record<string, string>,
  deps: CliDeps
): number {
  const root = dirname(deps.e2eDir)
  let changed: string[]
  if (flags.changed != null) {
    changed = [flags.changed, ...rest].map(path => typedPath(path, root, deps))
  } else if (flags.base != null) {
    // Named from the root, and a deleted file exists in neither form:
    changed = deps.changedSince(flags.base)
  } else {
    throw new UsageError(`select needs --changed or --base\n${USAGE}`)
  }
  const { specs, ...tree } = validateTree(deps.e2eDir, false, deps.loaders)
  const { lanes, ...file } = readLanes(deps.e2eDir)
  const problems = [...tree.problems, ...file.problems]
  for (const problem of problems) deps.log(`problem: ${problem}`)
  for (const id of selectScenarios(specs, changed, root)) {
    const labels = lanesOf(lanes, id).map(laneLabel)
    deps.log(`${id}  ${labels.length > 0 ? labels.join(', ') : '(no lane)'}`)
  }
  return problems.length === 0 ? 0 : 1
}

/**
 * Checks every spec and `lanes.json`, and with `--strict` also lints tests and rigs, checks
 * that every golden pin names a golden checkpoint, and that `manifest.json`
 * matches the specs.
 */
function validateCommand(flags: Record<string, string>, deps: CliDeps): number {
  const strict = flags.strict === 'true'
  const { specs, problems } = checkTree(deps.e2eDir, strict, deps.loaders)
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
  if (RUNNER_COMMANDS.includes(argv[0])) return await deps.runner(argv)
  try {
    const { args, flags } = parseArgs(argv)
    const [command, ...rest] = args
    if (command === 'world') {
      // The runner holds what a secret world needs: the testing Space, and
      // the redactor its credentials go through.
      const [verb, world = ''] = rest
      if (verb === 'capture' || (verb === 'verify' && isSecretWorld(world))) {
        return await deps.runner(argv)
      }
      return await worldCommand(rest[0], rest[1], flags, deps)
    }
    if (command === 'list') return listCommand(flags, deps)
    if (command === 'needs') return needsCommand(rest[0], flags, deps)
    if (command === 'validate') return validateCommand(flags, deps)
    if (command === 'manifest') return manifestCommand(deps)
    if (command === 'select') return selectCommand(rest, flags, deps)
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
  // What Node exits with when nothing is left to wait for and the command has
  // not answered. Its own default, 0, would say the command passed:
  process.exitCode = 3
  main(process.argv.slice(2)).then(
    code => process.exit(code),
    (error: unknown) => {
      console.error(error)
      process.exit(3)
    }
  )
}
