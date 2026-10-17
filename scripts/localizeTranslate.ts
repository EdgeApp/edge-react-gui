import { asMaybe, asObject, asUnknown, asValue } from 'cleaners'
import path from 'path'

import {
  AI_STRINGS_DIR,
  asContextStore,
  asStringMap,
  chunk,
  CONTEXT_PATH,
  type ContextStore,
  ENGLISH_PATH,
  extractJsonObject,
  intArg,
  mapPool,
  parseArgs,
  readJsonFile,
  readJsonFileOr,
  ROOT_DIR,
  type StringMap,
  writeJsonFile
} from './localize/common'
import { JevClient } from './localize/jev'
import { TokenLedger } from './localize/ledger'
import { askClaude, describeBackend, errorMessage } from './localize/llm'
import { LOCALES } from './localize/locales'
import {
  asGateMode,
  asTranslateState,
  BATCH_SIZE,
  checkContext,
  CLAUDE_CONCURRENCY,
  finishLocale,
  type GateMode,
  type LocaleResult,
  localeSummary,
  mergeLocale,
  pendingKeys,
  pickKeys,
  prefixBatches,
  stringValues,
  updateState,
  validateValues
} from './localize/translate'

/**
 * How a batch goes to Claude:
 * baseline sends the batch once per locale,
 * multi sends it once for a group of locales,
 * prefix caches the batch as the system prompt and sends one short
 * request per locale after it.
 */
const asShape = asValue('baseline', 'multi', 'prefix')
type Shape = ReturnType<typeof asShape>

/** Terms every locale keeps in English. */
const KEEP_ENGLISH =
  'Edge, ticker symbols (BTC, ETH, USDT and so on), token standards (ERC-20), ' +
  'and product, partner and network names (FIO, WalletConnect, Thorchain, ' +
  'MoonPay, Banxa, Apple Pay, Google Pay, PIX, SEPA)'

/**
 * The es and it pilot (100 keys each) used about the same output for every
 * shape. Prefix wrote half the cache of baseline and read the rest from it,
 * and kept closer to the baseline wording than multi did.
 */
const DEFAULT_SHAPE: Shape = 'prefix'
/**
 * The Jev gate rejected 5 values over the three pilot runs and all 5 were
 * good translations, so its rejections are listed but not enforced.
 */
const DEFAULT_GATE: GateMode = 'report'
const MODEL = 'sonnet'
/** Locales per request in the multi shape. */
const MULTI_GROUP_SIZE = 4
const STATE_PATH = path.join(
  ROOT_DIR,
  'src/locales/context/translateState.json'
)

const SYSTEM_PROMPT = `You translate the user interface strings of Edge, a mobile crypto wallet app, from English.

Each item has a string key, the English value, and context: what the string means and where it shows, what each placeholder stands for, and whether it is a button, a label or a paragraph. Use the context to choose the right words. Keep buttons and labels short.

Rules:
- Keep every sprintf placeholder exactly as written (%s, %1$s, %2$s, %d), the same number of times. Move positional placeholders only where the grammar needs it.
- Keep every {{link}} and {{/link}} marker exactly as written, in the same order, around the words that form the link.
- Keep every line break (\\n) and any leading or trailing space where the English has one.
- Keep these in English: ${KEEP_ENGLISH}.
- Do not add or drop information, and do not add quotes, notes or explanations.

Reply with one JSON object and nothing else.`

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  const locales = parseLocales(args.get('locale'))
  const limit = intArg(args, 'limit')
  const outDir = path.resolve(args.get('out') ?? AI_STRINGS_DIR)
  if (args.has('context') && !args.has('out')) {
    throw new Error(
      '--context needs --out: translations of a trial context never go to ' +
        'the repo strings-ai files'
    )
  }
  // A trial run with --out keeps its state beside its output, so the repo
  // state never records values the repo strings-ai files do not hold:
  const statePath = path.resolve(
    args.get('state') ??
      (args.has('out') ? path.join(outDir, 'translateState.json') : STATE_PATH)
  )
  const shape = asShape(args.get('shape') ?? DEFAULT_SHAPE)
  const gateMode = asGateMode(args.get('gate') ?? DEFAULT_GATE)
  const reportPath = args.get('report')

  const english = readJsonFile(ENGLISH_PATH, asStringMap)
  const context = readJsonFile(
    path.resolve(args.get('context') ?? CONTEXT_PATH),
    asContextStore
  )
  const state = readJsonFileOr(statePath, asTranslateState, {})
  const { usable, missing, stale } = checkContext(english, context)
  if (missing.length > 0) {
    console.warn(
      `${missing.length} keys have no context entry and are skipped. ` +
        'Run localize:context first.'
    )
  }
  if (stale.length > 0) {
    console.warn(
      `${stale.length} keys have a context entry for older English and are ` +
        `skipped: ${stale.join(', ')}. Run localize:context first.`
    )
  }

  const existingByLocale = new Map<string, StringMap>()
  const pendingByLocale = new Map<string, string[]>()
  for (const locale of locales) {
    const existing = readJsonFileOr(outPathOf(outDir, locale), asStringMap, {})
    existingByLocale.set(locale, existing)
    const pending = pendingKeys(
      usable,
      context,
      state[locale] ?? {},
      existing,
      english
    )
    pendingByLocale.set(
      locale,
      limit == null ? pending : pending.slice(0, limit)
    )
  }
  console.log(
    `Translating with shape ${shape}, gate ${gateMode}, backend ${describeBackend()}:`
  )
  for (const [locale, pending] of pendingByLocale) {
    console.log(`  ${locale}: ${pending.length} keys`)
  }

  const ledger = new TokenLedger()
  const jev = new JevClient(ledger)
  const firstPass = await requestTranslations(
    shape,
    pendingByLocale,
    english,
    context,
    ledger
  )

  const report: Record<string, Omit<LocaleResult, 'values'>> = {}
  let failureCount = 0
  for (const [locale, pending] of pendingByLocale) {
    const env = {
      locale,
      config: LOCALES[locale],
      english,
      context,
      jev
    }
    const result = await finishLocale(
      locale,
      pending,
      firstPass.get(locale) ?? {},
      {
        gateMode,
        validate: async (keys, values) =>
          await validateValues(keys, values, env),
        retry: async (batch, notes) =>
          await translateRequest(
            SYSTEM_PROMPT,
            `Translate into ${describeLocale(locale)}\n` +
              `A previous translation of these strings was rejected:\n${notes}\n` +
              'Fix those problems. Reply with a JSON object mapping each key to its translation.\n\n' +
              batchJson(batch, english, context),
            ledger,
            `retry ${locale}`
          )
      }
    )

    // Each locale is written as soon as it is done, so an interrupted run
    // keeps every locale it finished:
    const done = state[locale] ?? {}
    const { output, kept, emptied } = mergeLocale(
      english,
      existingByLocale.get(locale) ?? {},
      done,
      result
    )
    writeJsonFile(outPathOf(outDir, locale), output)
    state[locale] = updateState(
      english,
      context,
      done,
      pending,
      result.failures
    )
    writeJsonFile(statePath, state)
    report[locale] = {
      firstPass: result.firstPass,
      retryPass: result.retryPass,
      failures: result.failures
    }

    const summary = localeSummary(
      locale,
      pending,
      result,
      { kept, emptied },
      gateMode
    )
    console.log(`\n${summary.join('\n')}`)
    failureCount += result.failures.length
  }
  if (reportPath != null) writeJsonFile(path.resolve(reportPath), report)
  console.log(`\nTokens (${MODEL}):\n${ledger.format()}`)
  if (failureCount > 0) {
    // Every finished locale is written; exit non-zero so the caller reruns:
    console.error(
      `\n${failureCount} translations failed after the retry; rerun localize:translate.`
    )
    process.exitCode = 1
  }
}

/**
 * Requests the first-pass translations for every locale with the chosen
 * request shape. Each reply only fills the keys its request asked for.
 */
async function requestTranslations(
  shape: Shape,
  pendingByLocale: Map<string, string[]>,
  english: StringMap,
  context: ContextStore,
  ledger: TokenLedger
): Promise<Map<string, StringMap>> {
  const translations = new Map<string, StringMap>()
  const store = (locale: string, values: StringMap, keys: string[]): void => {
    translations.set(locale, {
      ...translations.get(locale),
      ...pickKeys(values, keys)
    })
  }

  // The prefix shape sends every locale of one batch back to back,
  // so each request after the first reads the batch from the cache:
  if (shape === 'prefix') {
    const batches = prefixBatches(
      pendingByLocale,
      Object.keys(english),
      BATCH_SIZE
    )
    await mapPool(
      batches,
      CLAUDE_CONCURRENCY,
      async ({ batch, wanted }, index) => {
        const system = `${SYSTEM_PROMPT}\n\nStrings to translate:\n${batchJson(
          batch,
          english,
          context
        )}`
        for (const [locale, keys] of wanted) {
          // A locale that needs only part of the batch asks for those keys:
          const request =
            keys.length === batch.length
              ? `Translate every string above into ${describeLocale(locale)}\n`
              : `Translate only these keys from the strings above into ${describeLocale(
                  locale
                )}\nKeys: ${keys.join(', ')}\n`
          store(
            locale,
            await translateRequest(
              system,
              `${request}Reply with a JSON object mapping each key to its translation.`,
              ledger,
              `batch ${index + 1} ${locale}`
            ),
            keys
          )
        }
        console.log(`  batch ${index + 1} of ${batches.length} done`)
      }
    )
    return translations
  }

  const groups =
    shape === 'multi'
      ? chunk([...pendingByLocale.keys()], MULTI_GROUP_SIZE)
      : [...pendingByLocale.keys()].map(locale => [locale])
  const jobs: Array<{ locales: string[]; batch: string[] }> = []
  for (const locales of groups) {
    const groupKeys = new Set(
      locales.flatMap(locale => pendingByLocale.get(locale) ?? [])
    )
    const ordered = Object.keys(english).filter(key => groupKeys.has(key))
    for (const batch of chunk(ordered, BATCH_SIZE))
      jobs.push({ locales, batch })
  }

  await mapPool(jobs, CLAUDE_CONCURRENCY, async (job, index) => {
    const items = batchJson(job.batch, english, context)
    if (job.locales.length === 1) {
      const [locale] = job.locales
      store(
        locale,
        await translateRequest(
          SYSTEM_PROMPT,
          `Translate into ${describeLocale(
            locale
          )}\nReply with a JSON object mapping each key to its translation.\n\n${items}`,
          ledger,
          `batch ${index + 1} ${locale}`
        ),
        job.batch
      )
    } else {
      const targets = job.locales
        .map(locale => `- "${locale}": ${describeLocale(locale)}`)
        .join('\n')
      const reply = await translateMultiRequest(
        `Translate every string into each of these locales:\n${targets}\n` +
          'Reply with a JSON object keyed by locale code, each mapping every key to its translation.\n\n' +
          items,
        ledger,
        `batch ${index + 1} ${job.locales.join('+')}`
      )
      for (const locale of job.locales) {
        store(locale, reply[locale] ?? {}, job.batch)
      }
    }
    console.log(`  request ${index + 1} of ${jobs.length} done`)
  })
  return translations
}

async function translateRequest(
  system: string,
  prompt: string,
  ledger: TokenLedger,
  label: string
): Promise<StringMap> {
  try {
    const reply = await askClaude({ model: MODEL, system, prompt }, ledger)
    const { values, dropped } = stringValues(extractJsonObject(reply))
    warnDropped(label, dropped)
    return values
  } catch (error: unknown) {
    console.warn(`${label} failed: ${errorMessage(error)}`)
    return {}
  }
}

async function translateMultiRequest(
  prompt: string,
  ledger: TokenLedger,
  label: string
): Promise<Record<string, StringMap>> {
  try {
    const reply = await askClaude(
      { model: MODEL, system: SYSTEM_PROMPT, prompt },
      ledger
    )
    const byLocale = asObject(asMaybe(asObject(asUnknown)))(
      extractJsonObject(reply)
    )
    const result: Record<string, StringMap> = {}
    const dropped: string[] = []
    for (const [locale, localeReply] of Object.entries(byLocale)) {
      if (localeReply == null) {
        dropped.push(locale)
        continue
      }
      const parsed = stringValues(localeReply)
      result[locale] = parsed.values
      dropped.push(...parsed.dropped.map(key => `${locale} ${key}`))
    }
    warnDropped(label, dropped)
    return result
  } catch (error: unknown) {
    console.warn(`${label} failed: ${errorMessage(error)}`)
    return {}
  }
}

/** Names the keys a reply gave no string value for, which go to the retry. */
function warnDropped(label: string, dropped: string[]): void {
  if (dropped.length > 0) {
    console.warn(`${label}: no string value for ${dropped.join(', ')}`)
  }
}

function batchJson(
  batch: string[],
  english: StringMap,
  context: ContextStore
): string {
  const items = batch.map(key => {
    const entry = context[key]
    return {
      key,
      english: english[key],
      description: entry.description,
      uiLocation: entry.uiLocation,
      lengthHint: entry.lengthHint,
      ...(Object.keys(entry.placeholders).length > 0
        ? { placeholders: entry.placeholders }
        : {}),
      ...(entry.reuseWarning != null
        ? { reuseWarning: entry.reuseWarning.reason }
        : {})
    }
  })
  return JSON.stringify(items, null, 1)
}

function describeLocale(locale: string): string {
  const config = LOCALES[locale]
  return `${config.language}. ${config.instructions}`
}

function outPathOf(outDir: string, locale: string): string {
  return path.join(outDir, `${locale}.json`)
}

function parseLocales(value: string | undefined): string[] {
  if (value == null) {
    throw new Error('Pass --locale <code>, a comma-separated list, or all')
  }
  const locales = value === 'all' ? Object.keys(LOCALES) : value.split(',')
  for (const locale of locales) {
    if (LOCALES[locale] == null) throw new Error(`Unknown locale ${locale}`)
  }
  return locales
}

main().catch((error: unknown) => {
  console.error(error)
  process.exit(1)
})
