import { afterEach, describe, expect, it } from '@jest/globals'
import { createHash } from 'crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import {
  androidApks,
  androidSigning,
  buildAndroid,
  buildIos,
  configsFor,
  runTests,
  secretDirectory,
  setAndroidVersion,
  setup,
  signAndroid,
  signIos,
  appFor,
  MAESTRO_BRANCHES,
  keystoreProfileOf,
  PRODUCTION_PROFILE,
  profileOf,
  RELEASE_KEYSTORE,
  STORE_BRANCHES,
  VARIANT_REFUSED_BRANCHES,
  buildIosMaestro,
  buildAndroidMaestro,
  signAndroidMaestro,
  buildIosE2e,
  signIosE2e,
  buildAndroidE2e,
  signAndroidE2e,
  buildIosDebug,
  signIosDebug,
  buildAndroidDebug,
  signAndroidDebug,
  nativeFingerprintOf,
  refuseDebugOn,
  e2eKeyDigest,
  readE2eKey,
  setConfigFlags,
  writeE2eKey,
  simulatorApp,
  appStoreVersion,
  uploadIos,
  uploadsToTestflight,
  versionSuffix,
  writeSecrets,
  buildCli,
  cliPlatform,
  cliReleaseNotes,
  cliReleaseVersion,
  cliVersion,
  nextPage,
  publishCliRelease,
  releaseCli,
  PUBLISH_CLI_PARAM,
  TEST_SERVERS_PARAM
} from './Masonfile'
import { MAX_SECRET_LEN } from './scripts/makeApiSigner'
import { stampGradle } from './scripts/updateVersion'

type Call = [string, ...unknown[]]

// The node selectors the stages use: on-prem before cloud, builders only.
const APPLE = [
  { type: 'on-prem', os: 'macos', arch: 'arm64', labels: ['builder'] },
  { type: 'cloud', os: 'macos', arch: 'arm64', labels: ['builder'] }
]
const ANDROID = [
  { type: 'on-prem', os: 'linux', arch: 'x64', labels: ['builder'] },
  { type: 'on-prem', os: 'linux', arch: 'arm64', labels: ['builder'] },
  { type: 'on-prem', os: 'macos', arch: 'arm64', labels: ['builder'] },
  { type: 'cloud', os: 'linux', arch: 'x64', labels: ['builder'] },
  { type: 'cloud', os: 'linux', arch: 'arm64', labels: ['builder'] },
  { type: 'cloud', os: 'macos', arch: 'arm64', labels: ['builder'] }
]
const LINUX = [
  { type: 'on-prem', os: 'linux', arch: 'x64', labels: ['builder'] },
  { type: 'cloud', os: 'linux', arch: 'x64', labels: ['builder'] }
]
const SIGN = {
  type: 'on-prem',
  os: 'macos',
  arch: 'arm64',
  labels: ['android-signing']
}

/** A recording `Setup` for one branch, with a run's params. */
function recordSetup(
  branch: string,
  params: Record<string, unknown> = {}
): { calls: Call[]; m: any } {
  const calls: Call[] = []
  const m = {
    branch,
    params,
    apiVersion: (...args: unknown[]) => calls.push(['apiVersion', ...args]),
    buildNumber: (...args: unknown[]) => calls.push(['buildNumber', ...args]),
    // Each returns a reference, as Mason's builder does, for `needs`.
    stage: (name: string, ...args: unknown[]) => {
      calls.push(['stage', name, ...args])
      return { name, kind: 'stage' }
    },
    parallel: (name: string, ...args: unknown[]) => {
      calls.push(['parallel', name, ...args])
      return { name, kind: 'group' }
    },
    // The workflow's stages are recorded as if declared on `m`.
    workflow: (name: string, options: unknown, declare: (w: any) => void) => {
      calls.push(['workflow', name, options])
      declare(m)
    }
  }
  return { calls, m }
}

/** The temporary checkouts the tests made, removed after each test. */
const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true })
})

/** A checkout with package.json and build.gradle, and a recording `Stage` on it. */
function recordStage(
  branch: string,
  params: Record<string, unknown> = {}
): {
  calls: Call[]
  ctx: any
  root: string
} {
  const root = mkdtempSync(join(tmpdir(), 'masonfile-'))
  roots.push(root)
  mkdirSync(join(root, 'android/app'), { recursive: true })
  // The repository's own build.gradle, so the stamping follows its real lines.
  copyFileSync(
    join(__dirname, 'android/app/build.gradle'),
    join(root, 'android/app/build.gradle')
  )
  writeFileSync(join(root, 'package.json'), '{"version":"4.53.0"}')
  const calls: Call[] = []
  const ctx = {
    workspace: root,
    run: { branch, params },
    sh: async (...args: unknown[]) => calls.push(['sh', ...args]),
    exec: async (...args: unknown[]) => calls.push(['exec', ...args]),
    publish: async (...args: unknown[]) => calls.push(['publish', ...args]),
    writeSecretFile: async (...args: unknown[]) =>
      calls.push(['writeSecretFile', ...args]),
    getBuildNumber: (key: string) => {
      calls.push(['getBuildNumber', key])
      return '26103001'
    },
    artifacts: {
      save: async (...args: unknown[]) => calls.push(['save', ...args])
    },
    stash: async (...args: unknown[]) => calls.push(['stash', ...args]),
    unstash: async (...args: unknown[]) => calls.push(['unstash', ...args]),
    // A declared secret file, written where the worker would keep it.
    secretFile: (name: string) => {
      calls.push(['secretFile', name])
      return join(root, 'secrets', name)
    },
    output: async (stage: string) => {
      calls.push(['output', stage])
      return { version: '4.53.0-d', build: '26103001' }
    },
    log: {
      section: async (title: string, body: () => Promise<unknown>) => {
        calls.push(['section', title])
        return await body()
      }
    },
    fs: {
      read: async (path: string) => readFileSync(join(root, path), 'utf8')
    }
  }
  return { calls, ctx, root }
}

/** Where xcodebuild writes the iPhone Simulator app. */
const SIMULATOR_PRODUCTS =
  'build/derivedData/Build/Products/Release-iphonesimulator'

const commands = (calls: Call[]): unknown[] =>
  calls.filter(([kind]) => kind === 'sh').map(call => call[1])

/** One request the fake GitHub saw. */
interface GitHubRequest {
  method: string
  host: string
  path: string
  headers: Record<string, string>
  body: any
}

/**
 * A fake GitHub API for the CLI's releases: `releases` lists what is there
 * already, a new draft is release 7, and `status` makes every call fail.
 */
function fakeGitHub(
  releases: Array<{ id: number; tag_name: string; draft: boolean }>,
  status = 200,
  pageSize = 100
): {
  fetch: (url: string, init: any) => Promise<any>
  requests: GitHubRequest[]
  uploads: Array<{ name: string; body: string }>
} {
  const requests: GitHubRequest[] = []
  const uploads: Array<{ name: string; body: string }> = []
  const url = (tag: string): string =>
    `https://github.com/EdgeApp/edge-react-gui/releases/tag/${tag}`
  const respond = (code: number, json?: unknown, link?: string) => ({
    ok: code < 300,
    status: code,
    headers: new Headers(link != null ? { link } : {}),
    json: async () => json,
    text: async () => JSON.stringify(json ?? { message: 'Bad credentials' })
  })
  const fetch = async (address: string, init: any) => {
    const parsed = new URL(address)
    const body =
      init.body instanceof Uint8Array
        ? Buffer.from(init.body).toString('utf8')
        : init.body
    requests.push({
      method: init.method,
      host: parsed.host,
      path: parsed.pathname + parsed.search,
      headers: init.headers,
      body
    })
    if (status >= 300) return respond(status)
    if (init.method === 'GET') {
      // Pages as GitHub gives them, each naming the next in a Link header.
      const page = Number(parsed.searchParams.get('page') ?? '1')
      const start = (page - 1) * pageSize
      const next = new URL(address)
      next.searchParams.set('page', String(page + 1))
      return respond(
        200,
        releases
          .slice(start, start + pageSize)
          .map(r => ({ ...r, html_url: url(r.tag_name) })),
        start + pageSize < releases.length
          ? `<${next.toString()}>; rel="next", <${address}>; rel="first"`
          : undefined
      )
    }
    if (init.method === 'DELETE') return respond(204)
    if (parsed.host === 'uploads.github.com') {
      uploads.push({ name: parsed.searchParams.get('name') ?? '', body })
      return respond(201, {})
    }
    if (init.method === 'POST') return respond(201, { id: 7 })
    return respond(200, { id: 7, html_url: url('cli-v4.53.0') })
  }
  return { fetch, requests, uploads }
}

describe('Masonfile', () => {
  it('tests first, then builds each platform with its tools', () => {
    for (const branch of [
      'develop',
      'beta',
      'coinhub',
      'airbitz',
      'yolo',
      'master',
      'feature/x'
    ]) {
      const { calls, m } = recordSetup(branch)
      setup(m)
      expect(calls.map(call => call[0])).toEqual([
        'apiVersion',
        'buildNumber',
        'buildNumber',
        'workflow',
        'stage',
        'parallel',
        // The CLI's group; its release only on request.
        'parallel'
      ])
      // Pushes to these branches build; any other branch on request.
      expect(calls[3]).toEqual([
        'workflow',
        'build',
        {
          triggers: [
            {
              push: true,
              branches: ['master', 'develop', 'staging', 'beta']
            },
            { request: true }
          ],
          params: {
            testServers: TEST_SERVERS_PARAM,
            publishCli: PUBLISH_CLI_PARAM,
            e2e: { type: 'boolean', default: false },
            maestro: { type: 'boolean', default: false },
            production: { type: 'boolean', default: false },
            debug: { type: 'boolean', default: false }
          }
        }
      ])
      // Each branch numbers its own app ID's builds.
      expect(calls[1][1]).toBe(appFor(branch))
      expect(calls[1][2]).toEqual({
        format: 'YYMMDDCC',
        timeZone: 'America/Los_Angeles',
        block: branch === 'master' ? 3 : 1
      })

      // On-prem before cloud, and Linux before a Mac.
      const [, name, test] = calls[4] as [string, string, any]
      expect(name).toBe('test')
      expect(test.on).toEqual(ANDROID)
      expect(test.tools).toEqual({ node: '22' })
      expect(test.timeout).toBe('1h')
      expect(test.activityTimeout).toBe('30m')
      expect(test.secrets).toBeUndefined()
      expect(test.run).toBe(runTests)

      const [, group, stages, options] = calls[5] as [string, string, any, any]
      expect(group).toBe('build')
      expect(options).toEqual({ failFast: false })
      const configs = configsFor(branch)
      // iOS archives unsigned on a builder Mac, then signs for the App Store.
      const app = appFor(branch)
      const [ios, iosSign, iosUpload] = stages.ios
      expect(ios.name).toBe('build')
      expect(ios.tools).toEqual({
        node: '22',
        xcode: '>=26',
        cocoapods: '1.16.2'
      })
      expect(ios.on).toEqual(APPLE)
      expect(ios.run).toBe(buildIos)
      expect(iosSign).toEqual({
        name: 'sign',
        on: APPLE,
        checkout: false,
        apple: { distribution: 'adHoc', app },
        timeout: '2h',
        activityTimeout: '30m',
        publishes: [app],
        run: signIos
      })
      // Only master's build is signed for the App Store and sent to TestFlight.
      expect(stages.ios.length).toBe(uploadsToTestflight(branch) ? 3 : 2)
      if (uploadsToTestflight(branch))
        expect(iosUpload).toEqual({
          name: 'testflight',
          on: APPLE,
          checkout: false,
          apple: { distribution: 'appStore', app },
          timeout: '2h',
          activityTimeout: '30m',
          run: uploadIos
        })
      // Android builds on a builder machine, then signs on the signing Mac.
      const [build, sign] = stages.android
      expect(build.name).toBe('build')
      expect(build.on).toEqual(ANDROID)
      // Until these builds ship, they upload nothing to Sentry.
      for (const stage of [ios, build]) {
        expect(stage.env).toEqual({ SENTRY_DISABLE_AUTO_UPLOAD: 'true' })
        expect([stage.timeout, stage.activityTimeout]).toEqual(['3h', '30m'])
      }
      expect(ios.configs).toEqual(configs)
      expect(ios.secrets).toContain('GoogleService-Info.plist')
      expect(ios.publishes).toBeUndefined()
      expect(ios.buildNumbers).toEqual([app])
      expect(build.tools.androidLicenses).toBe('accept')
      expect(build.tools.android).toEqual(
        expect.arrayContaining(['platforms;android-35', 'build-tools;35.0.0'])
      )
      expect(build.configs).toEqual(configs)
      expect(build.secrets).toContain('google-services.json')
      expect(build.publishes).toBeUndefined()
      expect(build.buildNumbers).toEqual([app])
      expect(build.run).toBe(buildAndroid)
      // Only the sign stage, on the signing node and with no checkout, gets
      // the keystores and deploy-config.json; no other stage declares them.
      expect(sign).toMatchObject({
        name: 'sign',
        on: SIGN,
        checkout: false,
        configs,
        publishes: [app],
        run: signAndroid
      })
      expect(sign.secrets).toEqual([
        'deploy-config.json',
        'edge-release-keystore.jks',
        'edge-beta-keystore.jks',
        'edge-develop-keystore.jks',
        'coinhub-keystore.jks',
        'airbitzbd-keystore.jks'
      ])
      expect(sign.tools).toEqual({
        java: '17',
        android: ['build-tools;36.1.0'],
        androidLicenses: 'accept'
      })
      for (const stage of [test, ios, iosSign, build])
        expect(
          (stage.secrets ?? []).some(
            (name: string) =>
              name.endsWith('.jks') || name === 'deploy-config.json'
          )
        ).toBe(false)
    }
  })

  it('runs the Jest suite after a clean install and prepare', async () => {
    const { calls, ctx } = recordStage('develop')
    await runTests(ctx)
    expect(commands(calls)).toEqual([
      'npm ci',
      'npm run prepare',
      'npm test -- --ci'
    ])
  })

  it('names each stage’s phases, in order, as Jenkins did', async () => {
    const sections = async (
      branch: string,
      stage: (ctx: any) => Promise<unknown>
    ): Promise<unknown[]> => {
      const { calls, ctx } = recordStage(branch)
      await stage(ctx)
      return calls.filter(([kind]) => kind === 'section').map(call => call[1])
    }
    expect(await sections('develop', runTests)).toEqual([
      'Install packages',
      'Prepare',
      'Jest'
    ])
    const prepared = ['Secret files', 'Install packages', 'Prepare']
    expect(await sections('develop', buildIos)).toEqual([
      ...prepared,
      'Version 4.53.0-d (26103001)',
      'CocoaPods',
      'Archive',
      'Save the archive',
      'Stash the archive for signing'
    ])
    expect(await sections('develop', buildAndroid)).toEqual([
      ...prepared,
      'Version 4.53.0-d (26103001)',
      'Build the APK',
      'Stash the APKs for signing'
    ])
    expect(await sections('master', buildAndroid)).toEqual([
      ...prepared,
      'Version 4.53.0 (26103001)',
      'Build the AAB and APKs',
      'Save the AAB',
      'Stash the APKs for signing'
    ])
  })

  it('builds master’s universal APK and its two ABI APKs, and stashes them for signing', async () => {
    const { calls, ctx, root } = recordStage('master')
    expect(await buildAndroid(ctx)).toEqual({ version: '4.53.0' })
    expect(commands(calls)).toEqual([
      'npm ci',
      'npm run prepare',
      './gradlew bundleRelease assembleRelease -PabiSplits'
    ])
    const gradle = readFileSync(join(root, 'android/app/build.gradle'), 'utf8')
    expect(gradle).toContain('versionCode 26103001')
    expect(gradle).toContain('versionName "4.53.0"')
    // Only those lines change: the split APKs' offsets stay as they are.
    const original = readFileSync(
      join(__dirname, 'android/app/build.gradle'),
      'utf8'
    )
    expect(gradle.split('\n').length).toBe(original.split('\n').length)
    expect(gradle).toContain("['armeabi-v7a': 1, 'arm64-v8a': 2]")
    expect(calls.filter(([kind]) => kind === 'save')).toEqual([
      ['save', 'android-aab', 'android/app/build/outputs/bundle/release/*.aab']
    ])
    // Nothing is published from the pool machine: the APKs go to signing.
    expect(calls.filter(([kind]) => kind === 'publish')).toEqual([])
    const apks = 'android/app/build/outputs/apk/release'
    expect(calls.filter(([kind]) => kind === 'stash')).toEqual([
      [
        'stash',
        'android-apks',
        [
          `${apks}/app-universal-release.apk`,
          `${apks}/app-armeabi-v7a-release.apk`,
          `${apks}/app-arm64-v8a-release.apk`
        ]
      ]
    ])
    // The Firebase config ships in the app, so it is readable; the rest stay owner-only.
    expect(calls.filter(([kind]) => kind === 'writeSecretFile')).toEqual([
      ['writeSecretFile', 'config.json', '.', {}],
      ['writeSecretFile', 'edgeKey.json', '.', {}],
      ['writeSecretFile', 'keys.json', '.', {}],
      [
        'writeSecretFile',
        'google-services.json',
        'android/app',
        { mode: 0o644 }
      ]
    ])
  })

  it('builds one APK on other branches and stashes it', async () => {
    const { calls, ctx, root } = recordStage('develop')
    expect(await buildAndroid(ctx)).toEqual({ version: '4.53.0-d' })
    expect(commands(calls)).toContain('./gradlew assembleRelease')
    expect(calls.filter(([kind]) => kind === 'save')).toEqual([])
    expect(calls.filter(([kind]) => kind === 'stash')).toEqual([
      [
        'stash',
        'android-apks',
        ['android/app/build/outputs/apk/release/app-release.apk']
      ]
    ])
    expect(
      readFileSync(join(root, 'android/app/build.gradle'), 'utf8')
    ).toContain('versionName "4.53.0-d"')
  })

  it('signs the stashed APKs with the branch’s keystore and publishes them', async () => {
    const deployConfig = {
      edge: {
        androidKeyStore: 'edge-release-keystore.jks',
        androidKeyStoreAlias: 'edge',
        androidKeyStorePassword: 'release-pass',
        android: {
          develop: {
            androidKeyStore: 'edge-develop-keystore.jks',
            androidKeyStorePassword: 'develop-pass'
          }
        }
      }
    }
    const sign = async (branch: string) => {
      const { calls, ctx, root } = recordStage(branch)
      mkdirSync(join(root, 'secrets'))
      writeFileSync(
        join(root, 'secrets', 'deploy-config.json'),
        JSON.stringify(deployConfig)
      )
      await signAndroid(ctx)
      return { calls, root }
    }
    const { calls, root } = await sign('develop')
    expect(calls[0]).toEqual(['section', 'Unstash the APKs'])
    expect(calls[1]).toEqual(['unstash', 'android-apks'])
    expect(calls.filter(([kind]) => kind === 'output')).toEqual([
      ['output', 'build/android/build']
    ])
    expect(calls.filter(([kind]) => kind === 'secretFile')).toEqual([
      ['secretFile', 'deploy-config.json'],
      ['secretFile', 'edge-develop-keystore.jks']
    ])
    const keystore = join(root, 'secrets', 'edge-develop-keystore.jks')
    const apksigner = '"$ANDROID_HOME/build-tools/36.1.0/apksigner"'
    // The password and alias reach apksigner by its environment, never its arguments.
    expect(calls.filter(([kind]) => kind === 'sh')).toEqual([
      ['sh', 'mkdir -p signed'],
      [
        'sh',
        `${apksigner} sign --ks "${keystore}" --ks-key-alias "$KEY_ALIAS" --ks-pass env:KEY_PASSWORD --key-pass env:KEY_PASSWORD --out signed/app-release.apk android/app/build/outputs/apk/release/app-release.apk`,
        { env: { KEY_ALIAS: 'edge', KEY_PASSWORD: 'develop-pass' } }
      ],
      ['sh', `${apksigner} verify signed/app-release.apk`]
    ])
    expect(calls.filter(([kind]) => kind === 'publish')).toEqual([
      [
        'publish',
        {
          app: 'app.edge.develop',
          platform: 'android',
          path: 'signed/app-release.apk',
          changelog: 'develop 4.53.0-d'
        }
      ]
    ])
    expect(
      calls.filter(([kind]) => kind === 'section').map(call => call[1])
    ).toEqual([
      'Unstash the APKs',
      'Sign with edge-develop-keystore.jks',
      'Publish'
    ])
    // master signs and publishes the universal APK and each ABI's as a variant.
    const master = await sign('master')
    expect(
      master.calls.filter(([kind]) => kind === 'publish').map(call => call[1])
    ).toEqual([
      expect.objectContaining({ path: 'signed/app-universal-release.apk' }),
      expect.objectContaining({
        variant: 'armeabi-v7a',
        path: 'signed/app-armeabi-v7a-release.apk'
      }),
      expect.objectContaining({
        variant: 'arm64-v8a',
        path: 'signed/app-arm64-v8a-release.apk'
      })
    ])
    expect(
      master.calls.find(
        ([kind, line]) => kind === 'sh' && String(line).includes(' sign ')
      )![2]
    ).toEqual({ env: { KEY_ALIAS: 'edge', KEY_PASSWORD: 'release-pass' } })
  })

  it('merges a branch’s Android signing as scripts/deploy.ts does, and refuses a gap', () => {
    const config = {
      edge: {
        androidKeyStore: 'a.jks',
        androidKeyStoreAlias: 'top',
        android: {
          androidKeyStorePassword: 'android-pass',
          beta: { androidKeyStore: 'b.jks' }
        }
      }
    }
    expect(androidSigning(config, 'beta')).toEqual({
      keystore: 'b.jks',
      alias: 'top',
      password: 'android-pass'
    })
    expect(androidSigning(config, 'feature/x').keystore).toBe('a.jks')
    expect(() => androidSigning({}, 'develop')).toThrow(
      'deploy-config.json has no androidKeyStore for develop'
    )
    expect(() => androidSigning(null, 'develop')).toThrow(
      'deploy-config.json has no androidKeyStore for develop'
    )
    expect(androidApks('develop')).toEqual([{ file: 'app-release.apk' }])
  })

  it('stamps the iOS version with agvtool and archives', async () => {
    const { calls, ctx } = recordStage('yolo')
    expect(await buildIos(ctx)).toEqual({
      version: '4.53.0-yolo',
      build: '26103001'
    })
    expect(calls.filter(([kind]) => kind === 'exec').slice(-2)).toEqual([
      [
        'exec',
        'agvtool',
        ['new-marketing-version', '4.53.0-yolo'],
        { cwd: 'ios' }
      ],
      ['exec', 'agvtool', ['new-version', '-all', '26103001'], { cwd: 'ios' }]
    ])
    expect(calls.filter(([kind]) => kind === 'writeSecretFile')).toEqual([
      ['writeSecretFile', 'config.json', '.', {}],
      ['writeSecretFile', 'edgeKey.json', '.', {}],
      ['writeSecretFile', 'keys.json', '.', {}],
      [
        'writeSecretFile',
        'GoogleService-Info.plist',
        'ios/edge',
        { mode: 0o644 }
      ]
    ])
    const sh = commands(calls)
    expect(sh.slice(-2)[0]).toBe('npm run prepare.ios')
    // CocoaPods runs without forced colour, so podspecs read plain output.
    expect(
      calls.find(
        ([kind, line]) => kind === 'sh' && line === 'npm run prepare.ios'
      )
    ).toEqual(['sh', 'npm run prepare.ios', { color: false }])
    expect(sh.at(-1)).toMatch(/^xcodebuild archive /)
    // The archive is kept, and stashed with the entitlements for signing.
    expect(calls.slice(-5)).toEqual([
      ['section', 'Save the archive'],
      ['save', 'ios-archive', 'build/edge.xcarchive/**'],
      ['section', 'Stash the archive for signing'],
      [
        'stash',
        'ios-build',
        ['build/edge.xcarchive/**', 'ios/edge/edge.entitlements']
      ],
      // Handed to the sign stage, which reserves no number of its own.
      ['getBuildNumber', 'co.edgesecure.app']
    ])
  })

  it('gives the App Store the numeric version without the branch suffix', () => {
    expect(appStoreVersion('4.53.0-d')).toBe('4.53.0')
    expect(appStoreVersion('4.53.0-paul-mason')).toBe('4.53.0')
    expect(appStoreVersion('4.53.0')).toBe('4.53.0')
  })

  it('builds each branch under its app ID: develop, beta and coinhub their own', () => {
    expect(appFor('develop')).toBe('app.edge.develop')
    expect(appFor('beta')).toBe('app.edge.beta')
    expect(appFor('coinhub')).toBe('app.coinhubatm.wallet')
    for (const branch of ['master', 'staging', 'feature/x'])
      expect(appFor(branch)).toBe('co.edgesecure.app')
  })

  it('signs the stashed archive ad hoc and publishes it under the branch’s app ID', async () => {
    for (const [branch, app] of [
      ['develop', 'app.edge.develop'],
      ['beta', 'app.edge.beta'],
      ['master', 'co.edgesecure.app']
    ]) {
      const { calls, ctx } = recordStage(branch)
      // Like Mason, a stage without buildNumbers has no build number.
      ctx.getBuildNumber = (key: string) => {
        throw new Error(`Stage build/ios/sign has no build number for ${key}`)
      }
      ctx.apple = {
        resign: async (...args: unknown[]) => {
          calls.push(['resign', ...args])
          return { ipa: 'build/edge-adhoc.ipa', bundles: [] }
        }
      }
      expect(await signIos(ctx)).toEqual({ version: '4.53.0-d' })
      expect(calls.filter(([kind]) => kind !== 'section')).toEqual([
        ['unstash', 'ios-build'],
        ['output', 'build/ios/build'],
        [
          'resign',
          {
            path: 'build/edge.xcarchive',
            output: 'build/edge-adhoc.ipa',
            entitlements: { [app]: 'ios/edge/edge.entitlements' }
          }
        ],
        [
          'publish',
          {
            app,
            platform: 'ios',
            path: 'build/edge-adhoc.ipa',
            changelog: `${branch} 4.53.0-d`
          }
        ]
      ])
    }
  })

  it('signs master’s archive for the App Store and uploads it to TestFlight', async () => {
    expect(uploadsToTestflight('master')).toBe(true)
    for (const branch of ['develop', 'beta', 'staging', 'feature/x'])
      expect(uploadsToTestflight(branch)).toBe(false)
    const { calls, ctx } = recordStage('master')
    ctx.run.commit = '0123456789abcdef'
    ctx.getBuildNumber = (key: string) => {
      throw new Error(
        `Stage build/ios/testflight has no build number for ${key}`
      )
    }
    ctx.apple = {
      resign: async (...args: unknown[]) => {
        calls.push(['resign', ...args])
        return { ipa: 'build/edge-appstore.ipa', bundles: [] }
      },
      testflight: async (...args: unknown[]) => {
        calls.push(['testflight', ...args])
        return { buildId: 'b', version: '4.53.0', buildNumber: '26103001' }
      }
    }
    expect(await uploadIos(ctx)).toEqual({
      version: '4.53.0-d',
      testflight: '26103001'
    })
    expect(calls.filter(([kind]) => kind !== 'section')).toEqual([
      ['unstash', 'ios-build'],
      ['output', 'build/ios/build'],
      [
        'resign',
        {
          path: 'build/edge.xcarchive',
          output: 'build/edge-appstore.ipa',
          entitlements: { 'co.edgesecure.app': 'ios/edge/edge.entitlements' },
          version: '4.53.0'
        }
      ],
      ['save', 'ios-appstore-ipa', 'build/edge-appstore.ipa'],
      [
        'testflight',
        {
          path: 'build/edge-appstore.ipa',
          usesNonExemptEncryption: false,
          whatToTest: 'master 4.53.0-d (26103001), 012345678'
        }
      ]
    ])
  })

  it('builds Maestro variants only on the Jenkinsfile’s Maestro branches', () => {
    for (const branch of [
      'develop',
      'staging',
      'master',
      'beta',
      'testMaestro',
      'yolo',
      'feature/x'
    ]) {
      const { calls, m } = recordSetup(branch)
      setup(m)
      const stages = calls[5][2] as any
      const maestro = MAESTRO_BRANCHES.includes(branch)
      expect(Object.keys(stages)).toEqual(
        maestro
          ? ['ios', 'android', 'ios-maestro', 'android-maestro']
          : ['ios', 'android']
      )
      if (!maestro) continue
      const app = appFor(branch)
      expect(stages['ios-maestro']).toMatchObject({
        on: APPLE,
        secrets: expect.arrayContaining(['config.json']),
        buildNumbers: [app],
        publishes: [app],
        run: buildIosMaestro
      })
      const [build, sign] = stages['android-maestro']
      expect(build).toMatchObject({
        name: 'build',
        on: ANDROID,
        buildNumbers: [app],
        run: buildAndroidMaestro
      })
      expect(sign).toMatchObject({
        name: 'sign',
        on: SIGN,
        checkout: false,
        publishes: [app],
        run: signAndroidMaestro
      })
    }
  })

  it('refuses a malformed config.json without quoting it', async () => {
    const { root } = recordStage('develop')
    const text = '{"A":"fixture-config-text",'
    writeFileSync(join(root, 'config.json'), text)
    const message = await setConfigFlags(root, {
      ENABLE_E2E_STACKS: true
    }).then(
      () => 'no error',
      (error: unknown) => String(error)
    )
    expect(message).toBe('Error: config.json is not valid JSON')
    expect(message.includes('fixture-config-text')).toBe(false)
    expect(readFileSync(join(root, 'config.json'), 'utf8')).toBe(text)
  })

  it('sets the Maestro flag in config.json and keeps the rest', async () => {
    const { root } = recordStage('develop')
    writeFileSync(
      join(root, 'config.json'),
      '{"A":1,"ENABLE_MAESTRO_BUILD":false}'
    )
    await setConfigFlags(root, { ENABLE_MAESTRO_BUILD: true })
    expect(JSON.parse(readFileSync(join(root, 'config.json'), 'utf8'))).toEqual(
      {
        A: 1,
        ENABLE_MAESTRO_BUILD: true
      }
    )
  })

  it('declares testServers as an optional boolean, off by default', () => {
    expect(TEST_SERVERS_PARAM).toEqual({ type: 'boolean', default: false })
  })

  it('sets the tester servers flag in config.json and keeps the rest', async () => {
    const { root } = recordStage('develop')
    writeFileSync(
      join(root, 'config.json'),
      '{"A":1,"ENABLE_TEST_SERVERS":false}'
    )
    await setConfigFlags(root, { ENABLE_TEST_SERVERS: true })
    expect(JSON.parse(readFileSync(join(root, 'config.json'), 'utf8'))).toEqual(
      {
        A: 1,
        ENABLE_TEST_SERVERS: true
      }
    )
  })

  it('points a build at the tester servers only when testServers is true', async () => {
    for (const [params, expected] of [
      [{ testServers: true }, true],
      [{ testServers: false }, undefined],
      [undefined, undefined]
    ] as Array<[Record<string, unknown> | undefined, boolean | undefined]>) {
      const { calls, ctx, root } = recordStage('feature/x', params)
      writeFileSync(join(root, 'config.json'), '{"A":1}')
      await buildAndroid(ctx)
      const config = JSON.parse(readFileSync(join(root, 'config.json'), 'utf8'))
      expect(config.ENABLE_TEST_SERVERS).toBe(expected)
      expect(config.A).toBe(1)
      expect(
        calls.some(
          call => call[0] === 'section' && call[1] === 'Tester servers'
        )
      ).toBe(expected === true)
    }
  })

  it('builds the iOS Maestro variant for the iPhone Simulator and publishes the zipped app', async () => {
    const { calls, ctx, root } = recordStage('develop')
    writeFileSync(join(root, 'config.json'), '{"A":1}')
    // develop's deploy patch names the app Edge Develop, as xcodebuild writes it.
    mkdirSync(join(root, SIMULATOR_PRODUCTS, 'Edge Develop.app'), {
      recursive: true
    })
    mkdirSync(join(root, SIMULATOR_PRODUCTS, 'Edge Develop.app.dSYM'))
    expect(await buildIosMaestro(ctx)).toEqual({ version: '4.53.0-d' })
    expect(JSON.parse(readFileSync(join(root, 'config.json'), 'utf8'))).toEqual(
      {
        A: 1,
        ENABLE_MAESTRO_BUILD: true
      }
    )
    expect(commands(calls).slice(-2)).toEqual([
      'npm run prepare.ios',
      'xcodebuild build -workspace ios/edge.xcworkspace -scheme edge -sdk iphonesimulator -arch arm64 -configuration Release -derivedDataPath build/derivedData'
    ])
    expect(calls.filter(([kind]) => kind === 'exec').at(-1)).toEqual([
      'exec',
      'ditto',
      [
        '-c',
        '-k',
        '--keepParent',
        `${SIMULATOR_PRODUCTS}/Edge Develop.app`,
        'build/edge-maestro.zip'
      ]
    ])
    expect(calls.filter(([kind]) => kind === 'publish')).toEqual([
      [
        'publish',
        {
          app: 'app.edge.develop',
          platform: 'ios',
          variant: 'maestro',
          path: 'build/edge-maestro.zip',
          changelog: 'develop 4.53.0-d'
        }
      ]
    ])
  })

  it('zips the one simulator app the build wrote, whatever the branch names it', async () => {
    const { root } = recordStage('beta')
    const products = join(root, SIMULATOR_PRODUCTS)
    mkdirSync(products, { recursive: true })
    await expect(simulatorApp(root)).rejects.toThrow(
      `${SIMULATOR_PRODUCTS} should hold one app, but holds none`
    )
    mkdirSync(join(products, 'Edge Beta.app'))
    expect(await simulatorApp(root)).toBe(`${SIMULATOR_PRODUCTS}/Edge Beta.app`)
    mkdirSync(join(products, 'Edge.app'))
    await expect(simulatorApp(root)).rejects.toThrow(
      `${SIMULATOR_PRODUCTS} should hold one app, but holds `
    )
  })

  it('builds the Android Maestro APK with the flag and stashes it for signing', async () => {
    const { calls, ctx, root } = recordStage('master')
    writeFileSync(join(root, 'config.json'), '{}')
    expect(await buildAndroidMaestro(ctx)).toEqual({ version: '4.53.0' })
    expect(
      JSON.parse(readFileSync(join(root, 'config.json'), 'utf8'))
        .ENABLE_MAESTRO_BUILD
    ).toBe(true)
    // No split APKs: a Maestro build is the plain release APK.
    expect(commands(calls).at(-1)).toBe('./gradlew assembleRelease')
    expect(calls.filter(([kind]) => kind === 'stash')).toEqual([
      [
        'stash',
        'android-maestro-apk',
        ['android/app/build/outputs/apk/release/app-release.apk']
      ]
    ])
  })

  it('signs the Android Maestro APK with the branch’s keystore and publishes it as the maestro variant', async () => {
    const { calls, ctx, root } = recordStage('beta')
    mkdirSync(join(root, 'secrets'))
    writeFileSync(
      join(root, 'secrets', 'deploy-config.json'),
      JSON.stringify({
        edge: {
          androidKeyStore: 'edge-release-keystore.jks',
          androidKeyStoreAlias: 'edge',
          androidKeyStorePassword: 'release-pass',
          android: { beta: { androidKeyStore: 'edge-beta-keystore.jks' } }
        }
      })
    )
    await signAndroidMaestro(ctx)
    expect(calls[1]).toEqual(['unstash', 'android-maestro-apk'])
    expect(calls.filter(([kind]) => kind === 'output')).toEqual([
      ['output', 'build/android-maestro/build']
    ])
    expect(calls.filter(([kind]) => kind === 'secretFile')).toContainEqual([
      'secretFile',
      'edge-beta-keystore.jks'
    ])
    expect(calls.filter(([kind]) => kind === 'publish')).toEqual([
      [
        'publish',
        {
          app: 'app.edge.beta',
          platform: 'android',
          variant: 'maestro',
          path: 'signed/app-release.apk',
          changelog: 'beta 4.53.0-d'
        }
      ]
    ])
  })

  it('refuses a build.gradle missing its version name or code', async () => {
    const { root } = recordStage('develop')
    writeFileSync(
      join(root, 'android/app/build.gradle'),
      'versionName "1.0.0"\n'
    )
    await expect(setAndroidVersion(root, '1.2.3', '7')).rejects.toThrow(
      'android/app/build.gradle has no /versionCode [0-9]+/g'
    )
    writeFileSync(join(root, 'android/app/build.gradle'), 'versionCode 1\n')
    await expect(setAndroidVersion(root, '1.2.3', '7')).rejects.toThrow(
      'android/app/build.gradle has no /versionName "[^"]*"/g'
    )
  })

  it('knows where every secret file goes, by its file name', () => {
    expect(
      [
        'config.json',
        'edgeKey.json',
        'keys.json',
        'deploy-config.json',
        'GoogleService-Info.plist',
        'google-services.json',
        'edge-release-keystore.jks',
        'airbitzbd-keystore.jks',
        'master/config.json',
        'fastlane.json'
      ].map(secretDirectory)
    ).toEqual([
      '.',
      '.',
      '.',
      '.',
      'ios/edge',
      'android/app',
      'keystores',
      'keystores',
      undefined,
      undefined
    ])
  })

  it('refuses a secret file with no directory', async () => {
    const { ctx } = recordStage('develop')
    await expect(writeSecrets(ctx, ['fastlane.json'])).rejects.toThrow(
      'No directory for fastlane.json'
    )
  })

  it('stamps build.gradle exactly as scripts/updateVersion.ts does', async () => {
    const original = readFileSync(
      join(__dirname, 'android/app/build.gradle'),
      'utf8'
    )
    const { root } = recordStage('develop')
    await setAndroidVersion(root, '4.53.0-d', '26103001')
    expect(readFileSync(join(root, 'android/app/build.gradle'), 'utf8')).toBe(
      stampGradle(original, { version: '4.53.0-d', build: 26103001 })
    )
    // A file missing either line fails both the same way.
    for (const pattern of [/versionName "[^"]*"/, /versionCode [0-9]+/]) {
      const broken = original.replace(pattern, '')
      writeFileSync(join(root, 'android/app/build.gradle'), broken)
      let jenkins = ''
      try {
        stampGradle(broken, { version: '1.0.0', build: 1 })
      } catch (error: unknown) {
        jenkins = String(error)
      }
      expect(jenkins).toMatch(/has no/)
      await expect(setAndroidVersion(root, '1.0.0', '1')).rejects.toThrow(
        jenkins.replace(/^Error: /, '')
      )
    }
  })

  it('gives each branch its suffix and configs', () => {
    expect(versionSuffix('develop')).toBe('-d')
    expect(versionSuffix('master')).toBe('')
    expect(versionSuffix('test-feta')).toBe('-feta')
    expect(versionSuffix('')).toBe('')
    expect(versionSuffix('paul/some_thing')).toBe('-paul-some-thing')
    // Every branch Jenkins' gitVersionFile.ts names gets the same suffix here.
    const jenkins = readFileSync(
      join(__dirname, 'scripts/gitVersionFile.ts'),
      'utf8'
    )
    const table = /const specialBranches[^{]*\{([^}]*)\}/.exec(jenkins)?.[1]
    const entries = [...(table ?? '').matchAll(/'?([\w-]+)'?: '([^']*)'/g)]
    expect(entries.length).toBeGreaterThan(10)
    for (const [, branch, suffix] of entries)
      expect([branch, versionSuffix(branch!)]).toEqual([branch, suffix])
    expect(configsFor('beta')).toEqual(['beta'])
    expect(configsFor('master')).toEqual([])
  })

  it('builds the CLI in every run, on a Mac and on Linux, and releases it only on request', () => {
    for (const [branch, publishCli] of [
      ['master', false],
      ['master', true],
      ['develop', false],
      ['paul/cli', true]
    ] as const) {
      const { calls, m } = recordSetup(branch, { publishCli })
      setup(m)
      // Its own build-number sequence.
      expect(calls[2]).toEqual([
        'buildNumber',
        'app.edge.cli',
        { format: 'YYMMDDCC', timeZone: 'America/Los_Angeles' }
      ])
      // Its own group, beside the app's builds, after the tests.
      const [, group, members, options] = calls[6] as [string, string, any, any]
      expect(group).toBe('cli')
      expect(options).toEqual({
        needs: [{ name: 'test', kind: 'stage' }],
        failFast: false
      })
      const common = {
        secrets: ['edgeCliKey.json'],
        // Listed under its own app ID, which reserves its build numbers.
        publishes: ['app.edge.cli'],
        timeout: '1h',
        activityTimeout: '30m',
        run: buildCli
      }
      // Each platform on its own OS, which compiles its signer.
      expect(members).toEqual({
        mac: { on: APPLE, tools: { node: '22', xcode: '>=26' }, ...common },
        linux: {
          on: LINUX,
          tools: { node: '22', apt: ['build-essential'] },
          ...common
        }
      })
      if (publishCli)
        expect(calls[7]).toEqual([
          'stage',
          'cli-release',
          {
            on: ANDROID,
            needs: [{ name: 'cli', kind: 'group' }],
            checkout: false,
            secrets: ['CLI_RELEASE_GITHUB_TOKEN'],
            timeout: '30m',
            activityTimeout: '10m',
            run: releaseCli
          }
        ])
      else expect(calls).toHaveLength(7)
      // The token reaches a requested release stage and nothing else.
      const declares = (name: string): unknown[] =>
        calls.filter(call => JSON.stringify(call).includes(name))
      expect(declares('CLI_RELEASE_GITHUB_TOKEN')).toHaveLength(
        publishCli ? 1 : 0
      )
    }
    expect(secretDirectory('edgeCliKey.json')).toBe('.')
  })

  it('names each node’s platform as Node.js does', () => {
    expect(cliPlatform({ os: 'macos', arch: 'arm64' })).toBe('darwin-arm64')
    expect(cliPlatform({ os: 'linux', arch: 'x64' })).toBe('linux-x64')
    expect(cliPlatform({ os: 'linux', arch: 'arm64' })).toBe('linux-arm64')
  })

  it('versions the CLI with package.json on master, and as a development version elsewhere', async () => {
    for (const [branch, version] of [
      ['master', '4.53.0'],
      ['develop', '4.53.0-dev-develop'],
      ['paul/cli', '4.53.0-dev-paul-cli'],
      ['paul/cliWip', '4.53.0-dev-paul-cliWip']
    ]) {
      const { ctx } = recordStage(branch)
      expect(await cliVersion(ctx)).toBe(version)
    }
    // Every run of characters semver refuses is one hyphen, none at the ends.
    expect(cliReleaseVersion('4.53.1', 'feature/x.y__z')).toBe(
      '4.53.1-dev-feature-x-y-z'
    )
    expect(cliReleaseVersion('4.53.1', '/odd/')).toBe('4.53.1-dev-odd')
  })

  it('builds, installs and tests the CLI release for its own platform', async () => {
    for (const [branch, node, platform, publishCli, version] of [
      [
        'paul/cli',
        { os: 'macos', arch: 'arm64' },
        'darwin-arm64',
        true,
        '4.53.0-dev-paul-cli'
      ],
      ['master', { os: 'linux', arch: 'x64' }, 'linux-x64', false, '4.53.0'],
      [
        'master',
        { os: 'macos', arch: 'arm64' },
        'darwin-arm64',
        true,
        '4.53.0'
      ],
      [
        'develop',
        { os: 'linux', arch: 'x64' },
        'linux-x64',
        false,
        '4.53.0-dev-develop'
      ]
    ] as const) {
      const { calls, ctx } = recordStage(branch, { publishCli })
      ctx.node = node
      expect(await buildCli(ctx)).toEqual({
        version,
        build: '26103001',
        platform
      })
      // Off master the development version goes into package.json first.
      const stamp =
        branch === 'master'
          ? []
          : [`npm pkg set version=${version}`, 'npm run cli:manifest']
      expect(calls).toContainEqual(['getBuildNumber', 'app.edge.cli'])
      expect(calls).toContainEqual([
        'writeSecretFile',
        'edgeCliKey.json',
        '.',
        {}
      ])
      expect(commands(calls)).toEqual([
        'npm ci',
        'npm run prepare',
        ...stamp,
        'npm run test:cli:offline:built',
        'npm run publish:cli -- --out build/cli-package --with-signer --allow-dirty --allow-unpushed --allow-broken-plugins',
        `node -r sucrase/register scripts/buildCliRelease.ts --package build/cli-package --out build/cli-release --platform ${platform}`,
        'rm -rf build/cli-install && EDGE_CLI_RELEASE_DIR="$PWD/build/cli-release" EDGE_CLI_PREFIX="$PWD/build/cli-install/app" EDGE_CLI_BINDIR="$PWD/build/cli-install/bin" bash build/cli-release/install.sh --user',
        'PATH="$PWD/build/cli-install/app/current/node/bin:$PATH" EDGE_CLI_BIN="$PWD/build/cli-install/app/current/package/edgeCli.js" npm run test:cli:offline'
      ])
      expect(
        calls.filter(([kind]) => kind === 'section').map(c => c[1])
      ).toEqual([
        'Secret files',
        'Install packages',
        'Prepare',
        ...(branch === 'master' ? [] : [`Version ${version}`]),
        'Offline suites',
        `Release ${version} (26103001) for ${platform}`,
        'Install and test',
        'Save'
      ])
      expect(calls).toContainEqual([
        'save',
        `app.edge.cli.${platform}`,
        'build/cli-release/*'
      ])
      // Only a run that asked to publish feeds the release stage.
      expect(calls.filter(([kind]) => kind === 'stash')).toEqual(
        publishCli
          ? [['stash', `cli-release-${platform}`, 'build/cli-release/*']]
          : []
      )
    }
  })

  /** A requested release stage, with each platform's stash unpacked as Mason would. */
  function releaseStage(
    options: {
      branch?: string
      version?: string
      builds?: Record<string, { version: string; build: string }>
      installers?: Record<string, string>
    } = {}
  ): { calls: Call[]; ctx: any; root: string } {
    const version = options.version ?? '4.53.0'
    const { calls, ctx, root } = recordStage(options.branch ?? 'master', {
      publishCli: true
    })
    const platforms: Record<string, string> = {
      'cli/mac': 'darwin-arm64',
      'cli/linux': 'linux-x64'
    }
    ctx.run.commit = '0123456789abcdef'
    ctx.output = async (stage: string) => {
      calls.push(['output', stage])
      return {
        version,
        build: '26112301',
        ...options.builds?.[stage],
        platform: platforms[stage]
      }
    }
    ctx.unstash = async (name: string, unstash: { into: string }) => {
      calls.push(['unstash', name, unstash])
      const platform = name.replace('cli-release-', '')
      const dir = join(root, unstash.into, 'build/cli-release')
      mkdirSync(dir, { recursive: true })
      writeFileSync(
        join(dir, `edge-cli-${version}-${platform}.tar.gz`),
        platform
      )
      writeFileSync(
        join(dir, 'install.sh'),
        options.installers?.[platform] ?? '#!/bin/bash\n'
      )
      writeFileSync(join(dir, 'SHA256SUMS'), 'this platform alone')
    }
    ctx.secret = (name: string) => {
      calls.push(['secret', name])
      return 'the-token'
    }
    return { calls, ctx, root }
  }

  it('releases both platforms on GitHub, with one SHA256SUMS over them', async () => {
    const { calls, ctx, root } = releaseStage()
    const logged: string[] = []
    ctx.log.info = (text: string) => logged.push(text)
    const github = fakeGitHub([])
    const saved = globalThis.fetch
    globalThis.fetch = github.fetch as typeof fetch
    try {
      expect(await releaseCli(ctx)).toEqual({
        url: 'https://github.com/EdgeApp/edge-react-gui/releases/tag/cli-v4.53.0',
        published: true
      })
    } finally {
      globalThis.fetch = saved
    }
    expect(calls).toContainEqual(['output', 'cli/mac'])
    expect(calls).toContainEqual(['output', 'cli/linux'])
    expect(calls).toContainEqual([
      'unstash',
      'cli-release-darwin-arm64',
      { into: 'build/cli-parts/darwin-arm64' }
    ])
    expect(calls).toContainEqual([
      'unstash',
      'cli-release-linux-x64',
      { into: 'build/cli-parts/linux-x64' }
    ])
    expect(calls).toContainEqual(['secret', 'CLI_RELEASE_GITHUB_TOKEN'])
    // Every file, in name order, under its own name.
    expect(github.uploads.map(upload => upload.name)).toEqual([
      'SHA256SUMS',
      'edge-cli-4.53.0-darwin-arm64.tar.gz',
      'edge-cli-4.53.0-linux-x64.tar.gz',
      'install.sh'
    ])
    // One SHA256SUMS, over both tarballs and the installer.
    const sums = github.uploads[0].body.trim().split('\n')
    expect(sums.map((line: string) => line.split('  ')[1])).toEqual([
      'edge-cli-4.53.0-darwin-arm64.tar.gz',
      'edge-cli-4.53.0-linux-x64.tar.gz',
      'install.sh'
    ])
    for (const line of sums) {
      const [digest, name] = line.split('  ')
      expect(
        createHash('sha256')
          .update(readFileSync(join(root, 'build/cli-release', name)))
          .digest('hex')
      ).toBe(digest)
    }
    expect(logged).toEqual([
      'Published https://github.com/EdgeApp/edge-react-gui/releases/tag/cli-v4.53.0'
    ])
  })

  it('releases a development version from another branch as a prerelease', async () => {
    const version = '4.53.0-dev-paul-cli'
    const { ctx } = releaseStage({ branch: 'paul/cli', version })
    ctx.log.info = () => {}
    const github = fakeGitHub([])
    const saved = globalThis.fetch
    globalThis.fetch = github.fetch as typeof fetch
    try {
      expect((await releaseCli(ctx)).published).toBe(true)
    } finally {
      globalThis.fetch = saved
    }
    const draft = JSON.parse(
      github.requests.find(r => r.method === 'POST')?.body
    )
    expect(draft.tag_name).toBe(`cli-v${version}`)
    expect(draft.prerelease).toBe(true)
    expect(github.uploads.map(upload => upload.name)).toEqual([
      'SHA256SUMS',
      `edge-cli-${version}-darwin-arm64.tar.gz`,
      `edge-cli-${version}-linux-x64.tar.gz`,
      'install.sh'
    ])
  })

  it('refuses to release platforms that built different releases', async () => {
    const versions = releaseStage({
      builds: { 'cli/linux': { version: '4.53.0', build: '26112302' } }
    })
    await expect(releaseCli(versions.ctx)).rejects.toThrow(
      'The platforms built different releases: darwin-arm64 4.53.0 (26112301), linux-x64 4.53.0 (26112302)'
    )
    const installers = releaseStage({
      installers: { 'linux-x64': '#!/bin/bash\n# another\n' }
    })
    await expect(releaseCli(installers.ctx)).rejects.toThrow(
      'The platforms built different install.sh files'
    )
  })

  it('publishes a CLI release as a draft first, and never as the latest release', async () => {
    const root = mkdtempSync(join(tmpdir(), 'masonfile-'))
    roots.push(root)
    const file = join(root, 'SHA256SUMS')
    writeFileSync(file, 'sums')
    const github = fakeGitHub([])
    const result = await publishCliRelease({
      repository: 'EdgeApp/edge-react-gui',
      token: 'the-token',
      version: '4.53.0',
      build: '26112301',
      commit: '0123456789abcdef',
      files: [file],
      fetch: github.fetch as typeof fetch
    })
    expect(result.published).toBe(true)
    expect(github.requests.map(r => `${r.method} ${r.path}`)).toEqual([
      'GET /repos/EdgeApp/edge-react-gui/releases?per_page=100',
      'POST /repos/EdgeApp/edge-react-gui/releases',
      'POST /repos/EdgeApp/edge-react-gui/releases/7/assets?name=SHA256SUMS',
      'PATCH /repos/EdgeApp/edge-react-gui/releases/7'
    ])
    for (const r of github.requests)
      expect(r.headers.Authorization).toBe('Bearer the-token')
    expect(JSON.parse(github.requests[1].body)).toEqual({
      tag_name: 'cli-v4.53.0',
      target_commitish: '0123456789abcdef',
      name: 'Edge CLI 4.53.0',
      body: cliReleaseNotes('4.53.0', '26112301', '0123456789abcdef'),
      draft: true,
      prerelease: false,
      make_latest: 'false'
    })
    expect(github.requests[2].headers['Content-Type']).toBe(
      'application/octet-stream'
    )
    expect(github.requests[2].host).toBe('uploads.github.com')
    expect(JSON.parse(github.requests[3].body)).toEqual({
      draft: false,
      make_latest: 'false'
    })
    // The release's own install.sh, checked before it runs.
    const notes = cliReleaseNotes('4.53.0', '26112301', '0123456789abcdef')
    expect(notes).toContain(
      'base=https://github.com/EdgeApp/edge-react-gui/releases/download/cli-v4.53.0'
    )
    expect(notes).toContain(
      "grep ' install.sh$' SHA256SUMS | shasum -a 256 -c - && bash install.sh --version 4.53.0"
    )
    expect(notes).not.toMatch(/\| *bash/)
  })

  it('keeps a CLI release already published, and replaces a draft left behind', async () => {
    const options = {
      repository: 'EdgeApp/edge-react-gui',
      token: 'the-token',
      version: '4.53.0',
      build: '26112301',
      commit: '0123456789abcdef',
      files: []
    }
    const published = fakeGitHub([
      { id: 3, tag_name: 'v4.53.0', draft: false },
      { id: 5, tag_name: 'cli-v4.53.0', draft: false }
    ])
    expect(
      await publishCliRelease({
        ...options,
        fetch: published.fetch as typeof fetch
      })
    ).toEqual({
      url: 'https://github.com/EdgeApp/edge-react-gui/releases/tag/cli-v4.53.0',
      published: false
    })
    expect(published.requests.map(r => r.method)).toEqual(['GET'])

    const drafted = fakeGitHub([
      { id: 5, tag_name: 'cli-v4.53.0', draft: true }
    ])
    expect(
      (
        await publishCliRelease({
          ...options,
          fetch: drafted.fetch as typeof fetch
        })
      ).published
    ).toBe(true)
    expect(drafted.requests.map(r => `${r.method} ${r.path}`)).toEqual([
      'GET /repos/EdgeApp/edge-react-gui/releases?per_page=100',
      'DELETE /repos/EdgeApp/edge-react-gui/releases/5',
      'POST /repos/EdgeApp/edge-react-gui/releases',
      'PATCH /repos/EdgeApp/edge-react-gui/releases/7'
    ])

    const refusing = fakeGitHub([], 401)
    await expect(
      publishCliRelease({ ...options, fetch: refusing.fetch as typeof fetch })
    ).rejects.toThrow(
      /GET https:\/\/api\.github\.com\/repos\/EdgeApp\/edge-react-gui\/releases\?per_page=100 with 401/
    )
  })

  it("replaces a branch's published prerelease, tag and all", async () => {
    const tag = 'cli-v4.53.0-dev-paul-cli'
    const github = fakeGitHub([{ id: 5, tag_name: tag, draft: false }])
    const result = await publishCliRelease({
      repository: 'EdgeApp/edge-react-gui',
      token: 'the-token',
      version: '4.53.0-dev-paul-cli',
      build: '26112301',
      commit: '0123456789abcdef',
      files: [],
      prerelease: true,
      fetch: github.fetch as typeof fetch
    })
    expect(result.published).toBe(true)
    expect(github.requests.map(r => `${r.method} ${r.path}`)).toEqual([
      'GET /repos/EdgeApp/edge-react-gui/releases?per_page=100',
      'DELETE /repos/EdgeApp/edge-react-gui/releases/5',
      `DELETE /repos/EdgeApp/edge-react-gui/git/refs/tags/${tag}`,
      'POST /repos/EdgeApp/edge-react-gui/releases',
      'PATCH /repos/EdgeApp/edge-react-gui/releases/7'
    ])
    expect(JSON.parse(github.requests[3].body)).toMatchObject({
      tag_name: tag,
      prerelease: true,
      make_latest: 'false'
    })
  })

  it('finds a release past the first page of the list', async () => {
    const options = {
      repository: 'EdgeApp/edge-react-gui',
      token: 'the-token',
      version: '4.53.0',
      build: '26112301',
      commit: '0123456789abcdef',
      files: []
    }
    const app = [
      { id: 1, tag_name: 'v4.55.0', draft: false },
      { id: 2, tag_name: 'v4.54.0', draft: false }
    ]
    const published = fakeGitHub(
      [...app, { id: 5, tag_name: 'cli-v4.53.0', draft: false }],
      200,
      2
    )
    expect(
      await publishCliRelease({
        ...options,
        fetch: published.fetch as typeof fetch
      })
    ).toEqual({
      url: 'https://github.com/EdgeApp/edge-react-gui/releases/tag/cli-v4.53.0',
      published: false
    })
    expect(published.requests.map(r => `${r.method} ${r.path}`)).toEqual([
      'GET /repos/EdgeApp/edge-react-gui/releases?per_page=100',
      'GET /repos/EdgeApp/edge-react-gui/releases?per_page=100&page=2'
    ])

    // A branch's prerelease on the second page is replaced, tag and all.
    const tag = 'cli-v4.53.0-dev-paul-cli'
    const replaced = fakeGitHub(
      [...app, { id: 5, tag_name: tag, draft: false }],
      200,
      2
    )
    await publishCliRelease({
      ...options,
      version: '4.53.0-dev-paul-cli',
      prerelease: true,
      fetch: replaced.fetch as typeof fetch
    })
    expect(replaced.requests.map(r => `${r.method} ${r.path}`)).toEqual([
      'GET /repos/EdgeApp/edge-react-gui/releases?per_page=100',
      'GET /repos/EdgeApp/edge-react-gui/releases?per_page=100&page=2',
      'DELETE /repos/EdgeApp/edge-react-gui/releases/5',
      `DELETE /repos/EdgeApp/edge-react-gui/git/refs/tags/${tag}`,
      'POST /repos/EdgeApp/edge-react-gui/releases',
      'PATCH /repos/EdgeApp/edge-react-gui/releases/7'
    ])
  })

  it('reads the next page from a Link header', () => {
    const api = 'https://api.github.com/repositories/1/releases'
    expect(
      nextPage(
        `<${api}?per_page=100&page=1>; rel="prev", <${api}?per_page=100&page=3>; rel="next", <${api}?per_page=100&page=9>; rel="last"`
      )
    ).toBe(`${api}?per_page=100&page=3`)
    expect(nextPage(`<${api}?page=1>; rel="first"`)).toBeUndefined()
    expect(nextPage(null)).toBeUndefined()
  })

  it('declares today’s graph with neither param, or with both false', () => {
    for (const branch of ['develop', 'master', 'testMaestro', 'feature/x']) {
      const none = recordSetup(branch)
      setup(none.m)
      const off = recordSetup(branch, { e2e: false, maestro: false })
      setup(off.m)
      expect(off.calls).toEqual(none.calls)
      expect(none.calls.map(call => call[0])).toEqual([
        'apiVersion',
        'buildNumber',
        'buildNumber',
        'workflow',
        'stage',
        'parallel',
        'parallel'
      ])
      const stages = none.calls[5][2] as any
      expect(Object.keys(stages)).toEqual(
        MAESTRO_BRANCHES.includes(branch)
          ? ['ios', 'android', 'ios-maestro', 'android-maestro']
          : ['ios', 'android']
      )
    }
  })

  it('adds the maestro chains, unchanged, on any branch with the maestro param', () => {
    // testMaestro builds them always, with the same app and configs as feature/x:
    const always = recordSetup('testMaestro')
    setup(always.m)
    const { calls, m } = recordSetup('feature/x', { maestro: true })
    setup(m)
    expect(calls.map(call => call[0])).toEqual([
      'apiVersion',
      'buildNumber',
      'buildNumber',
      'workflow',
      'stage',
      'parallel',
      'parallel'
    ])
    const stages = calls[5][2] as any
    const expected = always.calls[5][2] as any
    expect(Object.keys(stages)).toEqual([
      'ios',
      'android',
      'ios-maestro',
      'android-maestro'
    ])
    expect(stages['ios-maestro']).toEqual(expected['ios-maestro'])
    expect(stages['android-maestro']).toEqual(expected['android-maestro'])
    expect(stages['ios-maestro'].run).toBe(buildIosMaestro)
    expect(stages['android-maestro'][0].run).toBe(buildAndroidMaestro)
    expect(stages['android-maestro'][1].run).toBe(signAndroidMaestro)
  })

  it('builds the develop app on an e2e run, or production with the production param', () => {
    expect(profileOf({ branch: 'feature/x' })).toBe('feature/x')
    expect(profileOf({ branch: 'beta', params: { production: true } })).toBe(
      'beta'
    )
    for (const branch of ['master', 'beta', 'feature/x']) {
      expect(profileOf({ branch, params: { e2e: true } })).toBe('develop')
      expect(
        profileOf({ branch, params: { e2e: true, production: false } })
      ).toBe('develop')
      expect(
        profileOf({ branch, params: { e2e: true, production: true } })
      ).toBe(PRODUCTION_PROFILE)
    }
    // The production profile is no branch's: the default app and configs.
    expect(appFor(PRODUCTION_PROFILE)).toBe('co.edgesecure.app')
    expect(configsFor(PRODUCTION_PROFILE)).toEqual([])
    expect(appFor('develop')).toBe('app.edge.develop')
    expect(configsFor('develop')).toEqual(['develop'])
  })

  it('declares only the e2e chains with the e2e param', () => {
    // A store branch and coinhub refuse the variant (below); every other
    // branch builds it, a runner's build branch made from one of them (for
    // a module `--with`) among them:
    for (const branch of [
      'develop',
      'feature/x',
      'e2e-build_master_0e5ac28a_Zz9a'
    ]) {
      for (const params of [
        { e2e: true },
        { e2e: true, maestro: true },
        { e2e: true, maestro: false },
        { e2e: true, production: false },
        { e2e: true, production: true },
        { e2e: true, maestro: true, production: true }
      ]) {
        const production = params.production === true
        // The stages the e2e chains copy: those of a branch run of the
        // profile the e2e run builds (develop's, or a plain branch's):
        const base = recordSetup(production ? 'feature/y' : 'develop', {
          maestro: true
        })
        setup(base.m)
        const baseStages = base.calls[5][2] as any
        const [iosBuild, iosSign] = baseStages.ios
        const [maestroBuild, maestroSign] = baseStages['android-maestro']
        const withoutKey = (secrets: string[]): string[] =>
          secrets.filter(name => name !== 'edgeKey.json')

        const { calls, m } = recordSetup(branch, params)
        setup(m)
        // No test stage: the branch's ordinary runs test it.
        expect(calls.map(call => call[0])).toEqual([
          'apiVersion',
          'buildNumber',
          'buildNumber',
          'workflow',
          'parallel'
        ])
        const [, group, stages, options] = calls[4] as [
          string,
          string,
          any,
          any
        ]
        expect(group).toBe('build')
        expect(options).toEqual({ failFast: false })
        expect(Object.keys(stages)).toEqual(['ios-e2e', 'android-e2e'])
        expect(stages['ios-e2e']).toEqual([
          {
            ...iosBuild,
            secrets: withoutKey(iosBuild.secrets),
            run: buildIosE2e
          },
          { ...iosSign, run: signIosE2e }
        ])
        expect(stages['android-e2e']).toEqual([
          {
            ...maestroBuild,
            secrets: withoutKey(maestroBuild.secrets),
            run: buildAndroidE2e
          },
          { ...maestroSign, configs: ['develop'], run: signAndroidE2e }
        ])

        // The fields they carry over, spelled out:
        const app = production ? 'co.edgesecure.app' : 'app.edge.develop'
        const configs = production ? [] : ['develop']
        // The run's build number is its app's, whatever the branch:
        expect(calls[1][1]).toBe(app)
        expect(calls[1][2]).toMatchObject({ block: 1 })
        const [build, sign] = stages['ios-e2e']
        const [apkBuild, apkSign] = stages['android-e2e']
        for (const stage of [build, apkBuild]) {
          expect(stage.secrets).not.toContain('edgeKey.json')
          expect(stage.configs).toEqual(configs)
          expect(stage.env).toEqual({ SENTRY_DISABLE_AUTO_UPLOAD: 'true' })
          expect([stage.timeout, stage.activityTimeout]).toEqual(['3h', '30m'])
          expect(stage.buildNumbers).toEqual([app])
          expect(stage.publishes).toBeUndefined()
        }
        expect(build.secrets).toContain('GoogleService-Info.plist')
        expect(apkBuild.secrets).toContain('google-services.json')
        // The ad hoc signing signs the app the run builds:
        expect(sign).toMatchObject({
          checkout: false,
          apple: { distribution: 'adHoc', app },
          publishes: [app]
        })
        // Signed from the develop configs' deploy-config.json and keystores
        // whatever the app, as a develop build is:
        expect(apkSign).toMatchObject({
          on: { labels: ['android-signing'] },
          checkout: false,
          configs: ['develop'],
          publishes: [app]
        })
        expect(apkSign.secrets).toContain('deploy-config.json')
        expect(apkSign.secrets).toContain('edge-release-keystore.jks')
        expect(apkSign.secrets).toContain('edge-develop-keystore.jks')
      }
    }
  })

  it('refuses the e2e variant on a store branch and coinhub, before declaring anything', () => {
    expect(STORE_BRANCHES).toEqual(['master', 'beta', 'staging'])
    expect(VARIANT_REFUSED_BRANCHES).toEqual([
      'master',
      'beta',
      'staging',
      'coinhub'
    ])
    for (const branch of VARIANT_REFUSED_BRANCHES) {
      for (const params of [
        { e2e: true },
        { e2e: true, production: true },
        { e2e: true, production: false }
      ]) {
        const { calls, m } = recordSetup(branch, params)
        expect(() => setup(m)).toThrow(
          `The e2e variant is refused on ${branch}`
        )
        expect(calls.map(call => call[0])).toEqual(['apiVersion'])
      }
      // Its ordinary runs, the production param or not, are unchanged:
      const { calls, m } = recordSetup(branch, { production: true })
      setup(m)
      expect(calls[1][1]).toBe(appFor(branch))
    }
  })

  it('refuses an e2e stage on a store branch or coinhub before it writes a file', async () => {
    for (const [branch, why] of [
      ['master', 'would stamp its store version on one'],
      ['coinhub', 'its project builds another app than Edge']
    ]) {
      for (const stage of [buildIosE2e, buildAndroidE2e]) {
        const { calls, ctx, root } = recordStage(branch, {
          e2e: true,
          production: true
        })
        withE2eCheckout(root)
        await expect(stage(ctx)).rejects.toThrow(
          `The e2e variant is refused on ${branch}: `
        )
        await expect(stage(ctx)).rejects.toThrow(why)
        expect(calls).toEqual([])
        expect(existsSync(join(root, 'edgeKey.json'))).toBe(false)
      }
    }
  })

  it('keeps every other run on its branch’s app, the production param or not', () => {
    for (const branch of ['master', 'develop', 'beta', 'feature/x']) {
      for (const params of [
        {},
        { production: true },
        { maestro: true, production: true }
      ]) {
        const { calls, m } = recordSetup(branch, params)
        setup(m)
        expect(calls[1][1]).toBe(appFor(branch))
        const stages = calls[5][2] as any
        expect(stages.ios[0].configs).toEqual(configsFor(branch))
        expect(stages.ios[1].apple.app).toBe(appFor(branch))
      }
    }
  })

  it('sets ENABLE_E2E_STACKS in config.json and keeps the rest', async () => {
    const { root } = recordStage('develop')
    writeFileSync(
      join(root, 'config.json'),
      '{"A":1,"ENABLE_MAESTRO_BUILD":false}'
    )
    await setConfigFlags(root, { ENABLE_E2E_STACKS: true })
    expect(JSON.parse(readFileSync(join(root, 'config.json'), 'utf8'))).toEqual(
      { A: 1, ENABLE_MAESTRO_BUILD: false, ENABLE_E2E_STACKS: true }
    )
  })

  it('builds the iOS e2e variant as a device archive with the flags and the fixture’s app key', async () => {
    const { calls, ctx, root } = recordStage('develop', { e2e: true })
    withE2eCheckout(root)
    expect(await buildIosE2e(ctx)).toEqual({ version: '4.53.0-d' })
    expect(calls.filter(([kind]) => kind === 'getBuildNumber')).toEqual([
      ['getBuildNumber', 'app.edge.develop']
    ])
    expect(JSON.parse(readFileSync(join(root, 'config.json'), 'utf8'))).toEqual(
      { A: 1, ENABLE_MAESTRO_BUILD: true, ENABLE_E2E_STACKS: true }
    )
    expectFixtureKey(root)
    // The project's key is never written: the stage does not declare it.
    expect(
      calls.filter(([kind]) => kind === 'writeSecretFile').map(call => call[1])
    ).toEqual(['config.json', 'keys.json', 'GoogleService-Info.plist'])
    const sh = commands(calls).map(String)
    expect(sh.some(line => line.includes('iphonesimulator'))).toBe(false)
    expect(sh.at(-1)).toBe(
      "xcodebuild archive -workspace ios/edge.xcworkspace -scheme edge -configuration Release -destination 'generic/platform=iOS' -archivePath build/edge.xcarchive CODE_SIGNING_ALLOWED=NO"
    )
    expect(calls.filter(([kind]) => kind === 'stash')).toEqual([
      [
        'stash',
        'ios-e2e-build',
        ['build/edge.xcarchive/**', 'ios/edge/edge.entitlements']
      ]
    ])
    expect(calls.filter(([kind]) => kind === 'publish')).toEqual([])
    expect(
      calls.filter(([kind]) => kind === 'section').map(call => call[1])
    ).toEqual([
      'Secret files',
      'Maestro',
      'E2E flags',
      'E2E fixture',
      `E2E key ${fixtureDigest()} (the fixture's app entry)`,
      'Install packages',
      'Prepare',
      'Version 4.53.0-d (26103001)',
      'CocoaPods',
      'Archive',
      'Save the archive',
      'Stash the archive for signing'
    ])
  })

  it('signs the iOS e2e archive ad hoc under the run’s app and publishes it as the e2e variant', async () => {
    for (const [params, app] of [
      [{ e2e: true }, 'app.edge.develop'],
      [{ e2e: true, production: true }, 'co.edgesecure.app']
    ] as const) {
      const { calls, ctx } = recordStage('feature/x', params)
      ctx.getBuildNumber = (key: string) => {
        throw new Error(
          `Stage build/ios-e2e/sign has no build number for ${key}`
        )
      }
      ctx.apple = {
        resign: async (...args: unknown[]) => {
          calls.push(['resign', ...args])
          return { ipa: 'build/edge-adhoc.ipa', bundles: [] }
        }
      }
      expect(await signIosE2e(ctx)).toEqual({ version: '4.53.0-d' })
      expect(calls.filter(([kind]) => kind !== 'section')).toEqual([
        ['unstash', 'ios-e2e-build'],
        ['output', 'build/ios-e2e/build'],
        [
          'resign',
          {
            path: 'build/edge.xcarchive',
            output: 'build/edge-adhoc.ipa',
            entitlements: { [app]: 'ios/edge/edge.entitlements' }
          }
        ],
        [
          'publish',
          {
            app,
            platform: 'ios',
            variant: 'e2e',
            path: 'build/edge-adhoc.ipa',
            changelog: 'feature/x 4.53.0-d'
          }
        ]
      ])
    }
  })

  it('builds the Android e2e APK with the flags, the fixture’s app key and the run’s number', async () => {
    for (const [params, profile, app] of [
      [{ e2e: true }, 'develop', 'app.edge.develop'],
      [{ e2e: true, production: true }, PRODUCTION_PROFILE, 'co.edgesecure.app']
    ] as const) {
      const { calls, ctx, root } = recordStage('feature/x', params)
      withE2eCheckout(root)
      expect(await buildAndroidE2e(ctx)).toEqual({
        version: '4.53.0-feature-x'
      })
      expect(
        JSON.parse(readFileSync(join(root, 'config.json'), 'utf8'))
      ).toEqual({ A: 1, ENABLE_MAESTRO_BUILD: true, ENABLE_E2E_STACKS: true })
      expectFixtureKey(root)
      expect(
        calls
          .filter(([kind]) => kind === 'writeSecretFile')
          .map(call => call[1])
      ).toEqual(['config.json', 'keys.json', 'google-services.json'])
      const gradle = readFileSync(
        join(root, 'android/app/build.gradle'),
        'utf8'
      )
      expect(gradle).toContain('versionCode 26103001')
      expect(gradle).toContain('versionName "4.53.0-feature-x"')
      expect(commands(calls).at(-1)).toBe('./gradlew assembleRelease')
      expect(calls.filter(([kind]) => kind === 'stash')).toEqual([
        [
          'stash',
          'android-e2e-apk',
          ['android/app/build/outputs/apk/release/app-release.apk']
        ]
      ])
      expect(calls.filter(([kind]) => kind === 'publish')).toEqual([])
      // The run's app's number, and its profile's deploy patches:
      expect(calls.filter(([kind]) => kind === 'getBuildNumber')).toEqual([
        ['getBuildNumber', app]
      ])
      expect(calls.filter(([kind]) => kind === 'exec')[0]).toEqual([
        'exec',
        'node',
        ['-r', 'sucrase/register', './scripts/patchFiles.ts', 'edge', profile]
      ])
    }
  })

  it('signs every e2e build, develop or production, with the develop keystore, never the release one', () => {
    const config = {
      edge: {
        androidKeyStore: RELEASE_KEYSTORE,
        androidKeyStoreAlias: 'edge',
        androidKeyStorePassword: 'release-pass',
        android: { develop: { androidKeyStore: 'edge-develop-keystore.jks' } }
      }
    }
    for (const branch of ['develop', 'feature/x']) {
      for (const params of [
        { e2e: true },
        { e2e: true, production: false },
        { e2e: true, production: true }
      ]) {
        const run = { branch, params }
        expect(keystoreProfileOf(run)).toBe('develop')
        expect(androidSigning(config, keystoreProfileOf(run)).keystore).toBe(
          'edge-develop-keystore.jks'
        )
      }
      // Every other run keeps its own profile's keystore:
      expect(keystoreProfileOf({ branch, params: { production: true } })).toBe(
        branch
      )
    }
  })

  it('refuses to sign an e2e APK that deploy-config.json would give the release keystore', async () => {
    const { calls, ctx, root } = recordStage('feature/x', {
      e2e: true,
      production: true
    })
    mkdirSync(join(root, 'secrets'))
    writeFileSync(
      join(root, 'secrets', 'deploy-config.json'),
      JSON.stringify({
        edge: {
          androidKeyStore: RELEASE_KEYSTORE,
          androidKeyStoreAlias: 'edge',
          androidKeyStorePassword: 'release-pass'
        }
      })
    )
    await expect(signAndroidE2e(ctx)).rejects.toThrow(
      'an e2e APK is never signed with the release keystore'
    )
    expect(calls.filter(([kind]) => kind === 'publish')).toEqual([])
    expect(calls.filter(([kind]) => kind === 'sh' || kind === 'exec')).toEqual(
      []
    )
  })

  it('signs the Android e2e APK with the develop keystore and publishes it under the run’s app as the e2e variant', async () => {
    for (const [params, keystore, app] of [
      [{ e2e: true }, 'edge-develop-keystore.jks', 'app.edge.develop'],
      [
        { e2e: true, production: true },
        'edge-develop-keystore.jks',
        'co.edgesecure.app'
      ]
    ] as const) {
      const { calls, ctx, root } = recordStage('feature/x', params)
      mkdirSync(join(root, 'secrets'))
      writeFileSync(
        join(root, 'secrets', 'deploy-config.json'),
        JSON.stringify({
          edge: {
            androidKeyStore: 'edge-release-keystore.jks',
            androidKeyStoreAlias: 'edge',
            androidKeyStorePassword: 'release-pass',
            android: {
              develop: { androidKeyStore: 'edge-develop-keystore.jks' }
            }
          }
        })
      )
      await signAndroidE2e(ctx)
      expect(calls[1]).toEqual(['unstash', 'android-e2e-apk'])
      expect(calls.filter(([kind]) => kind === 'output')).toEqual([
        ['output', 'build/android-e2e/build']
      ])
      expect(calls.filter(([kind]) => kind === 'secretFile')).toContainEqual([
        'secretFile',
        keystore
      ])
      expect(calls.filter(([kind]) => kind === 'publish')).toEqual([
        [
          'publish',
          {
            app,
            platform: 'android',
            variant: 'e2e',
            path: 'signed/app-release.apk',
            changelog: 'feature/x 4.53.0-d'
          }
        ]
      ])
    }
  })

  it('publishes the e2e variant from no other stage', async () => {
    const published: unknown[] = []
    const deployConfig = JSON.stringify({
      edge: {
        androidKeyStore: 'edge-release-keystore.jks',
        androidKeyStoreAlias: 'edge',
        androidKeyStorePassword: 'release-pass'
      }
    })
    for (const stage of [
      signIos,
      signAndroid,
      signAndroidMaestro,
      buildIosMaestro
    ]) {
      const { calls, ctx, root } = recordStage('develop')
      mkdirSync(join(root, 'secrets'))
      writeFileSync(join(root, 'secrets', 'deploy-config.json'), deployConfig)
      writeFileSync(join(root, 'config.json'), '{}')
      mkdirSync(join(root, SIMULATOR_PRODUCTS, 'Edge Develop.app'), {
        recursive: true
      })
      ctx.apple = {
        resign: async () => ({ ipa: 'build/edge-adhoc.ipa', bundles: [] })
      }
      await stage(ctx)
      for (const call of calls)
        if (call[0] === 'publish') published.push(call[1])
    }
    expect(published.length).toBe(4)
    for (const publish of published)
      expect((publish as { variant?: string }).variant).not.toBe('e2e')
  })

  it('refuses a fixture app key of the wrong shape, naming only the field', async () => {
    const { root } = recordStage('develop')
    mkdirSync(join(root, 'e2e/fixtures/stack'), { recursive: true })
    const fixture = join(root, 'e2e/fixtures/stack/apiKeys.json')
    // The Masonfile keeps its own copy of the embedder's limit, since its
    // signing stages load it with no checkout; both ends of it are pinned to
    // the embedder's MAX_SECRET_LEN here:
    const secret = 'ab'.repeat(MAX_SECRET_LEN)
    const key = 'fixture-app-key'
    const cases: Array<[unknown, string]> = [
      [{}, 'e2e/fixtures/stack/apiKeys.json has no app entry'],
      [{ app: 'text' }, 'e2e/fixtures/stack/apiKeys.json has no app entry'],
      [{ app: { apiSecret: secret } }, 'app.apiKey'],
      [{ app: { apiKey: '', apiSecret: secret } }, 'app.apiKey'],
      [{ app: { apiKey: 'a fixture key', apiSecret: secret } }, 'app.apiKey'],
      [
        { app: { apiKey: 'fixture-k\u00e9y', apiSecret: secret } },
        'app.apiKey must be printable ASCII'
      ],
      [
        { app: { apiKey: 'fixture-\u0007key', apiSecret: secret } },
        'app.apiKey must be printable ASCII'
      ],
      [{ app: { apiKey: key } }, 'app.apiSecret'],
      [{ app: { apiKey: key, apiSecret: 'abc' } }, 'app.apiSecret'],
      [{ app: { apiKey: key, apiSecret: 'zz' } }, 'app.apiSecret'],
      [{ app: { apiKey: key, apiSecret: '' } }, 'app.apiSecret'],
      [
        { app: { apiKey: key, apiSecret: 'AB'.repeat(MAX_SECRET_LEN) } },
        'app.apiSecret'
      ],
      [
        { app: { apiKey: key, apiSecret: 'ab'.repeat(MAX_SECRET_LEN + 1) } },
        'app.apiSecret'
      ]
    ]
    for (const [content, field] of cases) {
      writeFileSync(fixture, JSON.stringify(content))
      const message = await readE2eKey(root).then(
        () => 'no error',
        (error: unknown) => String(error)
      )
      expect(message).toContain(field)
      // The message never quotes a value it refused:
      const { app } = content as { app?: Record<string, unknown> }
      for (const value of Object.values(typeof app === 'object' ? app : {}))
        if (typeof value === 'string' && value !== '')
          expect(message.includes(value)).toBe(false)
    }
    // At the limit it is written:
    writeFileSync(
      fixture,
      JSON.stringify({ app: { apiKey: 'key', apiSecret: secret } })
    )
    await writeE2eKey(root, await readE2eKey(root))
    expect(existsSync(join(root, 'edgeKey.json'))).toBe(true)
  })

  it('refuses a malformed fixture without quoting it', async () => {
    const { calls, ctx, root } = recordStage('develop')
    withE2eCheckout(root)
    writeFileSync(
      join(root, 'e2e/fixtures/stack/apiKeys.json'),
      '{"app":{"apiKey":"key","apiSecret":abcd}}'
    )
    // The whole message, so none of the fixture's text is in it:
    await expect(readE2eKey(root)).rejects.toThrow(
      /^e2e\/fixtures\/stack\/apiKeys\.json is not valid JSON$/
    )
    // The build stops in the fixture's own section, before writing a key:
    await expect(buildIosE2e(ctx)).rejects.toThrow('is not valid JSON')
    expect(calls.filter(([kind]) => kind === 'section').at(-1)).toEqual([
      'section',
      'E2E fixture'
    ])
    expect(existsSync(join(root, 'edgeKey.json'))).toBe(false)
  })

  it('never sets ENABLE_E2E_STACKS or the fixture key in any other build', async () => {
    for (const stage of [
      buildIos,
      buildIosMaestro,
      buildAndroid,
      buildAndroidMaestro
    ]) {
      const { ctx, root } = recordStage('develop')
      withE2eCheckout(root)
      mkdirSync(join(root, SIMULATOR_PRODUCTS, 'Edge Develop.app'), {
        recursive: true
      })
      await stage(ctx)
      const config = JSON.parse(readFileSync(join(root, 'config.json'), 'utf8'))
      expect(config.ENABLE_E2E_STACKS).toBeUndefined()
      const edgeKey = join(root, 'edgeKey.json')
      expect(
        existsSync(edgeKey) &&
          sha256(JSON.stringify(JSON.parse(readFileSync(edgeKey, 'utf8')))) ===
            sha256(JSON.stringify(fixtureApp()))
      ).toBe(false)
    }
  })
})

const FINGERPRINT = '0123456789abcdef0123456789abcdef01234567'
const DEBUG_VARIANT = 'debug-0123456789abcdef01234567'
const FINGERPRINT_SCRIPT = [
  '-r',
  'sucrase/register',
  './scripts/nativeFingerprint.ts'
]

/** A recording `Stage` whose checkout prints FINGERPRINT as its fingerprint. */
function recordDebugStage(
  branch: string,
  params: Record<string, unknown> = { debug: true },
  stdout = `{"hash":"${FINGERPRINT}","variant":"${DEBUG_VARIANT}"}\n`
): ReturnType<typeof recordStage> {
  const stage = recordStage(branch, params)
  const { calls, ctx, root } = stage
  writeFileSync(join(root, 'config.json'), '{"A":1}')
  ctx.exec = async (...args: unknown[]) => {
    calls.push(['exec', ...args])
    return { code: 0, stdout, stderr: '' }
  }
  ctx.log.info = (message: string) => calls.push(['info', message])
  return stage
}

/** The debug build stages' output, as the sign stages read it. */
const DEBUG_OUTPUT = {
  version: '4.53.0-feature-x',
  variant: DEBUG_VARIANT,
  nativeFingerprint: FINGERPRINT
}

describe('Masonfile debug variant', () => {
  it('declares debug as an optional boolean, off by default', () => {
    const { calls, m } = recordSetup('feature/x')
    setup(m)
    expect((calls[3][2] as any).params.debug).toEqual({
      type: 'boolean',
      default: false
    })
  })

  it('declares only the debug chains with the debug param, build then sign', () => {
    for (const branch of ['develop', 'feature/x', 'testMaestro']) {
      const { calls, m } = recordSetup(branch, {
        debug: true,
        maestro: true,
        publishCli: true
      })
      setup(m)
      // No test stage, no CLI group, no default, Maestro or TestFlight build:
      expect(calls.map(call => call[0])).toEqual([
        'apiVersion',
        'buildNumber',
        'buildNumber',
        'workflow',
        'parallel'
      ])
      expect(calls[4][1]).toBe('build')
      expect(calls[4][3]).toEqual({ failFast: false })
      const stages = calls[4][2] as any
      expect(Object.keys(stages)).toEqual(['ios-debug', 'android-debug'])
      const [iosBuild, iosSign] = stages['ios-debug']
      const [apkBuild, apkSign] = stages['android-debug']
      expect(stages['ios-debug'].map((stage: any) => stage.name)).toEqual([
        'build',
        'sign'
      ])
      expect(stages['android-debug'].map((stage: any) => stage.name)).toEqual([
        'build',
        'sign'
      ])
      expect(iosBuild.run).toBe(buildIosDebug)
      expect(iosSign.run).toBe(signIosDebug)
      expect(apkBuild.run).toBe(buildAndroidDebug)
      expect(apkSign.run).toBe(signAndroidDebug)
      expect(iosBuild.on).toEqual(APPLE)
      expect(apkBuild.on).toEqual(ANDROID)
      expect(apkSign.on).toEqual(SIGN)
      // Debug builds carry the project's own secrets, as a develop build does:
      expect(iosBuild.secrets).toContain('edgeKey.json')
      expect(apkBuild.secrets).toContain('edgeKey.json')
    }
  })

  it('builds and signs app.edge.develop with the develop profile and keystore', () => {
    for (const branch of ['develop', 'feature/x']) {
      const params = { debug: true }
      expect(profileOf({ branch, params })).toBe('develop')
      expect(keystoreProfileOf({ branch, params })).toBe('develop')
      // The production param is the e2e variant's only:
      expect(
        profileOf({ branch, params: { debug: true, production: true } })
      ).toBe('develop')
      const { calls, m } = recordSetup(branch, params)
      setup(m)
      expect(calls[1][1]).toBe('app.edge.develop')
      expect(calls[1][2]).toEqual({
        format: 'YYMMDDCC',
        timeZone: 'America/Los_Angeles',
        block: 1
      })
      const stages = calls[4][2] as any
      const [iosBuild, iosSign] = stages['ios-debug']
      const [apkBuild, apkSign] = stages['android-debug']
      expect(iosBuild.configs).toEqual(['develop'])
      expect(iosBuild.buildNumbers).toEqual(['app.edge.develop'])
      expect(iosSign.apple).toEqual({
        distribution: 'adHoc',
        app: 'app.edge.develop'
      })
      expect(iosSign.publishes).toEqual(['app.edge.develop'])
      expect(apkBuild.configs).toEqual(['develop'])
      expect(apkBuild.buildNumbers).toEqual(['app.edge.develop'])
      expect(apkSign.configs).toEqual(['develop'])
      expect(apkSign.publishes).toEqual(['app.edge.develop'])
      expect(apkSign.secrets).toContain('edge-develop-keystore.jks')
    }
    const config = {
      edge: {
        androidKeyStore: RELEASE_KEYSTORE,
        androidKeyStoreAlias: 'edge',
        androidKeyStorePassword: 'release-pass',
        android: { develop: { androidKeyStore: 'edge-develop-keystore.jks' } }
      }
    }
    expect(
      androidSigning(
        config,
        keystoreProfileOf({ branch: 'feature/x', params: { debug: true } })
      ).keystore
    ).toBe('edge-develop-keystore.jks')
  })

  it('refuses debug on a store branch and coinhub, and with e2e or testServers, before declaring anything', () => {
    for (const branch of VARIANT_REFUSED_BRANCHES) {
      const { calls, m } = recordSetup(branch, { debug: true })
      expect(() => setup(m)).toThrow(
        `The debug variant is refused on ${branch}`
      )
      expect(calls.map(call => call[0])).toEqual(['apiVersion'])
    }
    expect(() => refuseDebugOn('master')).toThrow(
      'would stamp its store version on one'
    )
    expect(() => refuseDebugOn('coinhub')).toThrow(
      'its project builds another app than Edge'
    )
    expect(() => refuseDebugOn('feature/x')).not.toThrow()
    for (const branch of ['develop', 'feature/x']) {
      const { calls, m } = recordSetup(branch, { debug: true, e2e: true })
      expect(() => setup(m)).toThrow(
        'The debug variant is refused with e2e: a run builds one of them alone'
      )
      expect(calls.map(call => call[0])).toEqual(['apiVersion'])
      // Nor with testServers, which a build without a bundle cannot follow:
      const tester = recordSetup(branch, { debug: true, testServers: true })
      expect(() => setup(tester.m)).toThrow(
        'The debug variant is refused with testServers: a debug build has no JS bundle'
      )
      expect(tester.calls.map(call => call[0])).toEqual(['apiVersion'])
    }
  })

  it('refuses a debug stage on a store branch or coinhub, or with e2e or testServers, before it writes a file', async () => {
    for (const [branch, params, why] of [
      ['master', { debug: true }, 'The debug variant is refused on master'],
      ['beta', { debug: true }, 'The debug variant is refused on beta'],
      ['staging', { debug: true }, 'The debug variant is refused on staging'],
      ['coinhub', { debug: true }, 'The debug variant is refused on coinhub'],
      [
        'feature/x',
        { debug: true, e2e: true },
        'The debug variant is refused with e2e'
      ],
      [
        'feature/x',
        { debug: true, testServers: true },
        'The debug variant is refused with testServers'
      ]
    ] as const) {
      for (const stage of [buildIosDebug, buildAndroidDebug]) {
        const { calls, ctx, root } = recordDebugStage(branch, params)
        await expect(stage(ctx)).rejects.toThrow(why)
        expect(calls).toEqual([])
        expect(existsSync(join(root, 'edgeKey.json'))).toBe(false)
      }
    }
  })

  it('archives the iOS debug build in Debug without a bundle, fingerprinted before the deploy patches', async () => {
    const { calls, ctx } = recordDebugStage('feature/x')
    expect(await buildIosDebug(ctx)).toEqual(DEBUG_OUTPUT)
    expect(calls.filter(([kind]) => kind === 'getBuildNumber')).toEqual([
      ['getBuildNumber', 'app.edge.develop']
    ])
    expect(
      calls.filter(([kind]) => kind === 'writeSecretFile').map(call => call[1])
    ).toEqual([
      'config.json',
      'edgeKey.json',
      'keys.json',
      'GoogleService-Info.plist'
    ])
    // The fingerprint first, then the develop profile's deploy patches:
    expect(calls.filter(([kind]) => kind === 'exec').slice(0, 2)).toEqual([
      ['exec', 'node', FINGERPRINT_SCRIPT],
      [
        'exec',
        'node',
        ['-r', 'sucrase/register', './scripts/patchFiles.ts', 'edge', 'develop']
      ]
    ])
    expect(calls).toContainEqual([
      'info',
      `Native fingerprint ${FINGERPRINT} (variant ${DEBUG_VARIANT})`
    ])
    expect(commands(calls).map(String).at(-1)).toBe(
      "xcodebuild archive -workspace ios/edge.xcworkspace -scheme edge -configuration Debug -destination 'generic/platform=iOS' -archivePath build/edge.xcarchive CODE_SIGNING_ALLOWED=NO SKIP_BUNDLING=1 SKIP_BUNDLING_METRO_IP=1"
    )
    expect(calls.filter(([kind]) => kind === 'stash')).toEqual([
      [
        'stash',
        'ios-debug-build',
        ['build/edge.xcarchive/**', 'ios/edge/edge.entitlements']
      ]
    ])
    expect(calls.filter(([kind]) => kind === 'publish')).toEqual([])
    expect(
      calls.filter(([kind]) => kind === 'section').map(call => call[1])
    ).toEqual([
      'Secret files',
      'Install packages',
      'Native fingerprint',
      'Prepare',
      'Version 4.53.0-feature-x (26103001)',
      'CocoaPods',
      'Archive',
      'Save the archive',
      'Stash the archive for signing'
    ])
    // No Maestro or e2e flag:
    expect(
      JSON.parse(
        readFileSync(join(ctx.workspace as string, 'config.json'), 'utf8')
      )
    ).toEqual({ A: 1 })
  })

  it('signs the iOS debug archive ad hoc and publishes it as debug-<fp> with the fingerprint', async () => {
    const { calls, ctx } = recordDebugStage('feature/x')
    ctx.output = async (stage: string) => {
      calls.push(['output', stage])
      return DEBUG_OUTPUT
    }
    ctx.apple = {
      resign: async (...args: unknown[]) => {
        calls.push(['resign', ...args])
        return { ipa: 'build/edge-adhoc.ipa', bundles: [] }
      }
    }
    expect(await signIosDebug(ctx)).toEqual({ version: '4.53.0-feature-x' })
    expect(calls.filter(([kind]) => kind !== 'section')).toEqual([
      ['unstash', 'ios-debug-build'],
      ['output', 'build/ios-debug/build'],
      [
        'resign',
        {
          path: 'build/edge.xcarchive',
          output: 'build/edge-adhoc.ipa',
          entitlements: { 'app.edge.develop': 'ios/edge/edge.entitlements' }
        }
      ],
      [
        'publish',
        {
          app: 'app.edge.develop',
          platform: 'ios',
          variant: DEBUG_VARIANT,
          metadata: { nativeFingerprint: FINGERPRINT },
          path: 'build/edge-adhoc.ipa',
          changelog: 'feature/x 4.53.0-feature-x'
        }
      ]
    ])
  })

  it('refuses to publish a debug build whose build stage returned no fingerprint', async () => {
    const { calls, ctx } = recordDebugStage('feature/x')
    ctx.apple = {
      resign: async () => ({ ipa: 'build/edge-adhoc.ipa', bundles: [] })
    }
    // recordStage's output has a version only:
    await expect(signIosDebug(ctx)).rejects.toThrow(
      'The debug build stage returned no native fingerprint'
    )
    expect(calls.filter(([kind]) => kind === 'publish')).toEqual([])
  })

  it('stamps the version and builds the debug APK, fingerprinted before the deploy patches', async () => {
    const { calls, ctx, root } = recordDebugStage('feature/x')
    expect(await buildAndroidDebug(ctx)).toEqual(DEBUG_OUTPUT)
    const gradle = readFileSync(join(root, 'android/app/build.gradle'), 'utf8')
    expect(gradle).toContain('versionCode 26103001')
    expect(gradle).toContain('versionName "4.53.0-feature-x"')
    expect(
      calls.filter(([kind]) => kind === 'writeSecretFile').map(call => call[1])
    ).toEqual([
      'config.json',
      'edgeKey.json',
      'keys.json',
      'google-services.json'
    ])
    expect(calls.filter(([kind]) => kind === 'exec').slice(0, 2)).toEqual([
      ['exec', 'node', FINGERPRINT_SCRIPT],
      [
        'exec',
        'node',
        ['-r', 'sucrase/register', './scripts/patchFiles.ts', 'edge', 'develop']
      ]
    ])
    expect(calls.filter(([kind]) => kind === 'sh')).toEqual([
      ['sh', 'npm ci'],
      ['sh', 'npm run prepare'],
      ['sh', './gradlew assembleDebug', { cwd: 'android' }]
    ])
    expect(calls.filter(([kind]) => kind === 'stash')).toEqual([
      [
        'stash',
        'android-debug-apk',
        ['android/app/build/outputs/apk/debug/app-debug.apk']
      ]
    ])
    expect(calls.filter(([kind]) => kind === 'getBuildNumber')).toEqual([
      ['getBuildNumber', 'app.edge.develop']
    ])
    expect(calls.filter(([kind]) => kind === 'publish')).toEqual([])
  })

  it('signs the debug APK from the debug folder with the develop keystore and publishes it as debug-<fp>', async () => {
    const { calls, ctx, root } = recordDebugStage('feature/x')
    ctx.output = async (stage: string) => {
      calls.push(['output', stage])
      return DEBUG_OUTPUT
    }
    mkdirSync(join(root, 'secrets'))
    writeFileSync(
      join(root, 'secrets', 'deploy-config.json'),
      JSON.stringify({
        edge: {
          androidKeyStore: RELEASE_KEYSTORE,
          androidKeyStoreAlias: 'edge',
          androidKeyStorePassword: 'release-pass',
          android: { develop: { androidKeyStore: 'edge-develop-keystore.jks' } }
        }
      })
    )
    await signAndroidDebug(ctx)
    expect(calls[1]).toEqual(['unstash', 'android-debug-apk'])
    expect(calls.filter(([kind]) => kind === 'output')).toEqual([
      ['output', 'build/android-debug/build']
    ])
    expect(calls.filter(([kind]) => kind === 'secretFile')).toContainEqual([
      'secretFile',
      'edge-develop-keystore.jks'
    ])
    const sign = commands(calls).map(String)
    expect(sign[1]).toContain(
      '--out signed/app-debug.apk android/app/build/outputs/apk/debug/app-debug.apk'
    )
    expect(sign[2]).toContain('verify signed/app-debug.apk')
    expect(calls.filter(([kind]) => kind === 'publish')).toEqual([
      [
        'publish',
        {
          app: 'app.edge.develop',
          platform: 'android',
          variant: DEBUG_VARIANT,
          metadata: { nativeFingerprint: FINGERPRINT },
          path: 'signed/app-debug.apk',
          changelog: 'feature/x 4.53.0-feature-x'
        }
      ]
    ])
  })

  it('refuses to sign a debug APK that deploy-config.json would give the release keystore', async () => {
    const { calls, ctx, root } = recordDebugStage('feature/x')
    mkdirSync(join(root, 'secrets'))
    writeFileSync(
      join(root, 'secrets', 'deploy-config.json'),
      JSON.stringify({
        edge: {
          androidKeyStore: RELEASE_KEYSTORE,
          androidKeyStoreAlias: 'edge',
          androidKeyStorePassword: 'release-pass'
        }
      })
    )
    await expect(signAndroidDebug(ctx)).rejects.toThrow(
      `deploy-config.json gives the debug build ${RELEASE_KEYSTORE}; a debug APK is never signed with the release keystore`
    )
    expect(calls.filter(([kind]) => kind === 'publish')).toEqual([])
    expect(calls.filter(([kind]) => kind === 'sh')).toEqual([])
  })

  it('refuses a fingerprint script that printed no fingerprint', async () => {
    for (const stdout of [
      '',
      'not json\n',
      '{"hash":"abc","variant":"debug-abc"}\n',
      `{"hash":"${FINGERPRINT}","variant":"debug-0123"}\n`
    ]) {
      const { ctx } = recordDebugStage('feature/x', { debug: true }, stdout)
      await expect(nativeFingerprintOf(ctx)).rejects.toThrow(
        'scripts/nativeFingerprint.ts printed no { hash, variant } line'
      )
    }
    // npm's or a warning's lines before the answer are skipped:
    const { ctx } = recordDebugStage(
      'feature/x',
      { debug: true },
      `warning\n{"hash":"${FINGERPRINT}","variant":"${DEBUG_VARIANT}"}\n`
    )
    expect(await nativeFingerprintOf(ctx)).toEqual({
      hash: FINGERPRINT,
      variant: DEBUG_VARIANT
    })
  })

  it('builds exactly today’s graphs when debug is off', () => {
    for (const branch of ['develop', 'master', 'testMaestro', 'feature/x']) {
      for (const params of [
        {},
        { maestro: true },
        { publishCli: true },
        { e2e: true },
        { e2e: true, production: true }
      ]) {
        if (params.e2e === true && STORE_BRANCHES.includes(branch)) continue
        const without = recordSetup(branch, params)
        setup(without.m)
        const off = recordSetup(branch, { ...params, debug: false })
        setup(off.m)
        expect(off.calls).toEqual(without.calls)
        const stages = JSON.stringify(without.calls)
        expect(stages).not.toContain('debug-')
        expect(stages).not.toContain('ios-debug')
      }
      // Only an e2e run's keystore and profile are develop's:
      expect(keystoreProfileOf({ branch, params: { debug: false } })).toBe(
        branch
      )
      expect(profileOf({ branch, params: { debug: false } })).toBe(branch)
    }
  })

  it('publishes the debug variant from no other stage', async () => {
    const { calls, ctx, root } = recordDebugStage('feature/x', {})
    ctx.output = async () => DEBUG_OUTPUT
    mkdirSync(join(root, 'secrets'))
    writeFileSync(
      join(root, 'secrets', 'deploy-config.json'),
      JSON.stringify({
        edge: {
          androidKeyStore: 'edge-feature-keystore.jks',
          androidKeyStoreAlias: 'edge',
          androidKeyStorePassword: 'pass'
        }
      })
    )
    ctx.apple = {
      resign: async () => ({ ipa: 'build/edge-adhoc.ipa', bundles: [] })
    }
    await signAndroid(ctx)
    await signIos(ctx)
    for (const [, options] of calls.filter(([kind]) => kind === 'publish'))
      expect(options).not.toHaveProperty('metadata')
    expect(
      calls
        .filter(([kind]) => kind === 'publish')
        .map(([, options]) => (options as any).variant)
    ).toEqual([undefined, undefined])
  })
})

/** The repository's e2e fixture's app entry. Its values are never printed. */
function fixtureApp(): unknown {
  return JSON.parse(
    readFileSync(join(__dirname, 'e2e/fixtures/stack/apiKeys.json'), 'utf8')
  ).app
}

const sha256 = (text: string): string =>
  createHash('sha256').update(text).digest('hex')

/** The 8-character digest the e2e builds name the fixture's app key by. */
function fixtureDigest(): string {
  return sha256(JSON.stringify(fixtureApp())).slice(0, 8)
}

/** A checkout with a config.json and the repository's e2e fixture. */
function withE2eCheckout(root: string): void {
  writeFileSync(
    join(root, 'config.json'),
    '{"A":1,"ENABLE_MAESTRO_BUILD":false}'
  )
  mkdirSync(join(root, 'e2e/fixtures/stack'), { recursive: true })
  copyFileSync(
    join(__dirname, 'e2e/fixtures/stack/apiKeys.json'),
    join(root, 'e2e/fixtures/stack/apiKeys.json')
  )
}

/** edgeKey.json is the fixture's app entry, owner-only, compared by digest. */
function expectFixtureKey(root: string): void {
  const file = join(root, 'edgeKey.json')
  const written = JSON.parse(readFileSync(file, 'utf8'))
  expect(sha256(JSON.stringify(written))).toBe(
    sha256(JSON.stringify(fixtureApp()))
  )
  expect(e2eKeyDigest(written)).toBe(fixtureDigest())
  expect(statSync(file).mode & 0o777).toBe(0o600)
}
