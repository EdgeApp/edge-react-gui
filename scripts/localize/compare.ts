import { compareCodeUnits, sha256, type StringMap } from './common'
import type { LocaleConfig } from './locales'

export type Bucket = 'identical' | 'trivial' | 'different'

export function bucketOf(existing: string, ai: string): Bucket {
  if (existing === ai) return 'identical'
  if (normalize(existing) === normalize(ai)) return 'trivial'
  return 'different'
}

/**
 * Buckets each key's human and AI values. A key whose AI value is empty or
 * missing has nothing to compare: it is listed apart and never judged.
 */
export function bucketPairs(
  keys: string[],
  existing: StringMap,
  ai: StringMap
): { buckets: Record<Bucket, number>; different: string[]; aiEmpty: string[] } {
  const buckets: Record<Bucket, number> = {
    identical: 0,
    trivial: 0,
    different: 0
  }
  const different: string[] = []
  const aiEmpty: string[] = []
  for (const key of keys) {
    const aiValue = ai[key] ?? ''
    if (aiValue === '') {
      aiEmpty.push(key)
      continue
    }
    const bucket = bucketOf(existing[key], aiValue)
    ++buckets[bucket]
    if (bucket === 'different') different.push(key)
  }
  return { buckets, different, aiEmpty }
}

/**
 * Folds the differences a reader would not notice:
 * case, spacing, quote and ellipsis styles, and trailing punctuation.
 */
export function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[‘’‚‛`´]/g, "'")
    .replace(/[“”„‟«»「」『』]/g, '"')
    .replace(/…/g, '...')
    .replace(/\s+/g, ' ')
    .replace(/[\s.!?:;。！？：；]+$/u, '')
    .trim()
}

export function existingIsA(key: string): boolean {
  return parseInt(sha256(key).slice(0, 2), 16) % 2 === 0
}

/**
 * A sample that stays the same between runs and machines: the first keys by
 * hash, compared by code unit so the process locale cannot reorder them.
 */
export function stableSample<T extends { key: string }>(
  items: T[],
  size: number
): T[] {
  return items
    .map(item => ({ item, hash: sha256(item.key) }))
    .sort((a, b) => compareCodeUnits(a.hash, b.hash))
    .slice(0, size)
    .map(({ item }) => item)
}

export interface ThresholdCheck {
  threshold: number
  /** Different pairs Jev scored at or above the threshold. */
  pairs: number
  /** The judge's verdicts on those pairs. */
  verdicts: Record<string, number>
}

/**
 * Shows what the pre-filter would skip at each threshold,
 * against what the judge said about the same pairs.
 */
export function checkThresholds(
  scores: Map<string, number>,
  verdicts: Map<string, string>,
  thresholds: number[]
): ThresholdCheck[] {
  return thresholds.map(threshold => {
    const result: ThresholdCheck = { threshold, pairs: 0, verdicts: {} }
    for (const [key, score] of scores) {
      const verdict = verdicts.get(key)
      if (score < threshold || verdict == null) continue
      ++result.pairs
      result.verdicts[verdict] = (result.verdicts[verdict] ?? 0) + 1
    }
    return result
  })
}

/**
 * Why a run's Jev checks count as skipped, or undefined when they ran.
 * A run whose Jev calls all failed has no scores to report, so it reads
 * like a run without TYPESAFE_API_KEY rather than one with empty lists.
 */
export function jevSkipReason(
  enabled: boolean,
  asked: number,
  answered: number
): string | undefined {
  if (!enabled) return 'TYPESAFE_API_KEY is not set'
  if (asked === 1 && answered === 0) return 'the only Jev call failed'
  if (asked > 1 && answered === 0) return `all ${asked} Jev calls failed`
  return undefined
}

/**
 * The judge's request for one batch: the target language and its writing
 * rules from locales.ts, then the items, whose candidates stay anonymous
 * as A and B.
 */
export function judgePrompt(config: LocaleConfig, items: unknown[]): string {
  return (
    `Target language: ${config.language}\n` +
    `Writing rules for this language: ${config.instructions}\n\n` +
    JSON.stringify(items, null, 1)
  )
}
