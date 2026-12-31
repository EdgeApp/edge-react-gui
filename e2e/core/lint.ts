import { existsSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'

import ts from 'typescript'

import { KEY_EXPORT_COMMANDS, SPEND_COMMANDS } from './cliCalls'
import { type EdgeE2eSpec, isFullCommit } from './e2eSpec'
import { walkFiles } from './files'
import {
  DEFAULT_MAX_DIFFERING_PERCENT,
  goldenPinPath,
  listPinKeys,
  MAX_DIFFERING_PERCENT_LIMIT,
  oldKeyProblem,
  parseGoldenKey,
  readGoldenSuite
} from './goldens'
import { lintSteps } from './stepLint'
import { isSecretWorld } from './worlds'

/** One banned shape in one file. */
export interface LintViolation {
  file: string
  line: number
  rule: string
  text: string
}

interface Rule {
  rule: string
  pattern: RegExp
}

/** How a module is named: `from`, a bare `import`, `require(` or `import(`, across lines too. */
const IMPORT = String.raw`(?:\bfrom|\bimport|\brequire\s*\(|\bimport\s*\()\s*['"]`

const imports = (target: string): RegExp => new RegExp(IMPORT + target + `['"]`)

/** The rule of `RULES` that `e2e/core` is held to as well: it may not import `e2e/runner/`. */
const RUNNER_IMPORT = 'runner-import'

/** The modules of `core/` that only Node loads, which no spec or rig may import. */
const NODE_ONLY = String.raw`core\/(?:worlds|edgeNode)`

/** A string that is a host or URL, not text that happens to mention one. */
const HOST_STRING = String.raw`['"\x60](?:[a-z][a-z0-9+.-]*:\/\/)?`
const HOST_END = String.raw`(?=['"\x60\/:])`

/**
 * What a test or rig may never hold. Tests and rigs describe navigation and
 * expectations only: everything about machines, networks and devices comes
 * from the runner through the context.
 */
const RULES: Rule[] = [
  {
    rule: 'node-import',
    pattern: imports(
      String.raw`(?:node:)?(?:child_process|net|https?|http2|tls|dns|dgram|worker_threads|os|fs|process)(?:\/[\w/]+)?`
    )
  },
  {
    rule: 'edge-core-js',
    pattern: imports(String.raw`edge-core-js(?:\/[^'"]*)?`)
  },
  {
    rule: 'stack-import',
    pattern: imports(String.raw`[^'"]*\/stack(?:\/[^'"]*)?`)
  },
  {
    // The runner imports the harness, never the other way round:
    rule: RUNNER_IMPORT,
    pattern: imports(String.raw`(?:[^'"]*\/)?runner(?:\/[^'"]*)?`)
  },
  {
    // These load edge-core-js, its plugins and Node's resolver hook:
    rule: 'node-tooling-import',
    pattern: imports(String.raw`[^'"]*\/(?:${NODE_ONLY}|cli)(?:\.[cm]?[jt]s)?`)
  },
  {
    // process.env, process?.env, process['env'], and env destructured out of process:
    rule: 'process-env',
    pattern:
      /\bprocess\s*(?:\??\.\s*env\b|(?:\?\.)?\[\s*['"`]env['"`]\s*\])|\{[^}]*\benv\b[^}]*\}\s*=\s*process\b/
  },
  {
    // `process` handed on or aliased, or reached through the global object,
    // which would reach env another way:
    rule: 'process-alias',
    pattern:
      /(?:[=(,:]|\breturn\b)\s*process\b(?!\s*(?:\??\.|\[))|\b(?:globalThis|global)\b(?:\s+as\s+[^)]+\))?\s*(?:\??\.\s*process\b|\[\s*['"`]process['"`])|(?:[=(,:]|\breturn\b)\s*\(?\s*(?:globalThis|global)\b(?!\s*(?:\s+as\s+[^)]+\))?\s*(?:\??\.|\[))/
  },
  {
    rule: 'app-id',
    pattern: /['"`](?:com|co|org|io|app|net)\.[a-z0-9-]+(?:\.[a-z0-9-]+)+['"`]/i
  },
  {
    // A URL anywhere, or a string that is a host; `ctx.app` and selector text
    // that mentions a domain are neither:
    rule: 'hostname',
    pattern: new RegExp(
      String.raw`\b[a-z][a-z0-9+.-]*:\/\/[^\s'"\x60]+|` +
        HOST_STRING +
        String.raw`(?:localhost|[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|app|co|net|org|io|dev|local|test))` +
        HOST_END,
      'i'
    )
  },
  {
    // A string that is an IP; a version such as 4.21.0.1 inside text is not:
    rule: 'ip',
    pattern: new RegExp(
      HOST_STRING + String.raw`(?:\d{1,3}\.){3}\d{1,3}` + HOST_END
    )
  },
  {
    rule: 'port',
    pattern:
      /\bport\s*[:=]\s*\d{2,5}\b|\b(?:localhost|[\w-]+(?:\.[\w-]+)+):\d{2,5}\b|['"`][a-z][\w.-]*:\d{2,5}(?=['"`/])/i
  },
  {
    rule: 'device-id',
    pattern:
      /\b(?:[0-9A-F]{8}-[0-9A-F]{16}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}|[0-9a-f]{40}|(?=[0-9A-Z]*\d)(?=[0-9A-Z]*[A-Z])[0-9A-Z]{10,16})\b/
  },
  {
    // A quoted path whose first segment is a word, such as the spec id
    // 'navigation/home/shortcuts', is not one; '/mnt/home/ann',
    // '../home/ann' and an unquoted navigation/home/shortcuts are:
    rule: 'home-path',
    pattern: /(?:\/Users\/|(?<!['"`]\w[\w-]*(?:\/[\w-]+)*)\/home\/|['"`]~\/)/
  }
]

/** Rules a selector's own value is exempt from: visible text or an element id is neither a host nor a device. */
const SELECTOR_EXEMPT = ['hostname', 'ip', 'device-id']
const SELECTOR_VALUE =
  /(?:\b|['"`])(?:text|textContains|textRegex|id)['"`]?\s*:\s*['"`]?$/
/** Calls whose `text` or `link` goes to the app, not to a selector. */
const NOT_SELECTOR_CALLS = new Set(['inputText', 'openLink'])

/** The name of the call whose unclosed `(` is nearest before `index`, if any. */
function enclosingCall(text: string, index: number): string | undefined {
  let depth = 0
  for (let i = index - 1; i >= 0; i--) {
    const char = text[i]
    if (char === ')') depth++
    else if (char === '(') {
      if (depth === 0) return /([\w$]+)\s*$/.exec(text.slice(0, i))?.[1]
      depth--
    }
  }
  return undefined
}

/** Whether a match at `index` is a selector's own text or id, as typed text and links are not. */
function isSelectorValue(text: string, index: number): boolean {
  const before = text.slice(Math.max(0, index - 40), index)
  if (!SELECTOR_VALUE.test(before)) return false
  const call = enclosingCall(text, index)
  return call == null || !NOT_SELECTOR_CALLS.has(call)
}

/** Whether a match at `index` is a commit in a spec's `builds`, which names builds, not devices. */
const isBuildCommit = (text: string, index: number, found: string): boolean =>
  isFullCommit(found) &&
  /\bbuilds\s*:\s*\{[^{}]*:\s*['"`]$/.test(text.slice(0, index))

/** Checks one file's text against every rule, across line breaks, reporting each match's line. */
export function lintText(file: string, text: string): LintViolation[] {
  const out: LintViolation[] = []
  for (const { rule, pattern } of RULES) {
    const global = new RegExp(
      pattern.source,
      pattern.flags.replace('g', '') + 'g'
    )
    for (const match of text.matchAll(global)) {
      if (
        SELECTOR_EXEMPT.includes(rule) &&
        isSelectorValue(text, match.index ?? 0)
      )
        continue
      if (
        rule === 'device-id' &&
        isBuildCommit(text, match.index ?? 0, match[0])
      )
        continue
      const line = text.slice(0, match.index).split('\n').length
      out.push({ file, line, rule, text: match[0] })
    }
  }
  return out.sort((a, b) => a.line - b.line)
}

const isNodeOnly = (file: string): boolean =>
  new RegExp(`^${NODE_ONLY}\\.[cm]?[jt]sx?$`).test(file.split(sep).join('/'))

/** A unit test's file, beside what it tests. */
const UNIT_TEST = /\.test\.[cm]?[jt]sx?$/

/** The bracket that closes each opening one. */
const CLOSING: Record<string, string> = { '(': ')', '{': '}', '[': ']' }

/** The text between an opening bracket at `start` and its match, or undefined. */
function balanced(text: string, start: number): string | undefined {
  const open = text[start]
  const close = CLOSING[open]
  let depth = 0
  for (let i = start; i < text.length; ++i) {
    if (text[i] === open) ++depth
    else if (text[i] === close && --depth === 0) return text.slice(start, i + 1)
  }
}

/** A checkpoint call in a test file: its id, its line and its argument text. */
export interface CheckpointCall {
  id: string
  line: number
  args: string
}

/** Every `checkpoint('<id>', …)` call in a file's text. */
export function checkpointCalls(text: string): CheckpointCall[] {
  const out: CheckpointCall[] = []
  for (const match of text.matchAll(
    /\bcheckpoint\s*(\()\s*(['"`])([\w-]+)\2/g
  )) {
    const open = (match.index ?? 0) + match[0].indexOf('(')
    out.push({
      id: match[3],
      line: text.slice(0, match.index).split('\n').length,
      args: balanced(text, open) ?? text.slice(open)
    })
  }
  return out
}

/** The options a checkpoint states that could never be judged. */
export function lintCheckpoints(file: string, text: string): LintViolation[] {
  const out: LintViolation[] = []
  for (const call of checkpointCalls(text)) {
    const at = (rule: string, detail: string): void => {
      out.push({ file, line: call.line, rule, text: `${call.id}: ${detail}` })
    }
    if (
      /\bcompare\s*:\s*['"`]ai['"`]/.test(call.args) &&
      !/\bprompt\s*:/.test(call.args)
    ) {
      at('ai-without-prompt', "compare: 'ai' needs a prompt")
    }
    if (
      /\bscreenshot\s*:\s*false\b/.test(call.args) &&
      /\b(golden|compare)\s*:/.test(call.args)
    ) {
      at(
        'judged-without-screenshot',
        'screenshot: false leaves a golden or an AI check nothing to judge'
      )
    }
    const expectList = /\bexpect\s*:\s*\[/.exec(call.args)
    if (expectList != null) {
      const list =
        balanced(call.args, expectList.index + expectList[0].length - 1) ?? ''
      if (/\boptional\s*:\s*true\b/.test(list)) {
        at(
          'optional-expect',
          'an expect entry is optional, so it can never fail'
        )
      }
    }
    const golden = /\bgolden\s*:\s*\{/.exec(call.args)
    if (golden == null) continue
    const body = balanced(call.args, golden.index + golden[0].length - 1) ?? ''
    const max = /\bmaxDifferingPercent\s*:\s*([\d.]+)/.exec(body)
    if (max == null) continue
    const value = Number(max[1])
    if (value > MAX_DIFFERING_PERCENT_LIMIT) {
      at(
        'golden-tolerance',
        `maxDifferingPercent ${value} is above ${MAX_DIFFERING_PERCENT_LIMIT}`
      )
    } else if (
      value > DEFAULT_MAX_DIFFERING_PERCENT &&
      !/\breason\s*:/.test(body)
    ) {
      at('golden-tolerance', `maxDifferingPercent ${value} needs a reason`)
    }
  }
  return out
}

/** Runs a file's checks; an error in them names the file it came from. */
function checked(file: string, check: () => LintViolation[]): LintViolation[] {
  try {
    return check()
  } catch (error: unknown) {
    throw new Error(`The lint failed on ${file}: ${String(error)}`)
  }
}

/**
 * Lints every `.ts`, `.tsx`, `.js`, `.jsx`, `.mjs`, `.cjs`, `.mts` and `.cts`
 * file under `e2e/tests` and `e2e/rigs` of an `e2e` directory, and holds
 * `e2e/core` to two of its rules: it may not import the runner, and its steps
 * are held to the step rules, since a spec can call whatever it exports. The
 * step rules pass over unit tests, which drive no phone, and the modules of
 * `core/` that no spec may import.
 */
export function lintTree(e2eDir: string): LintViolation[] {
  const sources = (sub: string): string[] =>
    walkFiles(join(e2eDir, sub), name =>
      /\.(?:tsx?|jsx?|mjs|cjs|mts|cts)$/.test(name)
    )
  const specSide = ['tests', 'rigs'].flatMap(sources).flatMap(path => {
    const file = relative(e2eDir, path)
    const text = readFileSync(path, 'utf8')
    return checked(file, () => [
      ...lintText(file, text),
      ...lintCheckpoints(file, text),
      ...(UNIT_TEST.test(file) ? [] : lintSteps(file, text))
    ])
  })
  const core = sources('core').flatMap(path => {
    const file = relative(e2eDir, path)
    const text = readFileSync(path, 'utf8')
    return checked(file, () => [
      ...lintText(file, text).filter(({ rule }) => rule === RUNNER_IMPORT),
      ...(UNIT_TEST.test(file) || isNodeOnly(file) ? [] : lintSteps(file, text))
    ])
  })
  return [...specSide, ...core]
}

/**
 * Every golden pin names a golden checkpoint of a loaded spec: a key that
 * parses (its model, screen size and OS major given, its OS the one its class
 * runs), its scenario,
 * a device class one of the spec's roles needs, and a checkpoint call with
 * that id and a golden in the spec's file. A key in the old form is told how
 * to be renamed.
 */
export function lintGoldens(
  e2eDir: string,
  specs: Array<{ file: string; spec: EdgeE2eSpec }>
): LintViolation[] {
  if (!existsSync(join(e2eDir, 'goldens.json'))) return []
  let directory: string
  try {
    directory = readGoldenSuite(e2eDir).directory
  } catch (error: unknown) {
    return [
      {
        file: 'goldens.json',
        line: 1,
        rule: 'goldens-json',
        text: String(error)
      }
    ]
  }
  const out: LintViolation[] = []
  for (const key of listPinKeys(e2eDir, directory)) {
    const file = goldenPinPath(directory, key)
    const old = oldKeyProblem(key)
    if (old != null) {
      out.push({ file, line: 1, rule: 'old-golden-key', text: old })
      continue
    }
    const parts = parseGoldenKey(key)
    const found = specs.find(({ spec }) => spec.id === parts?.specId)
    const classes = Object.values(found?.spec.surfaces ?? {}).flatMap(
      needs => needs?.devices.map(role => role.needs.class) ?? []
    )
    const call =
      found == null
        ? undefined
        : checkpointCalls(readFileSync(found.file, 'utf8')).find(
            c => c.id === parts?.checkpoint && /\bgolden\s*:/.test(c.args)
          )
    if (
      parts == null ||
      found?.spec.scenarios[parts.scenario] == null ||
      !classes.includes(parts.deviceClass) ||
      call == null
    ) {
      out.push({
        file,
        line: 1,
        rule: 'orphan-golden',
        text: `${key} names no golden checkpoint`
      })
    }
  }
  return out
}

/**
 * The rigs that send, by how the name of their file, or of a folder it is in,
 * starts. A new rig that can spend takes one of these, so that this lint sees
 * it.
 */
const SPEND_RIG = /^(?:swap|send|stake|sweep)/i

/** `core/cliCalls.ts` holds it, beside the commands `ctx.cli` refuses. */
export { SPEND_COMMANDS }

/**
 * The CLI's commands that answer an account's or a wallet's keys, the same
 * set `ctx.cli` refuses every scenario at run time (`KEY_EXPORT_COMMANDS`),
 * and `approve-login-request`, which hands the account's keys to the app
 * that asked. On a secret world either gives away a real account's money,
 * so the lint refuses them, as it does a spend: in `validate --strict`,
 * and in each `run` or lane scenario before it starts (run.ts).
 */
export const KEY_COMMANDS = new Set([
  ...KEY_EXPORT_COMMANDS,
  'approve-login-request'
])

const MODULE_FILES = ['', '.ts', '.tsx', '/index.ts', '/index.tsx']

/** The module a node names: an import, a re-export, `require(…)` or `import(…)`. */
function moduleNameOf(node: ts.Node): ts.StringLiteralLike | undefined {
  let named: ts.Node | undefined
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
    named = node.moduleSpecifier
  } else if (ts.isExternalModuleReference(node)) {
    named = node.expression
  } else if (
    ts.isCallExpression(node) &&
    (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
  ) {
    named = node.arguments[0]
  }
  return named != null && ts.isStringLiteralLike(named) ? named : undefined
}

/**
 * The file an import of `target` reaches, when the walk follows it: a rig, or
 * a helper beside the spec; core/ holds no step that sends.
 */
function followedFile(e2eDir: string, target: string): string | undefined {
  const followed = [
    resolve(e2eDir, 'rigs') + sep,
    resolve(e2eDir, 'tests') + sep
  ]
  const found = MODULE_FILES.map(end => target + end).find(
    at => existsSync(at) && statSync(at).isFile()
  )
  return found != null && followed.some(dir => found.startsWith(dir))
    ? found
    : undefined
}

/** A source file, parsed. */
function parsed(path: string): ts.SourceFile {
  return ts.createSourceFile(
    path,
    readFileSync(path, 'utf8'),
    ts.ScriptTarget.Latest
  )
}

/** A file and every rig or helper it reaches by its imports, as the walk follows them. */
function reachedFrom(e2eDir: string, path: string): Set<string> {
  const files = new Set([path])
  for (const file of files) {
    const visit = (node: ts.Node): void => {
      const name = moduleNameOf(node)
      if (name?.text.startsWith('.') === true) {
        const found = followedFile(e2eDir, resolve(dirname(file), name.text))
        if (found != null) files.add(found)
      }
      ts.forEachChild(node, visit)
    }
    visit(parsed(file))
  }
  return files
}

/** The rule names one walk reports under. */
interface SpendRules {
  spend: string
  keys: string
}

/**
 * Walks each file, and every rig or helper beside a spec it reaches by its
 * imports, refusing an import of a rig that sends, or a string naming a CLI
 * command that spends (`rules.spend`) or that reveals or hands over keys
 * (`rules.keys`).
 */
function lintSpendsFrom(
  e2eDir: string,
  paths: string[],
  rules: SpendRules
): LintViolation[] {
  const rigsDir = resolve(e2eDir, 'rigs') + sep
  const out: LintViolation[] = []
  // Each file once, however many specs reach it. It grows as it is walked:
  const files = new Set(paths)
  for (const path of files) {
    const file = relative(e2eDir, path)
    const root = parsed(path)
    const refuse = (node: ts.Node, text: string, rule = rules.spend): void => {
      const { line } = root.getLineAndCharacterOfPosition(node.getStart(root))
      out.push({ file, line: line + 1, rule, text })
    }
    const visit = (node: ts.Node): void => {
      const name = moduleNameOf(node)
      if (name?.text.startsWith('.') === true) {
        const target = resolve(dirname(path), name.text)
        if (
          target.startsWith(rigsDir) &&
          relative(rigsDir, target)
            .split(sep)
            .some(part => SPEND_RIG.test(part))
        ) {
          refuse(name, `imports ${basename(target)}, a rig that sends`)
        }
        const found = followedFile(e2eDir, target)
        if (found != null) files.add(found)
      } else if (
        name == null &&
        ts.isStringLiteralLike(node) &&
        SPEND_COMMANDS.has(node.text)
      ) {
        refuse(node, `names the CLI command ${node.text}, which spends`)
      } else if (
        name == null &&
        ts.isStringLiteralLike(node) &&
        KEY_COMMANDS.has(node.text)
      ) {
        refuse(
          node,
          `names the CLI command ${node.text}, which gives away keys`,
          rules.keys
        )
      }
      ts.forEachChild(node, visit)
    }
    visit(root)
  }
  return out
}

/**
 * No spec on a secret world spends from it, whose accounts hold real money:
 * neither the spec nor a rig it reaches may import a rig that sends, or name
 * a CLI command that spends (`secret-spend`), or one that reveals or hands
 * over keys (`secret-keys`). A command's name alone is refused, so one
 * held in a constant is caught. Taps that send are not seen here: the runner
 * looks for new outgoing transactions after the lane.
 */
export function lintSecretSpends(
  e2eDir: string,
  specs: Array<{ file: string; spec: EdgeE2eSpec }>
): LintViolation[] {
  return lintSpendsFrom(
    e2eDir,
    specs
      .filter(({ spec }) => (spec.fixtures ?? []).some(isSecretWorld))
      .map(({ file }) => resolve(file)),
    { spend: 'secret-spend', keys: 'secret-keys' }
  )
}

/**
 * Whether a source file reaches for `standingKeys`: a property read
 * (`ctx.standingKeys`), a destructured binding or any other name
 * (`{ standingKeys }`), or an element read (`ctx['standingKeys']`). Any of
 * them counts, so a spec cannot slip past the walk by how it spells the call.
 */
function usesStandingKeys(path: string): boolean {
  const found = (node: ts.Node): boolean =>
    (ts.isIdentifier(node) && node.text === 'standingKeys') ||
    (ts.isElementAccessExpression(node) &&
      ts.isStringLiteralLike(node.argumentExpression) &&
      node.argumentExpression.text === 'standingKeys') ||
    ts.forEachChild(node, found) === true
  return found(parsed(path))
}

/**
 * No spec that takes a standing key (`ctx.standingKeys`) spends from it or
 * reads it back: the walk `lintSecretSpends` makes, under `standing-spend`
 * and `standing-keys`. A spec takes one when it, or any rig or helper it
 * reaches, names `standingKeys`. A standing wallet holds real transactions,
 * and its key is shared by every run that asks for it.
 */
export function lintStandingSpends(
  e2eDir: string,
  specs: Array<{ file: string; spec: EdgeE2eSpec }>
): LintViolation[] {
  // Each file read once, however many specs reach it:
  const named = new Map<string, boolean>()
  return lintSpendsFrom(
    e2eDir,
    specs
      .map(({ file }) => resolve(file))
      .filter(
        path =>
          existsSync(path) &&
          [...reachedFrom(e2eDir, path)].some(file => {
            let uses = named.get(file)
            if (uses == null) named.set(file, (uses = usesStandingKeys(file)))
            return uses
          })
      ),
    { spend: 'standing-spend', keys: 'standing-keys' }
  )
}
