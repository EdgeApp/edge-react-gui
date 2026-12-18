import {
  asContextStore,
  asStringMap,
  chunk,
  CONTEXT_PATH,
  ENGLISH_PATH,
  extractJsonObject,
  intArg,
  mapPool,
  parseArgs,
  readJsonFile,
  readJsonFileOr,
  writeJsonFile
} from './localize/common'
import {
  buildEntry,
  type FieldSources,
  type JevContext,
  MODEL_SITE_LIMIT,
  type ModelContext,
  modelContextsOf,
  modelItem,
  type PendingKey,
  planContext,
  screenWithJev
} from './localize/context'
import { JevClient } from './localize/jev'
import { formatClaudeUsage, TokenLedger } from './localize/ledger'
import { askClaude, describeBackend, errorMessage } from './localize/llm'
import { findUsageSites, untrackedFiles } from './localize/usage'

/**
 * Which model decides lengthHint and reuseWarning.
 * A field moves to Jev only when the `--compare` pilot shows at least
 * 90 percent agreement with Claude. lengthHint agreed 85 percent on the
 * first 100 keys and stays on Claude; reuse agreed 95 percent.
 * Jev screens every key for reuse and Claude confirms the flagged ones:
 * on the full run Claude cleared 30 of the 32 keys Jev flagged.
 * Without TYPESAFE_API_KEY Claude decides both.
 */
const FIELD_SOURCES: { lengthHint: 'jev' | 'claude'; reuse: 'jev' | 'claude' } =
  { lengthHint: 'claude', reuse: 'jev' }

const MODEL = 'sonnet'
const BATCH_SIZE = 40
const CLAUDE_CONCURRENCY = 4

const SYSTEM_PROMPT = `You document the user-facing strings of Edge, a mobile crypto wallet app built with React Native, so translators understand each string.

You receive a JSON array. Each item has a string key, its English value, and code snippets where the app uses it: up to ${MODEL_SITE_LIMIT}, plus any site named in "reuseFlagged" (file, line, enclosing component, about 15 lines of code). "siteCount" is the total number of usage sites.

Reply with one JSON object and nothing else, keyed by string key. Each value is an object with:
- "description": one or two sentences on what the string means and where and when the user sees it. Name the action or the thing it refers to, so a translator can pick the right word.
- "uiLocation": the scene, modal or component that shows it, as a short human-readable name (for example "Send scene, fee row").
- "placeholders": an object mapping each sprintf token in the English value (%s, %1$s, %2$s, %d) to what it stands for at runtime. Use {} when there are none.
Extra fields, only when the item asks for them:
- "sameMeaning" and "reuseReason": when the item has "reuseFlagged", the listed sites ("file:line (component)") scored as different meanings in a first check. Read their code: "sameMeaning" is true when they use the string with the same meaning after all, false when they need different translations. When false, "reuseReason" is one line on how the meaning differs.
- "lengthHint": when the item has "askLengthHint", one of "button" (short action label), "label" (short title, field label or status word) or "paragraph" (a sentence or longer).
- "sameMeaning": when the item has "askReuse", true when every site uses the string with the same meaning, false when two sites need different translations. When false, also give "reuseReason".
When a string has no usage sites, infer its meaning from the key and the English value.`

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  const limit = intArg(args, 'limit')
  const compare = args.has('compare')

  const ledger = new TokenLedger()
  const jev = new JevClient(ledger)
  if (compare && !jev.enabled) {
    throw new Error('--compare needs TYPESAFE_API_KEY')
  }
  const sources: FieldSources = {
    lengthFromJev: jev.enabled && FIELD_SOURCES.lengthHint === 'jev',
    reuseFromJev: jev.enabled && FIELD_SOURCES.reuse === 'jev'
  }

  const english = readJsonFile(ENGLISH_PATH, asStringMap)
  const oldStore = readJsonFileOr(CONTEXT_PATH, asContextStore, {})
  const keys = Object.keys(english)

  const sitesByKey = findUsageSites(new Set(keys))
  const untracked = untrackedFiles([
    ...new Set([...sitesByKey.values()].flat().map(site => site.file))
  ])
  if (untracked.length > 0) {
    console.warn(
      `Usage sites in untracked files, which this run counts: ${untracked.join(
        ', '
      )}. Each one must belong to the change.`
    )
  }

  // Keep fresh entries, and queue new or changed keys:
  const { store, pending, work } = planContext(
    english,
    oldStore,
    sitesByKey,
    limit
  )
  console.log(
    `${keys.length} keys, ${keys.length - pending.length} up to date, ` +
      `${pending.length} new or changed, processing ${work.length}. ` +
      `Backend: ${describeBackend()}.`
  )
  if (work.length < pending.length) {
    console.log(
      `The other ${
        pending.length - work.length
      } keep their previous entry, if any, and stay pending.`
    )
  }

  const jevContext = jev.enabled
    ? await screenWithJev(work, jev, {
        length: sources.lengthFromJev || compare,
        reuse: sources.reuseFromJev || compare
      })
    : new Map<string, JevContext>()

  const described = await describeAll(work, jevContext, sources, ledger)

  const failed: string[] = []
  for (const item of work) {
    const model = described.get(item.key)
    if (model == null) {
      failed.push(item.key)
      continue
    }
    store[item.key] = buildEntry(item, model, jevContext.get(item.key), sources)
  }
  writeJsonFile(CONTEXT_PATH, sortLike(store, keys))

  if (compare) await compareWithClaude(work, jevContext, ledger)

  const entries = Object.values(store)
  console.log(
    `\n${entries.length} of ${keys.length} keys have an entry. ` +
      `${entries.filter(entry => entry.unused).length} unused, ` +
      `${
        entries.filter(entry => entry.reuseWarning != null).length
      } with a reuseWarning.`
  )
  console.log(`\nTokens (${MODEL}):\n${ledger.format()}`)
  if (failed.length > 0) {
    // A failed key has no entry until a rerun describes it. Exit non-zero,
    // so `npm run localize:ai` stops before the translate step:
    console.error(
      `\nNo usable reply for ${
        failed.length
      } keys, which have no entry until a rerun describes them: ${failed.join(
        ', '
      )}`
    )
    process.exitCode = 1
  }
}

/**
 * Sends the keys to Claude in batches of 40, then retries once every key
 * missing from the replies, together, in batches of 40 again.
 */
async function describeAll(
  work: PendingKey[],
  jevContext: Map<string, JevContext>,
  sources: FieldSources,
  ledger: TokenLedger
): Promise<Map<string, ModelContext>> {
  const described = new Map<string, ModelContext>()
  const runBatches = async (items: PendingKey[]): Promise<void> => {
    await mapPool(
      chunk(items, BATCH_SIZE),
      CLAUDE_CONCURRENCY,
      async (batch, index) => {
        try {
          const replies = await describeBatch(
            batch,
            jevContext,
            sources,
            ledger
          )
          for (const [key, reply] of replies) described.set(key, reply)
        } catch (error: unknown) {
          console.warn(`Batch ${index + 1} failed: ${errorMessage(error)}`)
        }
        console.log(`  batch ${index + 1} done, ${described.size} described`)
      }
    )
  }
  await runBatches(work)
  const missing = work.filter(item => !described.has(item.key))
  if (missing.length > 0) {
    console.log(`Retrying ${missing.length} keys missing from the replies`)
    await runBatches(missing)
  }
  return described
}

async function describeBatch(
  batch: PendingKey[],
  jevContext: Map<string, JevContext>,
  sources: FieldSources,
  ledger: TokenLedger
): Promise<Map<string, ModelContext>> {
  const items = batch.map(item =>
    modelItem(item, jevContext.get(item.key), sources)
  )
  const reply = await askClaude(
    {
      model: MODEL,
      system: SYSTEM_PROMPT,
      prompt: JSON.stringify(items, null, 1)
    },
    ledger
  )
  const { contexts, rejected, dropped } = modelContextsOf(
    batch.map(item => item.key),
    extractJsonObject(reply)
  )
  for (const { key, reason } of rejected) {
    console.warn(`Unusable entry for ${key}: ${reason}`)
  }
  for (const { key, field, value } of dropped) {
    console.warn(`Unusable ${field} for ${key}: ${JSON.stringify(value)}`)
  }
  return contexts
}

/**
 * Pilot check: runs the all-Claude path on the same keys and prints how
 * often Claude agrees with Jev on lengthHint and on reuse flags.
 */
async function compareWithClaude(
  work: PendingKey[],
  jevContext: Map<string, JevContext>,
  jevPathLedger: TokenLedger
): Promise<void> {
  const claudeLedger = new TokenLedger()
  const claudeOnly = await describeAll(
    work,
    new Map(),
    { lengthFromJev: false, reuseFromJev: false },
    claudeLedger
  )

  let lengthCompared = 0
  let lengthAgreed = 0
  let reuseCompared = 0
  let reuseAgreed = 0
  const disagreements: string[] = []
  for (const item of work) {
    const claude = claudeOnly.get(item.key)
    const jev = jevContext.get(item.key)
    if (claude == null || jev == null) continue
    if (claude.lengthHint != null && jev.lengthHint != null) {
      ++lengthCompared
      if (claude.lengthHint === jev.lengthHint) ++lengthAgreed
      else {
        disagreements.push(
          `lengthHint ${item.key}: Claude ${claude.lengthHint}, Jev ${jev.lengthHint} ("${item.english}")`
        )
      }
    }
    if (item.distinct.length > 1) {
      ++reuseCompared
      const claudeFlagged = claude.sameMeaning === false
      const jevFlagged = jev.reuseSites.length > 0
      if (claudeFlagged === jevFlagged) ++reuseAgreed
      else {
        disagreements.push(
          `reuse ${item.key}: Claude ${claudeFlagged ? 'flagged' : 'clear'}, ` +
            `Jev ${jevFlagged ? 'flagged' : 'clear'}` +
            (claude.reuseReason != null ? ` (${claude.reuseReason})` : '')
        )
      }
    }
  }

  console.log('\nPilot comparison, all-Claude path vs Jev path:')
  console.log(
    `lengthHint agreement: ${lengthAgreed}/${lengthCompared} (${percent(
      lengthAgreed,
      lengthCompared
    )})`
  )
  console.log(
    `reuse agreement on keys with 2+ distinct sites: ${reuseAgreed}/${reuseCompared} (${percent(
      reuseAgreed,
      reuseCompared
    )})`
  )
  for (const line of disagreements) console.log(`  ${line}`)
  console.log(
    `All-Claude path tokens: ${formatClaudeUsage(claudeLedger.claudeTotal())}`
  )
  console.log(
    `Jev path tokens: Claude ${formatClaudeUsage(
      jevPathLedger.claudeTotal()
    )}; Jev ${jevPathLedger.jev.calls} calls, input ${
      jevPathLedger.jev.inputTokens
    }, output ${jevPathLedger.jev.outputTokens}`
  )
}

function sortLike<T>(
  map: Record<string, T>,
  keys: string[]
): Record<string, T> {
  const sorted: Record<string, T> = {}
  for (const key of keys) {
    if (map[key] != null) sorted[key] = map[key]
  }
  return sorted
}

function percent(part: number, whole: number): string {
  return whole === 0 ? 'n/a' : `${((100 * part) / whole).toFixed(1)}%`
}

main().catch((error: unknown) => {
  console.error(error)
  process.exit(1)
})
