/**
 * Prints the native fingerprint of this checkout:
 *
 *   { "hash": "<sha1>", "variant": "debug-<first 24 hex of the hash>" }
 *
 * The hash covers what a debug build's native binary depends on: `ios/`,
 * `android/`, the autolinked native dependency set, the Expo config and
 * `patches/`, which `@expo/fingerprint` hashes itself, the files in
 * EXTRA_SOURCES, the package.json settings native builds read, and
 * DEBUG_RECIPE_VERSION. A debug build published as `debug-<fp>` can therefore
 * run any JS tree with the same fingerprint through Metro. Edits to the app's
 * JS, npm scripts, ignore rules and native unit tests leave the hash as it
 * is. `package-lock.json` is hashed whole, so any dependency change gives a
 * new hash, a JS-only one included, as does a release's version bump.
 *
 * The develop deploy patches, which every debug build applies, are hashed as
 * files. Applying them rewrites native files, so a debug build takes its
 * fingerprint first, as an agent's worktree never has them applied.
 *
 * A prepared worktree and a fresh checkout of the same commit give the same
 * hash:
 *
 * - `node_modules` is not hashed. `npm run prepare` rewrites native packages
 *   there (`patch-package`, `jetify`), so the dependency set is hashed through
 *   `package-lock.json` and `patches/` instead.
 * - Files `npm run prepare` writes, and those local builds and IDEs leave,
 *   are ignored.
 *
 * Usage: npm run -s native-fingerprint
 */

import {
  createFingerprintAsync,
  type Fingerprint,
  type HashSource,
  type Options,
  SourceSkips
} from '@expo/fingerprint'
import fs from 'fs'
import path from 'path'

/** Variant prefix the Masonfile publishes debug builds under. */
export const VARIANT_PREFIX = 'debug-'

/** Hex digits of the hash a variant carries (a variant is at most 32 chars). */
export const VARIANT_HASH_LENGTH = 24

/**
 * The version of the debug builds' recipe: what the Masonfile's buildIosDebug
 * and buildAndroidDebug do with the native code (their configuration, build
 * settings, tasks and tool versions). Raise it with a change there that
 * should not reuse the builds made before it. Version 1 adds nothing to the
 * hash.
 */
export const DEBUG_RECIPE_VERSION = 1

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
  // The CLI's build of the shared signer, which no app build reads:
  'native/edge-api-signer/node/**',
  // The app's own native tests, which no APK carries:
  'android/app/src/test/**',
  'android/app/src/androidTest/**',
  // Worktree leftovers of local builds and tools, as .gitignore lists them
  // (the library's defaults have the build folders and Pods). *.keystore is
  // left out, because airbitz.keystore is committed:
  'android/local.properties',
  'android/.kotlin/**',
  '**/xcuserdata/**',
  '**/IDEWorkspaceChecks.plist',
  '**/DerivedData/**',
  '**/*.pbxuser',
  '**/*.mode1v3',
  '**/*.mode2v3',
  '**/*.perspectivev3',
  '**/*.xccheckout',
  '**/*.moved-aside',
  '**/*.hmap',
  '**/*.ipa',
  '**/*.xcuserstate',
  '**/.xcode.env.local',
  '**/.idea/**',
  '**/*.iml',
  '**/.gradle/**',
  '**/.cxx/**',
  '**/.vscode/**',
  '**/*.swp',
  '**/keystores/**',
  '**/fastlane/report.xml',
  '**/fastlane/Preview.html',
  '**/fastlane/screenshots/**',
  '**/fastlane/test_output/**',
  'android/google-java-format-*.jar',
  'android/app/src/main/assets/edge-core/**',
  'android/app/src/main/assets/saplingtree/**',
  'android/app/src/main/assets/piratesaplingtree/**',
  'ios/edge-core/**',
  '**/*.jsbundle',
  '**/*.hprof',
  // A local `pod install` rewrites it; the Podfile is hashed:
  'ios/Podfile.lock'
]

/** What a debug build's native code is made from outside `ios/` and `android/`. */
export const EXTRA_SOURCES: HashSource[] = [
  {
    type: 'file',
    filePath: 'package-lock.json',
    reasons: ['nativeDependencies']
  },
  // Compiled into both apps, beside the sources the two scripts generate:
  { type: 'dir', filePath: 'native/edge-api-signer', reasons: ['apiSigner'] },
  {
    type: 'file',
    filePath: 'scripts/makeApiSigner.ts',
    reasons: ['apiSigner']
  },
  {
    type: 'file',
    filePath: 'scripts/makeNativeHeaders.ts',
    reasons: ['apiSigner']
  },
  // React Native Firebase's builds write its settings into the manifests:
  { type: 'file', filePath: 'firebase.json', reasons: ['firebase'] },
  // React Native's codegen and autolinking settings:
  {
    type: 'file',
    filePath: 'react-native.config.js',
    reasons: ['reactNativeConfig']
  },
  // What the build applies to its native files, and the scripts that do it:
  {
    type: 'dir',
    filePath: 'deployPatches/edge/develop',
    reasons: ['deployPatches']
  },
  {
    type: 'file',
    filePath: 'scripts/patchFiles.ts',
    reasons: ['deployPatches']
  },
  { type: 'file', filePath: 'scripts/prepare.sh', reasons: ['prepare'] }
]

/**
 * package.json without the fields no native build reads. The rest holds
 * settings some do, such as Reanimated's static feature flags, and a field
 * a library adds later counts without a change here.
 */
function packageJsonSource(projectRoot: string): HashSource {
  const text = fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8')
  const settings = JSON.parse(text)
  for (const field of ['version', 'scripts', 'lint-staged']) {
    // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
    delete settings[field]
  }
  return {
    type: 'contents',
    id: 'packageJson:settings',
    contents: JSON.stringify(settings),
    reasons: ['packageJson:settings']
  }
}

function recipeSources(version: number): HashSource[] {
  if (version === 1) return []
  return [
    {
      type: 'contents',
      id: 'debugRecipe',
      contents: String(version),
      reasons: ['debugRecipe']
    }
  ]
}

const FINGERPRINT_OPTIONS: Options = {
  ignorePaths: IGNORE_PATHS,
  // Hashed by default, though no debug build's native code depends on them:
  sourceSkips:
    SourceSkips.PackageJsonScriptsAll |
    SourceSkips.GitIgnore |
    SourceSkips.ExpoConfigVersions,
  // Pinned so the autolinking source does not depend on the Expo version:
  useRNCoreAutolinkingFromExpo: true,
  silent: true
}

/**
 * Content ids every fingerprint must have: both platforms' React Native and
 * Expo autolinking, and the Expo config.
 */
const REQUIRED_IDS = [
  'rncoreAutolinkingConfig:android',
  'rncoreAutolinkingConfig:ios',
  'expoAutolinkingConfig:android',
  'expoAutolinkingConfig:ios',
  'expoConfig'
]

export interface NativeFingerprint {
  hash: string
  variant: string
}

/**
 * Checks the required sources are present. `@expo/fingerprint` drops a failed
 * `expo-modules-autolinking` or Expo config call without failing, which would
 * give a hash that silently depends on the machine it ran on.
 */
export function checkSources(fingerprint: Fingerprint): void {
  const ids = new Set(
    fingerprint.sources.map(source =>
      source.type === 'contents' ? source.id : undefined
    )
  )
  const missing = REQUIRED_IDS.filter(id => !ids.has(id))
  if (missing.length > 0) {
    throw new Error(
      `Native fingerprint is incomplete (${missing.join(
        ', '
      )}): expo-modules-autolinking or the Expo config failed in this checkout`
    )
  }
}

export function variantOf(hash: string): string {
  return VARIANT_PREFIX + hash.slice(0, VARIANT_HASH_LENGTH)
}

export async function nativeFingerprint(
  projectRoot: string,
  recipeVersion: number = DEBUG_RECIPE_VERSION
): Promise<NativeFingerprint> {
  const fingerprint = await createFingerprintAsync(projectRoot, {
    ...FINGERPRINT_OPTIONS,
    extraSources: [
      ...EXTRA_SOURCES,
      packageJsonSource(projectRoot),
      ...recipeSources(recipeVersion)
    ]
  })
  checkSources(fingerprint)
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
