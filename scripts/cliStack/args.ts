/** The arguments of `npm run test:cli:stack`; README.md lists them. */
import { isStackName, STACK_POOL_SIZE } from '../../src/cli/engine/stackName'
import type { Group } from './groups'

const DEFAULT_JOBS = 4
const DEFAULT_ENGINES = 8

interface RunArgs {
  list: false
  stack: string
  /** The groups to run, in the order they load. */
  groups: Group[]
  /** True when every group runs, so every claimed command must be proven. */
  full: boolean
  jobs: number
  engines: number
  out?: string
}

export type SuiteArgs = { list: true } | RunArgs

/** Bad arguments, which exit 2. */
export class ArgsError extends Error {}

const VALUE_FLAGS = ['--stack', '--only', '--jobs', '--engines', '--out']

/** Reads `--flag=value` and `--flag value` alike. */
function readFlags(argv: string[]): Map<string, string> {
  const flags = new Map<string, string>()
  for (let i = 0; i < argv.length; i++) {
    const [flag, ...rest] = argv[i].split('=')
    if (flags.has(flag)) throw new ArgsError(`${flag} is given twice`)
    if (flag === '--list' && rest.length === 0) {
      flags.set(flag, '')
      continue
    }
    if (!VALUE_FLAGS.includes(flag)) {
      throw new ArgsError(`Unknown argument: ${argv[i]}`)
    }
    const value = rest.length > 0 ? rest.join('=') : argv[++i]
    if (value == null || value === '' || value.startsWith('--')) {
      throw new ArgsError(`${flag} requires a value`)
    }
    flags.set(flag, value)
  }
  return flags
}

function readCount(flag: string, text: string | undefined): number | undefined {
  if (text == null) return undefined
  if (!/^[1-9]\d*$/.test(text)) {
    throw new ArgsError(`${flag} must be a whole number of 1 or more: ${text}`)
  }
  return Number(text)
}

export function parseSuiteArgs(argv: string[], loaded: Group[]): SuiteArgs {
  const flags = readFlags(argv)

  const stack = flags.get('--stack')
  if (stack != null && !isStackName(stack)) {
    throw new ArgsError(
      `Invalid --stack "${String(stack)}": expected p01 to p${STACK_POOL_SIZE}`
    )
  }

  const names = loaded.map(group => group.name)
  const only = flags.get('--only')?.split(',')
  for (const name of only ?? []) {
    if (!names.includes(name)) {
      throw new ArgsError(
        `No group named "${name}". The groups are: ${names.join(', ')}`
      )
    }
  }
  const groups = loaded.filter(({ name }) => only?.includes(name) ?? true)

  const needed = Math.max(0, ...groups.map(group => group.engines))
  const engines = readCount('--engines', flags.get('--engines'))
  if (engines != null && engines < needed) {
    const largest = groups.find(group => group.engines === needed)
    throw new ArgsError(
      `--engines must be at least ${needed}, which the ${largest?.name} group needs`
    )
  }

  const jobs = readCount('--jobs', flags.get('--jobs')) ?? DEFAULT_JOBS

  if (flags.has('--list')) return { list: true }
  if (stack == null) {
    throw new ArgsError('--stack is required, e.g. --stack p07')
  }
  return {
    list: false,
    stack,
    groups,
    full: only == null,
    jobs,
    engines: engines ?? Math.max(DEFAULT_ENGINES, needed),
    out: flags.get('--out')
  }
}
