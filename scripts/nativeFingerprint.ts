/**
 * Prints the native fingerprint of this checkout:
 *
 *   { "hash": "<sha1>", "variant": "debug-<first 24 hex of the hash>" }
 *
 * The hash covers what a debug build's native binary depends on (`ios/`,
 * `android/`, the autolinked native dependency set, `patches/` and
 * `package-lock.json`) and nothing a JS-only edit touches, so a debug build
 * published as `debug-<fp>` can run any JS tree with the same fingerprint
 * through Metro. A prepared worktree and a fresh checkout of the same commit
 * give the same hash:
 *
 * - `node_modules` is not hashed. `npm run prepare` rewrites native packages
 *   there (`patch-package`, `jetify`), so the dependency set is hashed through
 *   `package-lock.json` and `patches/` instead.
 * - Files `npm run prepare` writes, and leftovers of local builds, are ignored.
 *
 * Usage: npm run -s native-fingerprint
 */

import {
  createFingerprintAsync,
  type Fingerprint,
  type Options
} from '@expo/fingerprint'

/** Variant prefix the Masonfile publishes debug builds under. */
export const VARIANT_PREFIX = 'debug-'

/** Hex digits of the hash a variant carries (a variant is at most 32 chars). */
export const VARIANT_HASH_LENGTH = 24

export const IGNORE_PATHS: string[] = [
  // The native dependency set is hashed from package-lock.json and patches/:
  'node_modules/**',
  // Written by `npm run prepare` (scripts/makeApiSigner.ts,
  // scripts/makeNativeHeaders.ts, scripts/prepare.sh):
  'ios/EdgeApiKey.swift',
  'ios/EdgeApiSecret.c',
  'ios/EdgeApiSecret.h',
  'android/app/src/main/cpp/edge_api_secret.c',
  'android/app/src/main/cpp/edge_api_secret.h',
  'android/app/src/main/java/co/edgesecure/app/EdgeApiKey.java',
  'ios/edge/GoogleService-Info.plist',
  'android/app/google-services.json',
  // Worktree leftovers of local builds and tools:
  'android/local.properties',
  'android/.kotlin/**',
  '**/xcuserdata/**',
  'android/app/src/main/assets/edge-core/**',
  'android/app/src/main/assets/saplingtree/**',
  'android/app/src/main/assets/piratesaplingtree/**',
  'ios/edge-core/**',
  '**/*.jsbundle',
  '**/*.hprof',
  // A local `pod install` rewrites it; the Podfile is hashed:
  'ios/Podfile.lock'
]

export const FINGERPRINT_OPTIONS: Options = {
  ignorePaths: IGNORE_PATHS,
  extraSources: [
    {
      type: 'file',
      filePath: 'package-lock.json',
      reasons: ['nativeDependencies']
    }
  ],
  // Pinned so the autolinking source does not depend on the Expo version:
  useRNCoreAutolinkingFromExpo: true,
  silent: true
}

/** Content ids of the autolinking sources each platform must produce. */
const AUTOLINKING_IDS = [
  'rncoreAutolinkingConfig:android',
  'rncoreAutolinkingConfig:ios'
]

export interface NativeFingerprint {
  hash: string
  variant: string
}

/**
 * Checks the autolinking sources are present. `@expo/fingerprint` drops a
 * failed `react-native-config` call without an error, which would give a
 * hash that silently depends on the machine it ran on.
 */
export function checkAutolinking(fingerprint: Fingerprint): void {
  const ids = new Set(
    fingerprint.sources.map(source =>
      source.type === 'contents' ? source.id : undefined
    )
  )
  const missing = AUTOLINKING_IDS.filter(id => !ids.has(id))
  if (missing.length > 0) {
    throw new Error(
      `Native fingerprint has no autolinking sources (${missing.join(
        ', '
      )}): react-native-config failed in this checkout`
    )
  }
}

export function variantOf(hash: string): string {
  return VARIANT_PREFIX + hash.slice(0, VARIANT_HASH_LENGTH)
}

export async function nativeFingerprint(
  projectRoot: string
): Promise<NativeFingerprint> {
  const fingerprint = await createFingerprintAsync(
    projectRoot,
    FINGERPRINT_OPTIONS
  )
  checkAutolinking(fingerprint)
  return { hash: fingerprint.hash, variant: variantOf(fingerprint.hash) }
}

export async function main(projectRoot: string = process.cwd()): Promise<void> {
  const result = await nativeFingerprint(projectRoot)
  console.log(JSON.stringify(result))
}

/** Runs `main`, printing a failure and setting exit code 1. */
export async function runCli(projectRoot?: string): Promise<void> {
  try {
    await main(projectRoot)
  } catch (error: unknown) {
    console.error(String(error))
    process.exitCode = 1
  }
}

if (require.main === module) runCli().catch(() => {})
