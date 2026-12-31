// One process-wide set of secret values. Every key the runner reads or makes
// is remembered the moment it exists, and every line the runner prints, logs
// or writes into a ledger goes through `hide` first.

import { HarnessError } from '../core/result'

const secrets = new Set<string>()

/** The keys made for this run alone, which are looked for in what it wrote. */
const runKeys = new Set<string>()

/** Values shorter than this are not secrets worth hiding (and would garble output). */
export const MIN_SECRET = 8

/** Remembers a secret value, or every string inside an object or array. */
export function remember(value: unknown): void {
  if (typeof value === 'string') {
    if (value.length >= MIN_SECRET) secrets.add(value)
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) remember(item)
    return
  }
  if (value != null && typeof value === 'object') {
    for (const item of Object.values(value)) remember(item)
  }
}

/** Replaces every remembered secret, and any credentials in a URL, in text. */
export function hide(text: string): string {
  let out = text
  // Longest first, so a secret containing another is hidden whole:
  const sorted = [...secrets].sort((a, b) => b.length - a.length)
  for (const secret of sorted) out = out.split(secret).join('<hidden>')
  return out.replace(
    /([a-z][a-z0-9+.-]*:\/\/)[^/\s:@]+:[^/\s@]+@/gi,
    '$1<hidden>@'
  )
}

/**
 * Remembers a private key or a phrase that this process met, and has the run's
 * files searched for it once the run has ended (`findRunKeys`): one made for
 * this run, one of a wallet that it funds or borrows, and one that a way home
 * or a sweep reads from the escrow. One too short to hide or to search for, an
 * empty one above all, is refused.
 */
export function rememberRunKey(key: string): void {
  if (key.length < MIN_SECRET) {
    throw new HarnessError(
      `A one-run key has fewer than ${MIN_SECRET} characters, so the run's files cannot be searched for it`
    )
  }
  remember(key)
  runKeys.add(key)
}

/** Every key `rememberRunKey` was given. */
export function rememberedRunKeys(): string[] {
  return [...runKeys]
}

/** Whether a text holds a remembered secret. */
export function holdsSecret(text: string): boolean {
  return [...secrets].some(secret => text.includes(secret))
}

/** Answers whether a value is a remembered secret (for tests). */
export function isRemembered(value: string): boolean {
  return secrets.has(value)
}

/** Forgets every secret (for tests only). */
export function forgetAll(): void {
  secrets.clear()
  runKeys.clear()
}
