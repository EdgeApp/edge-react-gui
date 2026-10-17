import { execFileSync } from 'child_process'
import { asMaybe, asObject, asValue } from 'cleaners'
import fs from 'fs'
import path from 'path'

import { compareCodeUnits, ROOT_DIR } from './common'

export interface UsageSite {
  file: string
  line: number
  /** The top-level declaration that contains the usage. */
  component: string
  snippet: string
}

/** Lines of code kept on each side of a usage. */
const SNIPPET_RADIUS = 7
const KEY_PATTERN =
  /lstrings\.([A-Za-z0-9_]+)|'([A-Za-z0-9_]+)'|`([A-Za-z0-9_]+)`/g
const DECLARATION_PATTERN =
  /^(?:export )?(?:default )?(?:async )?(?:function\*? ?|const |let |class )([A-Za-z0-9_$]+)/

/**
 * Makes git print a non-ASCII path as it is: the default core.quotePath
 * quotes and escapes it, and the file read that follows then fails.
 */
const PLAIN_PATHS = ['-c', 'core.quotePath=false']

/** The git pathspecs searched for usages: TypeScript under src/, minus the locale files and tests. */
const USAGE_PATHSPECS = [
  ':(glob)src/**/*.ts',
  ':(glob)src/**/*.tsx',
  ':(exclude)src/locales/strings',
  ':(exclude)src/locales/strings-ai',
  ':(exclude)src/locales/context',
  ':(exclude)src/locales/en_US.ts',
  ':(exclude,glob)src/**/__tests__/**'
]

/**
 * Finds every usage of the given string keys in the TypeScript sources under
 * src/ with one git grep pass. A usage is `lstrings.<key>`. A key with no
 * such usage falls back to the places that name it as a quoted or template
 * literal, which is how a dynamic lookup such as `lstrings[err.code]` or a
 * `stringKey: 'key'` table refers to it. A key the code builds at runtime
 * is not found: FiatListModal.tsx and DefaultFiatSettingScene.tsx look up
 * `currency_label_${item.value}`, so each currency_label_<code> key gets
 * no sites and its context entry says unused. For any other key a literal is a
 * route name, union member or action type that happens to match, so it does
 * not count. Untracked files are searched (git still skips ignored ones), so
 * code not yet committed counts. The locale files themselves, tests and docs
 * do not count as usage. Each key's sites are in file and line order, the
 * same whether a file is tracked or not. `root` is the repository to search,
 * the app's own unless a test passes another.
 */
export function findUsageSites(
  keys: Set<string>,
  root: string = ROOT_DIR
): Map<string, UsageSite[]> {
  const output = grepUsages(root)
  const grepLines = output.split('\n').filter(grepLine => grepLine !== '')
  const parsed = grepLines.flatMap(grepLine => {
    const match = /^([^:]+):(\d+):(.*)$/.exec(grepLine)
    return match == null ? [] : [match]
  })
  // Output with no line in file:line:text form would mean no key is used
  // anywhere; stop before every key is described again as unused:
  if (grepLines.length > 0 && parsed.length === 0) {
    throw new Error(`Cannot read the git grep output: ${grepLines[0]}`)
  }

  const directSites = new Map<string, UsageSite[]>()
  const literalSites = new Map<string, UsageSite[]>()
  const fileLines = new Map<string, string[]>()
  for (const match of parsed) {
    const [, file, lineText, content] = match
    const line = parseInt(lineText, 10)

    // Each key on the line, and whether any match was `lstrings.<key>`:
    const lineKeys = new Map<string, boolean>()
    for (const keyMatch of content.matchAll(KEY_PATTERN)) {
      const key = keyMatch[1] ?? keyMatch[2] ?? keyMatch[3]
      if (!keys.has(key)) continue
      lineKeys.set(key, lineKeys.get(key) === true || keyMatch[1] != null)
    }
    if (lineKeys.size === 0) continue

    let lines = fileLines.get(file)
    if (lines == null) {
      lines = fs.readFileSync(path.join(root, file), 'utf8').split('\n')
      fileLines.set(file, lines)
    }
    const site: UsageSite = {
      file,
      line,
      component: enclosingDeclaration(lines, line - 1) ?? path.basename(file),
      snippet: lines
        .slice(Math.max(0, line - 1 - SNIPPET_RADIUS), line + SNIPPET_RADIUS)
        .join('\n')
    }
    for (const [key, direct] of lineKeys) {
      const bucket = direct ? directSites : literalSites
      const keySites = bucket.get(key) ?? []
      keySites.push(site)
      bucket.set(key, keySites)
    }
  }

  const sites = new Map<string, UsageSite[]>(literalSites)
  for (const [key, keySites] of directSites) sites.set(key, keySites)
  for (const keySites of sites.values()) {
    keySites.sort((a, b) => {
      const byFile = compareCodeUnits(a.file, b.file)
      return byFile !== 0 ? byFile : a.line - b.line
    })
  }
  return sites
}

/**
 * The given files that git does not track yet. The usage search counts
 * them, so a stray work-in-progress file changes the keys it names.
 */
export function untrackedFiles(
  files: string[],
  root: string = ROOT_DIR
): string[] {
  const output = execFileSync(
    'git',
    [
      ...PLAIN_PATHS,
      'ls-files',
      '--others',
      '--exclude-standard',
      '--',
      ...USAGE_PATHSPECS
    ],
    { cwd: root, env: gitEnv(), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
  )
  const untracked = new Set(output.split('\n'))
  return files.filter(file => untracked.has(file)).sort(compareCodeUnits)
}

/**
 * The environment for a git command on the repository at `root`, without
 * the GIT_* variables git hands its hooks: inside a hook, GIT_DIR names the
 * repository being committed and would win over `cwd`.
 */
export function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  // child_process leaves undefined values out of the child's environment:
  for (const name of Object.keys(env)) {
    if (name.startsWith('GIT_')) env[name] = undefined
  }
  return env
}

/**
 * Keeps one site per (file, component) pair,
 * since repeats inside one component rarely change the meaning.
 */
export function distinctSites(sites: UsageSite[]): UsageSite[] {
  const seen = new Set<string>()
  return sites.filter(site => {
    const id = `${site.file}#${site.component}`
    if (seen.has(id)) return false
    seen.add(id)
    return true
  })
}

/**
 * The sorted usage files, which feed the context sourceHash. They sort by
 * UTF-16 code unit, so the order and the hash never depend on the process
 * locale.
 */
export function usageFilesOf(sites: UsageSite[]): string[] {
  return [...new Set(sites.map(site => site.file))].sort(compareCodeUnits)
}

/**
 * The git grep lines, `file:line:text`, of every line under the usage
 * pathspecs that names a key-like literal. git grep exits 1 when no line
 * matches, which here means no usage at all.
 */
function grepUsages(root: string): string {
  try {
    // --no-color keeps a color.ui=always or color.grep=always config from
    // wrapping the output in escape codes the parser cannot read:
    return execFileSync(
      'git',
      [
        ...PLAIN_PATHS,
        'grep',
        '--no-color',
        '--untracked',
        '-n',
        '-E',
        "lstrings\\.[A-Za-z0-9_]+|'[A-Za-z0-9_]+'|`[A-Za-z0-9_]+`",
        '--',
        ...USAGE_PATHSPECS
      ],
      {
        cwd: root,
        env: gitEnv(),
        encoding: 'utf8',
        maxBuffer: 256 * 1024 * 1024
      }
    )
  } catch (error: unknown) {
    if (asMaybe(asObject({ status: asValue(1) }))(error) != null) return ''
    throw error
  }
}

function enclosingDeclaration(
  lines: string[],
  index: number
): string | undefined {
  for (let i = index; i >= 0; --i) {
    const match = DECLARATION_PATTERN.exec(lines[i])
    if (match != null) return match[1]
  }
  return undefined
}
