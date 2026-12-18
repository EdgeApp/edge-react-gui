import { asBoolean, asMaybe, asObject, asString, asUnknown } from 'cleaners'

import {
  asLengthHint,
  type ContextEntry,
  contextSourceHash,
  type ContextStore,
  type LengthHint,
  mapPool,
  type StringMap
} from './common'
import { choiceOf, type JevClient, noulOf } from './jev'
import { errorMessage } from './llm'
import { distinctSites, usageFilesOf, type UsageSite } from './usage'

/**
 * What the model writes for one key. Only the description and uiLocation
 * are required: an optional field of the wrong shape (an off-list lengthHint,
 * a placeholder note that is not a string) is dropped, not the whole entry.
 * `modelContextsOf` reports each dropped field for the caller to log.
 */
export const asModelContext = asObject({
  description: asString,
  uiLocation: asString,
  placeholders: asMaybe(asObject(asMaybe(asString)), () => ({})),
  reuseReason: asMaybe(asString),
  lengthHint: asMaybe(asLengthHint),
  sameMeaning: asMaybe(asBoolean)
})
export type ModelContext = ReturnType<typeof asModelContext>

/** A key whose English or usage files changed since its entry was written. */
export interface PendingKey {
  key: string
  english: string
  sites: UsageSite[]
  /** One site per file and component, which the model and Jev see. */
  distinct: UsageSite[]
  usageFiles: string[]
  sourceHash: string
}

/** What Jev said about one key. */
export interface JevContext {
  /** Set when Jev was asked for the length hint. */
  lengthHint?: LengthHint
  /** Sites from pairs Jev scored as different meanings. */
  reuseSites: string[]
}

/**
 * Which model decides lengthHint and reuseWarning in this run.
 * A key Jev was not asked about, or whose Jev call failed, falls back to
 * Claude for both.
 */
export interface FieldSources {
  lengthFromJev: boolean
  reuseFromJev: boolean
}

/** The Jev questions one key needs. */
export interface JevAsk {
  length: boolean
  reuse: boolean
}

/** One key as the describe request shows it to Claude. */
export interface ModelItem {
  key: string
  english: string
  siteCount: number
  sites: Array<{ file: string; line: number; component: string; code: string }>
  askLengthHint?: boolean
  askReuse?: boolean
  reuseFlagged?: string[]
}

/** Usage sites shown to the model per key, besides any site Jev flagged. */
export const MODEL_SITE_LIMIT = 3
/** Usage sites compared pairwise by Jev per key (6 pairs). */
export const JEV_SITE_LIMIT = 4
const REUSE_THRESHOLD = 0.5
const JEV_CONCURRENCY = 8

const LENGTH_CRITERIA: Record<LengthHint, string> = {
  button: 'A short action label on a button, tab, menu item or link',
  label: 'A short title, heading, field label, column header or status word',
  paragraph:
    'A sentence or longer: a message, description, error, warning or explanation'
}

/**
 * Keeps every entry whose sourceHash still matches its English and usage
 * files, and lists the rest as pending, in enUS order. The usage files are
 * those of the first JEV_SITE_LIMIT distinct sites, the code Claude and Jev
 * read: a use added past them changes neither that evidence nor the entry.
 * A key with fewer distinct sites hashes every file it is used in.
 * `work` is the pending keys this run describes, the first `limit` of them
 * when a limit is given. A pending key past the limit keeps its previous
 * entry, if it has one, and stays pending for a later run.
 */
export function planContext(
  english: StringMap,
  oldStore: ContextStore,
  sitesByKey: Map<string, UsageSite[]>,
  limit?: number
): { store: ContextStore; pending: PendingKey[]; work: PendingKey[] } {
  const store: ContextStore = {}
  const pending: PendingKey[] = []
  for (const key of Object.keys(english)) {
    const sites = sitesByKey.get(key) ?? []
    const distinct = distinctSites(sites)
    const usageFiles = usageFilesOf(distinct.slice(0, JEV_SITE_LIMIT))
    const sourceHash = contextSourceHash(english[key], usageFiles)
    const oldEntry = oldStore[key]
    if (oldEntry?.sourceHash === sourceHash) {
      store[key] = oldEntry
      continue
    }
    pending.push({
      key,
      english: english[key],
      sites,
      distinct,
      usageFiles,
      sourceHash
    })
  }
  const work = limit == null ? pending : pending.slice(0, limit)
  for (const item of pending.slice(work.length)) {
    const previous = oldStore[item.key]
    if (previous != null) store[item.key] = previous
  }
  return { store, pending, work }
}

/**
 * The questions Jev answers for one key. Reuse needs two distinct sites to
 * compare, and the length question is asked only when this run takes the
 * hint from Jev or compares Jev with Claude.
 */
export function jevQuestionsFor(item: PendingKey, ask: JevAsk): JevAsk {
  return { length: ask.length, reuse: ask.reuse && item.distinct.length > 1 }
}

/**
 * Asks Jev about every key that needs a question, at most 8 at a time.
 * A key whose Jev call fails is logged and left out of the result, so
 * Claude decides its fields instead, and the run goes on.
 */
export async function screenWithJev(
  work: PendingKey[],
  jev: Pick<JevClient, 'ask'>,
  ask: JevAsk
): Promise<Map<string, JevContext>> {
  const result = new Map<string, JevContext>()
  const failed: string[] = []
  await mapPool(work, JEV_CONCURRENCY, async item => {
    const questions = jevQuestionsFor(item, ask)
    if (!questions.length && !questions.reuse) return
    try {
      result.set(item.key, await askJevContext(jev, item, questions))
    } catch (error: unknown) {
      failed.push(item.key)
      console.warn(`Jev failed on ${item.key}: ${errorMessage(error)}`)
    }
  })
  if (failed.length > 0) {
    console.warn(
      `Jev failed on ${failed.length} keys; Claude decides their fields.`
    )
  }
  return result
}

/**
 * Asks Jev for the length hint and whether each pair of the first
 * JEV_SITE_LIMIT distinct sites shares one meaning, as `questions` says.
 */
export async function askJevContext(
  jev: Pick<JevClient, 'ask'>,
  item: PendingKey,
  questions: JevAsk
): Promise<JevContext> {
  const sites = item.distinct.slice(0, JEV_SITE_LIMIT)
  let lengthHint: LengthHint | undefined
  if (questions.length) {
    const lengthState = [
      `English UI string: "${item.english}"`,
      ...sites
        .slice(0, 2)
        .map(site => `Code that shows it (${site.file}):\n${site.snippet}`)
    ].join('\n\n')
    const lengthAnswers = await jev.ask(lengthState, {
      length: {
        type: 'choice',
        instructions: 'What kind of UI text is this string?',
        criteria: LENGTH_CRITERIA
      }
    })
    lengthHint =
      asMaybe(asLengthHint)(choiceOf(lengthAnswers.length)) ?? 'label'
  }

  const reuseSites = new Set<string>()
  if (questions.reuse) {
    for (let i = 0; i < sites.length; ++i) {
      for (let j = i + 1; j < sites.length; ++j) {
        const state = [
          `English UI string: "${item.english}"`,
          `Usage A (${siteLabel(sites[i])}):\n${sites[i].snippet}`,
          `Usage B (${siteLabel(sites[j])}):\n${sites[j].snippet}`
        ].join('\n\n')
        const answers = await jev.ask(state, {
          same: {
            type: 'noul',
            instructions:
              'The English string has the same meaning in usage A and usage B, so one translation fits both.'
          }
        })
        if (noulOf(answers.same) < REUSE_THRESHOLD) {
          reuseSites.add(siteLabel(sites[i]))
          reuseSites.add(siteLabel(sites[j]))
        }
      }
    }
  }
  return { lengthHint, reuseSites: [...reuseSites] }
}

/**
 * The item Claude sees for one key: its first MODEL_SITE_LIMIT distinct
 * sites plus any other site Jev flagged, so Claude reads the code of every
 * site it is asked to judge. A field Jev did not answer for this key is
 * asked of Claude.
 */
export function modelItem(
  item: PendingKey,
  jevContext: JevContext | undefined,
  sources: FieldSources
): ModelItem {
  const lengthFromJev = sources.lengthFromJev && jevContext?.lengthHint != null
  const reuseFromJev = sources.reuseFromJev && jevContext != null
  const reuseFlagged = reuseFromJev ? jevContext.reuseSites : []
  const flagged = new Set(reuseFlagged)
  return {
    key: item.key,
    english: item.english,
    siteCount: item.sites.length,
    sites: item.distinct
      .filter(
        (site, index) =>
          index < MODEL_SITE_LIMIT || flagged.has(siteLabel(site))
      )
      .map(site => ({
        file: site.file,
        line: site.line,
        component: site.component,
        code: site.snippet
      })),
    ...(lengthFromJev ? {} : { askLengthHint: true }),
    ...(!reuseFromJev && item.distinct.length > 1 ? { askReuse: true } : {}),
    ...(reuseFlagged.length > 0 ? { reuseFlagged } : {})
  }
}

/**
 * The context entry for one described key. Jev's answers win where this
 * run takes the field from Jev and Jev answered for the key; Claude reviews
 * the sites Jev flags and clears the false alarms.
 */
export function buildEntry(
  item: PendingKey,
  model: ModelContext,
  jevContext: JevContext | undefined,
  sources: FieldSources
): ContextEntry {
  const lengthHint =
    sources.lengthFromJev && jevContext?.lengthHint != null
      ? jevContext.lengthHint
      : model.lengthHint
  const reuseSites =
    sources.reuseFromJev && jevContext != null
      ? model.sameMeaning === true
        ? []
        : jevContext.reuseSites
      : model.sameMeaning === false
      ? item.distinct.slice(0, MODEL_SITE_LIMIT).map(siteLabel)
      : []
  const placeholders: Record<string, string> = {}
  for (const [token, note] of Object.entries(model.placeholders)) {
    if (note != null) placeholders[token] = note
  }
  return {
    description: model.description,
    uiLocation: model.uiLocation,
    placeholders,
    lengthHint: lengthHint ?? 'label',
    usageFiles: item.usageFiles,
    reuseWarning:
      reuseSites.length > 0
        ? {
            sites: reuseSites,
            reason: model.reuseReason ?? 'Used with different meanings.'
          }
        : undefined,
    unused: item.sites.length === 0,
    sourceHash: item.sourceHash
  }
}

/** An optional field `asModelContext` dropped, with the value the model sent. */
export interface DroppedField {
  key: string
  field: string
  value: unknown
}

/**
 * The usable entries of a describe reply for the given keys. An entry
 * without a string description or uiLocation is rejected with the cleaner's
 * reason, which the caller logs; its key is retried like a missing one.
 * Each optional field dropped from a kept entry is listed with its raw
 * value, for the caller to log.
 */
export function modelContextsOf(
  keys: string[],
  reply: unknown
): {
  contexts: Map<string, ModelContext>
  rejected: Array<{ key: string; reason: string }>
  dropped: DroppedField[]
} {
  const entries = asObject(asUnknown)(reply)
  const contexts = new Map<string, ModelContext>()
  const rejected: Array<{ key: string; reason: string }> = []
  const dropped: DroppedField[] = []
  for (const key of keys) {
    const entry = entries[key]
    if (entry == null) continue
    let context: ModelContext
    try {
      context = asModelContext(entry)
    } catch (error: unknown) {
      rejected.push({ key, reason: errorMessage(error) })
      continue
    }
    contexts.set(key, context)
    for (const { field, value } of droppedFields(
      asObject(asUnknown)(entry),
      context
    )) {
      dropped.push({ key, field, value })
    }
  }
  return { contexts, rejected, dropped }
}

/**
 * The optional fields present in a raw entry that its cleaned form lacks.
 * A placeholders value that is not an object is one dropped field; inside
 * an object, each note that is not a string is dropped as
 * `placeholders.<token>`.
 */
function droppedFields(
  raw: Record<string, unknown>,
  context: ModelContext
): Array<{ field: string; value: unknown }> {
  const out: Array<{ field: string; value: unknown }> = []
  for (const field of ['reuseReason', 'lengthHint', 'sameMeaning'] as const) {
    if (raw[field] != null && context[field] == null) {
      out.push({ field, value: raw[field] })
    }
  }
  const placeholders = asMaybe(asObject(asUnknown))(raw.placeholders)
  if (placeholders == null) {
    if (raw.placeholders != null) {
      out.push({ field: 'placeholders', value: raw.placeholders })
    }
  } else {
    for (const [token, note] of Object.entries(placeholders)) {
      if (note != null && context.placeholders[token] == null) {
        out.push({ field: `placeholders.${token}`, value: note })
      }
    }
  }
  return out
}

export function siteLabel(site: UsageSite): string {
  return `${site.file}:${site.line} (${site.component})`
}
