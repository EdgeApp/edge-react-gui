/**
 * @jest-environment node
 */

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  jest,
  test
} from '@jest/globals'
import fs from 'fs'
import os from 'os'
import path from 'path'

import {
  checkAutolinking,
  main,
  nativeFingerprint,
  runCli,
  variantOf
} from './nativeFingerprint'

// Each case hashes a small fixture project, never this repository:
jest.setTimeout(30000)

const autolinkingRoot = path.dirname(
  require.resolve('expo-modules-autolinking/package.json')
)

let root: string

function write(file: string, text: string): void {
  const target = path.join(root, file)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, text)
}

/**
 * A bare React Native project with one autolinked native package, and the
 * real `expo-modules-autolinking` CLI that `@expo/fingerprint` runs to list
 * the autolinked packages.
 */
function makeFixture(options: { brokenAutolinking?: boolean } = {}): void {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'nativeFingerprint-'))
  write(
    'package.json',
    JSON.stringify({
      name: 'fixture',
      version: '1.0.0',
      dependencies: { expo: '54.0.0', 'fixture-native': '1.0.0' }
    })
  )
  write(
    'package-lock.json',
    JSON.stringify({
      lockfileVersion: 3,
      packages: { 'node_modules/fixture-native': { version: '1.0.0' } }
    })
  )
  write('.gitignore', 'node_modules/\n')
  write('src/index.ts', "export const greeting = 'hello'\n")
  write('ios/Podfile', "platform :ios, '15.1'\n")
  write('ios/edge/AppDelegate.swift', 'import UIKit\n')
  write('android/settings.gradle', "include ':app'\n")
  write('android/app/build.gradle', 'android {}\n')
  write(
    'android/app/src/main/java/co/edgesecure/app/MainActivity.kt',
    'class MainActivity\n'
  )
  write('patches/fixture-native+1.0.0.patch', '--- a\n+++ b\n')
  write(
    'node_modules/expo/package.json',
    JSON.stringify({ name: 'expo', version: '54.0.0' })
  )
  write(
    'node_modules/react-native/package.json',
    JSON.stringify({ name: 'react-native', version: '0.86.0' })
  )
  write(
    'node_modules/fixture-native/package.json',
    JSON.stringify({ name: 'fixture-native', version: '1.0.0' })
  )
  write(
    'node_modules/fixture-native/fixture-native.podspec',
    "Pod::Spec.new do |s|\n  s.name = 'fixture-native'\nend\n"
  )
  write('node_modules/fixture-native/ios/FixtureNative.m', '// native\n')
  if (options.brokenAutolinking === true) {
    // An autolinking CLI that fails, as `react-native-config` does on a
    // machine missing a tool it runs:
    write(
      'node_modules/expo-modules-autolinking/package.json',
      JSON.stringify({ name: 'expo-modules-autolinking', version: '3.0.0' })
    )
    write(
      'node_modules/expo-modules-autolinking/bin/expo-modules-autolinking.js',
      'process.exit(1)\n'
    )
  } else {
    fs.symlinkSync(
      autolinkingRoot,
      path.join(root, 'node_modules/expo-modules-autolinking'),
      'dir'
    )
  }
}

async function hashOf(): Promise<string> {
  return (await nativeFingerprint(root)).hash
}

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
  jest.restoreAllMocks()
})

describe('nativeFingerprint on a fixture project', () => {
  beforeEach(() => {
    makeFixture()
  })

  test('ignores the files npm run prepare writes and worktree leftovers', async () => {
    const before = await hashOf()

    write('ios/EdgeApiKey.swift', 'let key = "a"\n')
    write('ios/EdgeApiSecret.c', 'secret\n')
    write('ios/EdgeApiSecret.h', 'secret\n')
    write('android/app/src/main/cpp/edge_api_secret.c', 'secret\n')
    write('android/app/src/main/cpp/edge_api_secret.h', 'secret\n')
    write(
      'android/app/src/main/java/co/edgesecure/app/EdgeApiKey.java',
      'class EdgeApiKey {}\n'
    )
    write('ios/edge/GoogleService-Info.plist', '<plist/>\n')
    write('android/app/google-services.json', '{}\n')
    write('android/local.properties', 'sdk.dir=/somewhere\n')
    write('android/.kotlin/sessions/a.salive', '\n')
    write(
      'ios/edge.xcodeproj/xcuserdata/someone.xcuserdatad/state.plist',
      '<plist/>\n'
    )
    write('android/app/src/main/assets/edge-core/edge-core.js', 'core\n')
    write('android/app/src/main/assets/saplingtree/tree.json', '{}\n')
    write('android/app/src/main/assets/piratesaplingtree/tree.json', '{}\n')
    write('ios/edge-core/edge-core.js', 'core\n')
    write('ios/main.jsbundle', 'bundle\n')
    write('android/java_pid1.hprof', 'heap\n')
    write('ios/Podfile.lock', 'PODFILE CHECKSUM: 1\n')
    expect(await hashOf()).toBe(before)

    // patch-package rewrites an autolinked native package:
    write('node_modules/fixture-native/ios/FixtureNative.m', '// patched\n')
    expect(await hashOf()).toBe(before)
  })

  test('a JS-only edit leaves the hash unchanged', async () => {
    const before = await hashOf()
    write('src/index.ts', "export const greeting = 'changed'\n")
    write('src/components/New.tsx', 'export const New = null\n')
    expect(await hashOf()).toBe(before)
  })

  test.each([
    ['ios/', 'ios/edge/AppDelegate.swift', 'import UIKit // changed\n'],
    ['android/', 'android/app/build.gradle', 'android { compileSdk 35 }\n'],
    [
      'a native dependency in package-lock.json',
      'package-lock.json',
      JSON.stringify({
        lockfileVersion: 3,
        packages: { 'node_modules/fixture-native': { version: '1.0.1' } }
      })
    ],
    ['patches/', 'patches/fixture-native+1.0.0.patch', '--- a\n+++ c\n']
  ])('an edit to %s changes the hash', async (_, file, text) => {
    const before = await hashOf()
    write(file, text)
    expect(await hashOf()).not.toBe(before)
  })

  test('the variant is debug- and the first 24 hex of the hash', async () => {
    const { hash, variant } = await nativeFingerprint(root)
    expect(hash).toMatch(/^[0-9a-f]{40}$/)
    expect(variant).toBe(`debug-${hash.slice(0, 24)}`)
    expect(variant.length).toBeLessThanOrEqual(32)
  })

  test('main prints the hash and variant as JSON', async () => {
    const log = jest.spyOn(console, 'log').mockImplementation(() => {})
    await main(root)
    expect(log).toHaveBeenCalledTimes(1)
    const printed = JSON.parse(String(log.mock.calls[0][0]))
    expect(printed).toEqual(await nativeFingerprint(root))
  })
})

describe('runCli', () => {
  test('prints the error and exits 1 when hashing fails', async () => {
    makeFixture({ brokenAutolinking: true })
    const error = jest.spyOn(console, 'error').mockImplementation(() => {})
    await runCli(root)
    expect(process.exitCode).toBe(1)
    process.exitCode = undefined
    expect(String(error.mock.calls[0][0])).toContain('no autolinking sources')
  })
})

describe('autolinking sources', () => {
  test('a project whose autolinking fails is an error', async () => {
    makeFixture({ brokenAutolinking: true })
    await expect(nativeFingerprint(root)).rejects.toThrow(
      'Native fingerprint has no autolinking sources (rncoreAutolinkingConfig:android, rncoreAutolinkingConfig:ios)'
    )
  })

  test('checkAutolinking names the missing platform', () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'nativeFingerprint-'))
    expect(() => {
      checkAutolinking({
        hash: 'x',
        sources: [
          {
            type: 'contents',
            id: 'rncoreAutolinkingConfig:android',
            contents: '{}',
            reasons: [],
            hash: 'y'
          },
          { type: 'dir', filePath: 'ios', reasons: [], hash: 'z' }
        ]
      })
    }).toThrow('(rncoreAutolinkingConfig:ios)')
  })

  test('variantOf keeps 24 hex', () => {
    expect(variantOf('0123456789abcdef0123456789abcdef01234567')).toBe(
      'debug-0123456789abcdef01234567'
    )
  })
})
