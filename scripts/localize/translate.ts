import { asObject, asString, asUnknown, asValue } from 'cleaners'

import {
  chunk,
  type ContextEntry,
  contextSourceHash,
  type ContextStore,
  mapPool,
  placeholderProblem,
  sha256,
  type StringMap
} from './common'
import { choiceOf, type JevClient, type JevQuestion, noulOf } from './jev'
import { errorMessage } from './llm'
import type { LocaleConfig } from './locales'

/**
 * enforce retries and then empties values the Jev gate rejects,
 * report keeps them and only lists the rejections.
 * Placeholder mismatches are always enforced.
 */
export const asGateMode = asValue('enforce', 'report')
export type GateMode = ReturnType<typeof asGateMode>

/**
 * Locale to key to the record of the value in strings-ai: the context
 * sourceHash it was translated from and the sha256 of its English,
 * separated by a space. A record written before the English hash was kept
 * holds the sourceHash alone, and a run that finds its value current adds
 * the English hash.
 */
export const asTranslateState = asObject(asObject(asString))
export type TranslateState = ReturnType<typeof asTranslateState>

export interface StateRecord {
  sourceHash: string
  englishHash: string | undefined
}

export interface Rejection {
  key: string
  english: string
  value: string
  problem: string
  /**
   * missing: no value came back for the key;
   * placeholder: a placeholder, marker or line break broke;
   * gate: Jev rejected the meaning or language.
   */
  kind: 'missing' | 'placeholder' | 'gate'
}

export interface LocaleResult {
  /** The values that passed, by key. */
  values: StringMap
  firstPass: Rejection[]
  /**
   * The retry's rejections. In report mode a gate rejection here flags a
   * retried value that was kept.
   */
  retryPass: Rejection[]
  /** The keys that still failed after the retry. */
  failures: Rejection[]
}

/** How finishLocale validates and retries, injected so tests can stub them. */
export interface FinishSteps {
  gateMode: GateMode
  validate: (keys: string[], values: StringMap) => Promise<Rejection[]>
  retry: (batch: string[], notes: string) => Promise<StringMap>
}

const JEV_LANGUAGES = [
  'English',
  'German',
  'Spanish',
  'French',
  'Italian',
  'Japanese',
  'Korean',
  'Portuguese',
  'Russian',
  'Vietnamese',
  'Chinese',
  'Other'
]
export const BATCH_SIZE = 40
export const CLAUDE_CONCURRENCY = 4
const JEV_CONCURRENCY = 8
const MEANING_THRESHOLD = 0.5

export function parseStateRecord(value: string): StateRecord {
  const [sourceHash, englishHash] = value.split(' ')
  return { sourceHash, englishHash }
}

export function stateRecord(sourceHash: string, english: string): string {
  return `${sourceHash} ${sha256(english)}`
}

/**
 * Splits the enUS keys by their context entry: usable, missing, or stale
 * because the English changed after localize:context described it.
 */
export function checkContext(
  english: StringMap,
  context: ContextStore
): { usable: string[]; missing: string[]; stale: string[] } {
  const usable: string[] = []
  const missing: string[] = []
  const stale: string[] = []
  for (const key of Object.keys(english)) {
    const entry = context[key]
    if (entry == null) missing.push(key)
    else if (
      contextSourceHash(english[key], entry.usageFiles) !== entry.sourceHash
    ) {
      stale.push(key)
    } else usable.push(key)
  }
  return { usable, missing, stale }
}

/**
 * The keys one locale must translate, in the given order: a key whose
 * record is missing or names another sourceHash, or whose value in the
 * locale's strings-ai file is missing or blank while its English is not.
 */
export function pendingKeys(
  usable: string[],
  context: ContextStore,
  done: Record<string, string>,
  existing: StringMap,
  english: StringMap
): string[] {
  return usable.filter(key => {
    const record = done[key]
    return (
      record == null ||
      parseStateRecord(record).sourceHash !== context[key].sourceHash ||
      existing[key] == null ||
      blankForEnglish(existing[key], english[key])
    )
  })
}

/**
 * The prefix shape's requests: the union of every locale's pending keys,
 * in enUS order, cut into batches once, and for each batch the keys each
 * locale wants from it. Each pending key reaches each locale in exactly one
 * batch, however the locales' pending sets differ.
 */
export function prefixBatches(
  pendingByLocale: Map<string, string[]>,
  keyOrder: string[],
  batchSize: number
): Array<{ batch: string[]; wanted: Map<string, string[]> }> {
  const pendingSets = new Map<string, Set<string>>()
  for (const [locale, keys] of pendingByLocale) {
    pendingSets.set(locale, new Set(keys))
  }
  const union = new Set([...pendingByLocale.values()].flat())
  const ordered = keyOrder.filter(key => union.has(key))
  return chunk(ordered, batchSize).map(batch => {
    const wanted = new Map<string, string[]>()
    for (const [locale, keys] of pendingSets) {
      const subset = batch.filter(key => keys.has(key))
      if (subset.length > 0) wanted.set(locale, subset)
    }
    return { batch, wanted }
  })
}

/**
 * The string values of a parsed reply, by key. A value of another type
 * (null, a number, an object) is left out and its key listed in `dropped`,
 * so that only that key goes to the retry, not every key of the request.
 */
export function stringValues(reply: unknown): {
  values: StringMap
  dropped: string[]
} {
  const values: StringMap = {}
  const dropped: string[] = []
  for (const [key, value] of Object.entries(asObject(asUnknown)(reply))) {
    if (typeof value === 'string') values[key] = value
    else dropped.push(key)
  }
  return { values, dropped }
}

/** The reply's values for the requested keys alone. */
export function pickKeys(values: StringMap, keys: string[]): StringMap {
  const picked: StringMap = {}
  for (const key of keys) {
    if (values[key] != null) picked[key] = values[key]
  }
  return picked
}

/**
 * Validates one locale's first pass, retries rejected keys once, and
 * reports the keys that fail again.
 */
export async function finishLocale(
  locale: string,
  pending: string[],
  firstPass: StringMap,
  steps: FinishSteps
): Promise<LocaleResult> {
  const values: StringMap = {}
  const rejections = await steps.validate(pending, firstPass)
  const rejected = enforced(rejections, steps.gateMode)
  for (const key of pending) {
    if (!rejected.has(key)) values[key] = firstPass[key] ?? ''
  }

  const failures: Rejection[] = []
  let retryPass: Rejection[] = []
  if (rejected.size > 0) {
    console.log(`${locale}: retrying ${rejected.size} rejected keys`)
    const retryKeys = [...rejected.keys()]
    const retried: StringMap = {}
    await mapPool(
      chunk(retryKeys, BATCH_SIZE),
      CLAUDE_CONCURRENCY,
      async batch => {
        const notes = batch
          .map(key => `- ${key}: ${rejected.get(key)?.problem ?? ''}`)
          .join('\n')
        Object.assign(retried, pickKeys(await steps.retry(batch, notes), batch))
      }
    )
    retryPass = await steps.validate(retryKeys, retried)
    const stillRejected = enforced(retryPass, steps.gateMode)
    for (const key of retryKeys) {
      const rejection = stillRejected.get(key)
      if (rejection == null) values[key] = retried[key]
      else failures.push(rejection)
    }
  }
  return { values, firstPass: rejections, retryPass, failures }
}

/**
 * What the translate step prints for one locale: the first pass's
 * rejections by kind, a `gate:` line for each Jev flag on a value that was
 * kept (report mode, either pass), and a line for each key that failed
 * after the retry.
 */
export function localeSummary(
  locale: string,
  pending: string[],
  result: LocaleResult,
  merged: { kept: string[]; emptied: string[] },
  gateMode: GateMode
): string[] {
  const counts: Record<Rejection['kind'], number> = {
    missing: 0,
    placeholder: 0,
    gate: 0
  }
  for (const rejection of result.firstPass) ++counts[rejection.kind]
  const lines = [
    `${locale}: ${pending.length - result.failures.length} translated, ` +
      `${counts.missing} missing, ${counts.placeholder} placeholder problems ` +
      `and ${counts.gate} gate rejections on the first pass, ` +
      `${merged.kept.length} kept their previous value and ` +
      `${merged.emptied.length} left empty after the retry`
  ]
  if (gateMode === 'report') {
    const flags = [
      ...result.firstPass.map(rejection => ({ rejection, note: '' })),
      ...result.retryPass.map(rejection => ({ rejection, note: ' (retry)' }))
    ]
    for (const { rejection, note } of flags) {
      if (rejection.kind !== 'gate') continue
      lines.push(`  gate: ${rejection.key}: ${rejection.problem}${note}`)
    }
  }
  const kept = new Set(merged.kept)
  for (const failure of result.failures) {
    const outcome = kept.has(failure.key)
      ? 'kept the previous value'
      : 'left empty'
    lines.push(`  ${failure.key}: ${failure.problem} (${outcome})`)
  }
  return lines
}

/**
 * The locale's strings-ai file after this run, in enUS order. A key that
 * failed keeps its previous value when that value was translated from the
 * same English and still passes the placeholder check, so a failed request
 * never wipes a good translation; otherwise it is written as "". Keys this
 * run did not translate keep their previous values.
 */
export function mergeLocale(
  english: StringMap,
  existing: StringMap,
  done: Record<string, string>,
  result: LocaleResult
): { output: StringMap; kept: string[]; emptied: string[] } {
  const failed = new Set(result.failures.map(failure => failure.key))
  const output: StringMap = {}
  const kept: string[] = []
  const emptied: string[] = []
  for (const key of Object.keys(english)) {
    const value = result.values[key]
    const previous = existing[key]
    if (value != null) output[key] = value
    else if (failed.has(key)) {
      const record = done[key] == null ? undefined : parseStateRecord(done[key])
      const keep =
        previous != null &&
        previous !== '' &&
        record?.englishHash === sha256(english[key]) &&
        placeholderProblem(english[key], previous) == null
      output[key] = keep ? previous : ''
      ;(keep ? kept : emptied).push(key)
    } else if (previous != null) output[key] = previous
  }
  return { output, kept, emptied }
}

/**
 * The locale's records after this run: a new record for each key it
 * translated, the old record for a key that failed, so the next run
 * retries it, the English hash added to an old record whose value is
 * current, and no record for a key enUS no longer has.
 */
export function updateState(
  english: StringMap,
  context: ContextStore,
  done: Record<string, string>,
  pending: string[],
  failures: Rejection[]
): Record<string, string> {
  const translated = new Set(pending)
  for (const failure of failures) translated.delete(failure.key)
  const next: Record<string, string> = {}
  for (const key of Object.keys(english)) {
    const entry = context[key]
    if (translated.has(key)) {
      next[key] = stateRecord(entry.sourceHash, english[key])
      continue
    }
    const record = done[key]
    if (record == null) continue
    const { sourceHash, englishHash } = parseStateRecord(record)
    next[key] =
      englishHash == null &&
      entry != null &&
      sourceHash === entry.sourceHash &&
      contextSourceHash(english[key], entry.usageFiles) === sourceHash
        ? stateRecord(sourceHash, english[key])
        : record
  }
  return next
}

/**
 * Rejects a missing or blank value for non-blank English, checks
 * placeholders, {{link}} markers and line breaks, then asks Jev whether each
 * value keeps the English meaning and is written in the target language.
 */
export async function validateValues(
  keys: string[],
  values: StringMap,
  env: {
    locale: string
    config: LocaleConfig
    english: StringMap
    context: ContextStore
    jev: Pick<JevClient, 'enabled' | 'ask'>
  }
): Promise<Rejection[]> {
  const { locale, config, english, context, jev } = env
  const rejections: Rejection[] = []
  const gateKeys: string[] = []
  for (const key of keys) {
    const value = values[key]
    if (value == null || blankForEnglish(value, english[key])) {
      rejections.push({
        key,
        english: english[key],
        value: value ?? '',
        problem:
          value == null ? 'missing from the reply' : 'empty in the reply',
        kind: 'missing'
      })
      continue
    }
    const problem = placeholderProblem(english[key], value)
    if (problem != null) {
      rejections.push({
        key,
        english: english[key],
        value,
        problem,
        kind: 'placeholder'
      })
    } else gateKeys.push(key)
  }
  if (!jev.enabled) return rejections

  await mapPool(gateKeys, JEV_CONCURRENCY, async key => {
    const value = values[key]
    const checkLanguage =
      config.jevLanguage != null && value.trim() !== english[key].trim()
    const problem = await gateProblem(
      jev,
      config,
      english[key],
      value,
      context[key],
      checkLanguage
    ).catch((error: unknown) => {
      console.warn(`Jev failed on ${locale} ${key}: ${errorMessage(error)}`)
      return undefined
    })
    if (problem != null) {
      rejections.push({
        key,
        english: english[key],
        value,
        problem,
        kind: 'gate'
      })
    }
  })
  return rejections
}

async function gateProblem(
  jev: Pick<JevClient, 'ask'>,
  config: LocaleConfig,
  english: string,
  value: string,
  entry: ContextEntry,
  checkLanguage: boolean
): Promise<string | undefined> {
  const state =
    `English source: "${english}"\n` +
    `Context: ${entry.description}\n` +
    `Translation: "${value}"`
  const questions: Record<string, JevQuestion> = {
    meaning: {
      type: 'noul',
      instructions:
        'The translation conveys the same meaning as the English source.'
    }
  }
  if (checkLanguage) {
    questions.language = {
      type: 'choice',
      instructions: 'Which language is the translation written in?',
      criteria: Object.fromEntries(JEV_LANGUAGES.map(name => [name, null]))
    }
  }
  const answers = await jev.ask(state, questions)
  const problems: string[] = []
  const score = noulOf(answers.meaning)
  if (score < MEANING_THRESHOLD) {
    problems.push(`meaning score ${score.toFixed(2)}`)
  }
  if (answers.language != null) {
    const detected = choiceOf(answers.language)
    if (detected !== config.jevLanguage) {
      problems.push(`language detected as ${detected}`)
    }
  }
  return problems.length > 0 ? problems.join(', ') : undefined
}

/**
 * A value that is blank while its English is not. It counts as missing in
 * a reply, and it makes a key pending in a strings-ai file.
 */
function blankForEnglish(value: string, english: string): boolean {
  return value.trim() === '' && english.trim() !== ''
}

/** The rejections that count: report mode lets gate rejections through. */
function enforced(
  rejections: Rejection[],
  gateMode: GateMode
): Map<string, Rejection> {
  const result = new Map<string, Rejection>()
  for (const rejection of rejections) {
    if (rejection.kind === 'gate' && gateMode === 'report') continue
    result.set(rejection.key, rejection)
  }
  return result
}
