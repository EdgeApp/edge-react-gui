import {
  asArray,
  asBoolean,
  asJSON,
  asObject,
  asOptional,
  asString,
  asUnknown,
  asValue,
  type Cleaner
} from 'cleaners'
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'

export const ROOT_DIR = path.resolve(__dirname, '../..')
export const ENGLISH_PATH = path.join(ROOT_DIR, 'src/locales/strings/enUS.json')
export const STRINGS_DIR = path.join(ROOT_DIR, 'src/locales/strings')
export const CONTEXT_PATH = path.join(
  ROOT_DIR,
  'src/locales/context/enUS.context.json'
)
export const AI_STRINGS_DIR = path.join(ROOT_DIR, 'src/locales/strings-ai')

export const asStringMap = asObject(asString)
export type StringMap = ReturnType<typeof asStringMap>

export const asLengthHint = asValue('button', 'label', 'paragraph')
export type LengthHint = ReturnType<typeof asLengthHint>

/**
 * One entry of src/locales/context/enUS.context.json,
 * which tells translators what a string means and where it shows.
 */
export const asContextEntry = asObject({
  description: asString,
  uiLocation: asString,
  placeholders: asObject(asString),
  lengthHint: asLengthHint,
  usageFiles: asArray(asString),
  reuseWarning: asOptional(
    asObject({ sites: asArray(asString), reason: asString })
  ),
  unused: asBoolean,
  sourceHash: asString
})
export type ContextEntry = ReturnType<typeof asContextEntry>

export const asContextStore = asObject(asContextEntry)
export type ContextStore = ReturnType<typeof asContextStore>

/**
 * Matches sprintf-js conversion tokens such as %s, %1$s, %d and %%.
 */
const SPRINTF_TOKEN =
  /%(?:[1-9]\d*\$)?\+?(?:0|'[^$])?-?\d*(?:\.\d+)?[b-gijostTuvxX]|%%/g
/** A sprintf token that names its argument, such as %1$s. */
const POSITIONAL_TOKEN = /^%[1-9]\d*\$/

/**
 * Matches the markers parseLinkedText splits a string on, such as
 * {{link}} and {{/link}}.
 */
const MARKER_TOKEN = /\{\{\/?[A-Za-z0-9_]+\}\}/g

export function readJsonFile<T>(filePath: string, cleaner: Cleaner<T>): T {
  return asJSON(cleaner)(fs.readFileSync(filePath, 'utf8'))
}

export function readJsonFileOr<T>(
  filePath: string,
  cleaner: Cleaner<T>,
  fallback: T
): T {
  if (!fs.existsSync(filePath)) return fallback
  return readJsonFile(filePath, cleaner)
}

export function writeJsonFile(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n')
}

export function sha256(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex')
}

/**
 * The context entry's sourceHash: the English value and the sorted usage
 * files. A key is described and translated again when it changes.
 */
export function contextSourceHash(
  english: string,
  usageFiles: string[]
): string {
  return sha256(english + '\n' + usageFiles.join('\n'))
}

/** Orders strings by UTF-16 code unit, the same in every process locale. */
export function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/**
 * The sprintf tokens in a string, sorted, so two strings can be compared
 * for the same set and count of tokens.
 */
export function sprintfTokens(text: string): string[] {
  return [...(text.match(SPRINTF_TOKEN) ?? [])].sort(compareCodeUnits)
}

/**
 * The {{link}}-style markers in a string, in order: parseLinkedText needs
 * each opening marker before its closing one.
 */
export function markerTokens(text: string): string[] {
  return [...(text.match(MARKER_TOKEN) ?? [])]
}

/**
 * Explains how a translation breaks the English placeholders, {{link}}
 * markers or line breaks, or returns undefined when all of them match.
 */
export function placeholderProblem(
  english: string,
  translation: string
): string | undefined {
  if (placeholderSignature(english) !== placeholderSignature(translation)) {
    const expected = sprintfTokens(english).join(' ')
    const actual = sprintfTokens(translation).join(' ')
    return `placeholders [${expected}] became [${actual}]`
  }
  const expectedMarkers = markerTokens(english).join(' ')
  const actualMarkers = markerTokens(translation).join(' ')
  if (expectedMarkers !== actualMarkers) {
    return `markers [${expectedMarkers}] became [${actualMarkers}]`
  }
  const expectedLines = countNewlines(english)
  const actualLines = countNewlines(translation)
  if (expectedLines !== actualLines) {
    return `${expectedLines} newlines became ${actualLines}`
  }
  return undefined
}

/**
 * Parses the JSON object in a model reply, tolerating code fences or prose
 * around it. Each top-level `{` span, up to the brace that closes it, is
 * tried in turn, so a brace in a note before or after the object, such as
 * a {{link}} marker, is skipped. A span that fails to parse is skipped
 * whole: a malformed object never yields one of the objects nested in it.
 * The search stops at a `{` that never closes. When nothing parses, the
 * error names the last parse error or the unclosed brace.
 */
export function extractJsonObject(reply: string): unknown {
  let problem = 'no { in the reply'
  for (let start = reply.indexOf('{'); start >= 0; ) {
    const end = closingBrace(reply, start)
    if (end < 0) {
      problem = `the { at offset ${start} never closes`
      break
    }
    try {
      return asJSON(asUnknown)(reply.slice(start, end + 1))
    } catch (error: unknown) {
      problem = `the object at offset ${start} does not parse: ${String(
        error instanceof Error ? error.message : error
      )}`
    }
    start = reply.indexOf('{', end + 1)
  }
  throw new Error(
    `No JSON object in reply (${problem}): ${reply.slice(0, 200)}`
  )
}

export function chunk<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = []
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size))
  }
  return chunks
}

/**
 * Maps over items with at most `limit` promises in flight,
 * keeping the result order.
 */
export async function mapPool<T, R>(
  items: T[],
  limit: number,
  callback: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++
      results[index] = await callback(items[index], index)
    }
  }
  const workers: Array<Promise<void>> = []
  for (let i = 0; i < Math.min(limit, items.length); ++i) workers.push(worker())
  await Promise.all(workers)
  return results
}

/**
 * Reads `--name value` and `--flag` style arguments.
 */
export function parseArgs(argv: string[]): Map<string, string> {
  const args = new Map<string, string>()
  for (let i = 0; i < argv.length; ++i) {
    const arg = argv[i]
    if (!arg.startsWith('--')) throw new Error(`Unexpected argument ${arg}`)
    const value = argv[i + 1]
    if (value == null || value.startsWith('--')) {
      args.set(arg.slice(2), 'true')
    } else {
      args.set(arg.slice(2), value)
      ++i
    }
  }
  return args
}

export function intArg(
  args: Map<string, string>,
  name: string
): number | undefined {
  const value = args.get(name)
  if (value == null) return undefined
  const number = parseInt(value, 10)
  if (!Number.isInteger(number) || number <= 0) {
    throw new Error(`--${name} must be a positive integer`)
  }
  return number
}

/**
 * What a translation must keep of a string's sprintf tokens: every
 * positional token (%1$s) at least once, since sprintf-js formats a
 * repeated one again, and every other token the same number of times,
 * since each one takes the next argument.
 */
function placeholderSignature(text: string): string {
  const tokens = sprintfTokens(text)
  const positional = new Set(
    tokens.filter(token => POSITIONAL_TOKEN.test(token))
  )
  const others = tokens.filter(token => !POSITIONAL_TOKEN.test(token))
  return [...positional, '|', ...others].join(' ')
}

function countNewlines(text: string): number {
  return text.split('\n').length - 1
}

/**
 * The index of the `}` that closes the `{` at `start`, not counting braces
 * inside JSON strings, or -1 when the text ends first.
 */
function closingBrace(text: string, start: number): number {
  let depth = 0
  let inString = false
  for (let index = start; index < text.length; ++index) {
    const char = text[index]
    if (inString) {
      if (char === '\\') ++index
      else if (char === '"') inString = false
    } else if (char === '"') inString = true
    else if (char === '{') ++depth
    else if (char === '}') {
      --depth
      if (depth === 0) return index
    }
  }
  return -1
}
