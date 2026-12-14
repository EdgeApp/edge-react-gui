import type { SequenceStage, Setup, Stage, Tools } from '@edge.app/mason-types'
import { createHash } from 'node:crypto'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

// Runs the Jest suite, then builds Edge for iOS on a macOS arm64 machine and
// for Android on a Linux x86_64 machine, or on a Mac when no Linux machine is
// free. All come from the master's temporary cloud pools: a stage's node type
// is what starts a pool machine, and its os and arch keep it on the right
// kind of machine. The tests take whichever of the two is free, Linux first,
// and a failure stops the builds.
//
// Every tool the builds use is in the stages' tools. Node, Java, the Android
// SDK (its licences accepted here) and CocoaPods install on demand, so a
// fresh pool machine needs no setup for them; Xcode >=26 comes with the
// macOS pool's image (NoMac's has Xcode 27 alone, and no helper to install
// another), or through the helper on a Mac that runs one. Under Xcode 27,
// patches/expo-modules-jsi builds Expo SDK 57's ExpoModulesJSI without
// warnings, which Xcode 27 would report as a failure (expo/expo#50279).
//
// Each run has one build number, which both platforms stamp into their
// native projects themselves (setAndroidVersion, setIosVersion), with the
// version package.json and the branch give. On master, the only branch that
// builds the per-ABI APKs, a run reserves three numbers (Jenkins steps every
// branch by three for the same reason): the universal APK is N, and the
// per-ABI APKs android/app/build.gradle gives N+1 and N+2 are published as
// variants of the same build. The AAB is kept as the run's artifact.
//
// Android is built on a pool machine and signed on the local network: the
// build stage stashes its APKs, which go over its link to the master, and
// the sign stage, on the node labelled android-signing (Jack3's own worker),
// takes them without a checkout, signs each with the branch's release
// keystore and publishes the signed APKs to Mason's install page. Only that
// stage declares the keystores and deploy-config.json, which holds their
// aliases and passwords, so they reach no other node. The AAB, kept as the
// run's artifact, still carries the repository's test keystore
// (android/app/airbitz.keystore), as a plain Gradle build signs it. The iOS
// archive is built without code signing and signed afterwards on a Mac: ad
// hoc under the branch's app ID on every branch, published to Mason's install
// page, and on master also for the App Store, which master's run uploads to
// TestFlight. develop and beta are never signed for distribution.
//
// Of the files scripts/secretFiles.ts copies in from Jenkins' secret folders,
// those a build reads are project secret files on the Mason master, one name
// each, with variants by build config: the default variant is master's file,
// and a branch with its own Jenkins folder (develop, beta, coinhub, airbitz)
// has its own variant where its folder had its own file. The per-branch
// overrides scripts/deploy.ts merges into config.json from deploy-config.json
// are merged into config.json variants too (beta's feature flags, yolo's
// login). Each stage's configs are its branch when the branch has variants,
// so it gets that branch's files and the defaults for the rest. fastlane.json
// is not one: Mason replaces fastlane. Both native builds embed the API key and secret from edgeKey.json and fail
// without it (scripts/makeApiSigner.ts).
//
// keys.json carries Edge's Sentry upload token, which scripts/patchFiles.ts
// writes into sentry.properties and build.gradle. Until these builds are the
// ones that ship, they upload nothing to Sentry: SENTRY_DISABLE_AUTO_UPLOAD
// turns off the JS source maps on both platforms (@sentry/react-native), the
// dSYMs on iOS, and on Android the native symbols, ProGuard mapping and
// source bundle (android/app/build.gradle's sentry block). A release they
// share with a shipped Jenkins build would otherwise symbolicate its crashes
// against these files.
//
// Three boolean request params change the run. `maestro` adds the Maestro
// chains on any branch, as the Maestro branches always build them. `e2e`
// replaces the whole run with the e2e variant alone, whatever `maestro` says:
// no test stage, and none of the default, Maestro or TestFlight builds. The
// variant is for the end-to-end tests that run against Edge test stacks: an
// ad hoc signed iOS device build and a signed release APK, each with the
// Maestro flag, ENABLE_E2E_STACKS and the e2e/fixtures/stack/apiKeys.json app
// key in place of the project's edgeKey.json, published as variant e2e. No
// other build sets the flag or carries that key.
//
// An e2e run builds the develop app, app.edge.develop, on any branch but a
// store branch or coinhub: the develop profile's configs, deploy patches
// (bundle id and display name), build number and ad hoc signing, as a
// develop branch build has (profileOf). `production`, which only an e2e run
// reads, builds the production app, co.edgesecure.app, with the default
// configs instead. Every e2e APK, develop or production, is signed with the
// develop keystore from the develop configs (keystoreProfileOf), so none
// can upgrade a store install of Edge, which carries the release keystore's
// signature.
// A store branch (master, beta, staging) refuses `e2e` all the same, as a
// second guard against an e2e build passing for a store build: whatever app
// it built, the run would stamp the store branch's version (no suffix on
// master and beta) and, on master, take a block of three build numbers.
// coinhub refuses it too: its project builds CoinHub's wallet, which no
// develop deploy patch applies to, and its version has no suffix either
// (refuseE2eOn).
//
// This needs a Mason master with stage configs, ctx.writeSecretFile,
// build-number blocks, published variants, request params (workflow params
// and m.params), node selector lists, the cocoapods and androidLicenses
// tools, and the setup label (so the signing node, which lacks it, never
// runs a branch's setup).

const APP = 'co.edgesecure.app'

/**
 * The app ID a deploy profile builds, not a branch: pass a run's profile
 * (profileOf), which is its branch only outside an e2e run. develop and beta
 * have their own, as their deploy patches set, and coinhub builds CoinHub's
 * wallet, whose project sets its own bundle ID (and Apple team).
 */
export function appFor(profile: string): string {
  if (profile === 'develop') return 'app.edge.develop'
  if (profile === 'beta') return 'app.edge.beta'
  if (profile === 'coinhub') return 'app.coinhubatm.wallet'
  return APP
}

// The app bundles the Firebase configs as resources, which must be readable
// on the device, so they are written 0644; the rest stay owner-only.
const SHIPPED = ['GoogleService-Info.plist', 'google-services.json']
/**
 * Each secret file and the checkout directory it is written to, where
 * scripts/secretFiles.ts puts it. The master names each by its file name.
 */
const SECRET_DIRECTORIES: Record<string, string> = {
  'config.json': '.',
  'edgeKey.json': '.',
  'keys.json': '.',
  'deploy-config.json': '.',
  'GoogleService-Info.plist': 'ios/edge',
  'google-services.json': 'android/app'
}
/** The Android keystores go in keystores/, as each branch folder's keystores/ is copied. */
const KEYSTORES = 'keystores'

/** Where a secret file is written in the checkout, if it is one the builds know. */
export function secretDirectory(name: string): string | undefined {
  if (Object.hasOwn(SECRET_DIRECTORIES, name)) return SECRET_DIRECTORIES[name]
  if (/^[A-Za-z0-9_.-]+\.jks$/.test(name)) return KEYSTORES
}
/** What each platform's build reads: the shared files and its own Firebase config. */
const SHARED_SECRETS = ['config.json', 'edgeKey.json', 'keys.json']
const IOS_SECRETS = [...SHARED_SECRETS, 'GoogleService-Info.plist']
const ANDROID_SECRETS = [...SHARED_SECRETS, 'google-services.json']
/**
 * What the e2e variant's builds read: the same, without the project's
 * edgeKey.json, which the fixture's app key replaces (writeE2eKey).
 */
const E2E_IOS_SECRETS = IOS_SECRETS.filter(name => name !== 'edgeKey.json')
const E2E_ANDROID_SECRETS = ANDROID_SECRETS.filter(
  name => name !== 'edgeKey.json'
)
/** The API keys the end-to-end tests use; the e2e variant embeds `app`. */
const E2E_FIXTURE = 'e2e/fixtures/stack/apiKeys.json'
/**
 * The largest API secret scripts/makeApiSigner.ts embeds, in bytes: a copy of
 * its MAX_SECRET_LEN. The sign stages load this file with no checkout, so it
 * imports nothing from the repository; Masonfile.test.ts pins the two
 * together.
 */
const MAX_SECRET_BYTES = 32
/** The keystore that signs the store builds of co.edgesecure.app. */
export const RELEASE_KEYSTORE = 'edge-release-keystore.jks'
/**
 * What signing an Android build reads, on the signing node only: each
 * branch's keystore, alias and password are in deploy-config.json, and the
 * keystore it names is one of these.
 */
const SIGNING_SECRETS = [
  'deploy-config.json',
  RELEASE_KEYSTORE,
  'edge-beta-keystore.jks',
  'edge-develop-keystore.jks',
  'coinhub-keystore.jks',
  'airbitzbd-keystore.jks'
]
/** The Android build-tools whose apksigner signs the APKs. */
const BUILD_TOOLS = '36.1.0'
/** The stash the iOS build leaves its unsigned archive and entitlements in. */
const UNSIGNED_IOS = 'ios-build'
const IOS_ARCHIVE = 'build/edge.xcarchive'
const IOS_ENTITLEMENTS = 'ios/edge/edge.entitlements'
/** What the Android build installs. Library modules still compile against 35. */
const ANDROID_TOOLS: Tools = {
  node: '22',
  java: '17',
  android: [
    'platforms;android-36',
    'platforms;android-35',
    `build-tools;${BUILD_TOOLS}`,
    'build-tools;35.0.0',
    'ndk;27.1.12297006',
    'cmake;3.22.1'
  ],
  androidLicenses: 'accept'
}
/** What signing an Android build installs: apksigner. */
const SIGNING_TOOLS: Tools = {
  java: '17',
  android: [`build-tools;${BUILD_TOOLS}`],
  androidLicenses: 'accept'
}
/** The branches whose builds also have a Maestro variant, as the Jenkinsfile's buildMaestro. */
export const MAESTRO_BRANCHES = [
  'develop',
  'staging',
  'master',
  'beta',
  'testMaestro'
]
/** The stash the Android Maestro build leaves its unsigned APK in. */
const UNSIGNED_MAESTRO_APK = 'android-maestro-apk'
/** The stashes the e2e variant's builds leave their archive and APK in. */
const UNSIGNED_IOS_E2E = 'ios-e2e-build'
const UNSIGNED_E2E_APK = 'android-e2e-apk'
/** Where the iOS Maestro build's iPhone Simulator app lands, and the zip it publishes. */
const SIMULATOR_PRODUCTS =
  'build/derivedData/Build/Products/Release-iphonesimulator'
const MAESTRO_ZIP = 'build/edge-maestro.zip'
/** The stash the Android build leaves its unsigned-for-release APKs in. */
const UNSIGNED_APKS = 'android-apks'
const APK_DIR = 'android/app/build/outputs/apk/release'
/** Branches with their own variants of some secret files. */
const CONFIG_BRANCHES = ['develop', 'beta', 'coinhub', 'airbitz', 'yolo']

/**
 * The profile an e2e run with `production` builds: no branch has its name,
 * so it has the default app and configs and no deploy patches. Its APK is
 * signed with the develop keystore, as every e2e APK is (keystoreProfileOf).
 */
export const PRODUCTION_PROFILE = 'e2e-production'

/** The branches whose builds reach the stores, which never build the e2e variant. */
export const STORE_BRANCHES = ['master', 'beta', 'staging']

/**
 * Every branch that refuses the e2e variant: the store branches, and
 * coinhub, whose project builds CoinHub's wallet (app.coinhubatm.wallet), so
 * the develop app's deploy patches do not apply to it, and whose version,
 * as on master and beta, has no suffix. The e2e runner blocks a build of
 * any of these branches before it asks Mason, and a build branch made from
 * coinhub, which keeps its project; a build branch made from a store branch
 * builds, as this refuses a store branch by its name
 * (e2e/runner/compositions/build/mason.ts).
 */
export const E2E_REFUSED_BRANCHES = [...STORE_BRANCHES, 'coinhub']

/** Throws when a run asks for the e2e variant on a branch that refuses it. */
export function refuseE2eOn(branch: string): void {
  if (STORE_BRANCHES.includes(branch))
    throw new Error(
      `The e2e variant is refused on ${branch}: an e2e build must never pass for a store build, and a store branch's run would stamp its store version on one. Build e2e from another branch.`
    )
  if (E2E_REFUSED_BRANCHES.includes(branch))
    throw new Error(
      `The e2e variant is refused on ${branch}: its project builds another app than Edge, and its version has no suffix. Build e2e from another branch.`
    )
}

/**
 * The deploy profile a run builds, which names its app (appFor), configs
 * (configsFor) and deploy patches: the run's branch, or for an e2e run the
 * develop app's, unless the run asks for production. Its Android keystore
 * is keystoreProfileOf's, develop for every e2e run.
 */
export function profileOf(run: {
  branch: string
  params?: Readonly<Record<string, unknown>>
}): string {
  const params = run.params ?? {}
  if (params.e2e !== true) return run.branch
  return params.production === true ? PRODUCTION_PROFILE : 'develop'
}

/**
 * The deploy profile whose keystore signs a run's APKs: the run's own profile,
 * except that every e2e build, develop or production, is signed with the
 * develop keystore. A store install of Edge is signed with the release
 * keystore, so an e2e APK can never upgrade it.
 */
export function keystoreProfileOf(run: {
  branch: string
  params?: Readonly<Record<string, unknown>>
}): string {
  return run.params?.e2e === true ? 'develop' : profileOf(run)
}

/**
 * The build configs of a deploy profile's stages, not a branch's: pass a
 * run's profile (profileOf), or keystoreProfileOf's for an e2e sign stage.
 */
export function configsFor(profile: string): string[] {
  return CONFIG_BRANCHES.includes(profile) ? [profile] : []
}

/** The machines the pools make: Macs for Xcode, Linux for the rest. */
const MAC = { type: 'macos-arm64', os: 'macos', arch: 'arm64' } as const
const LINUX = { type: 'linux-x86', os: 'linux', arch: 'x64' } as const
/** The node that signs Android builds, on the local network. */
const ANDROID_SIGNER = { labels: ['android-signing'] }

/** The per-ABI APKs a master build publishes; build.gradle numbers them N+1 and N+2. */
const ABI_SPLITS = ['armeabi-v7a', 'arm64-v8a']

export function setup(m: Setup) {
  m.apiVersion(1)
  if (m.params.e2e === true) refuseE2eOn(m.branch)
  // Date and a counter (26102901); iOS and Android of one run share the
  // number. A master run takes three (26102901 to 26102903), leaving room
  // for the per-ABI APKs' version codes; other branches take one. The
  // number is the app's the run builds (an e2e run's is develop's or
  // production's, whatever the branch).
  const profile = profileOf(m)
  const app = appFor(profile)
  m.buildNumber(app, {
    format: 'YYMMDDCC',
    timeZone: 'America/Los_Angeles',
    block: m.branch === 'master' ? 3 : 1
  })

  // Run options, from a request's params:
  const e2e = m.params.e2e === true
  const maestro =
    m.params.maestro === true || MAESTRO_BRANCHES.includes(m.branch)

  const configs = configsFor(profile)
  // A cold pool machine installs, pods and archives within this; a hung step
  // (a pod repo update, a Gradle daemon) stops printing long before.
  const limits = { timeout: '3h', activityTimeout: '30m' } as const
  const env = { SENTRY_DISABLE_AUTO_UPLOAD: 'true' }

  // The stages each variant's chain is made of, so the e2e chains copy them
  // with only their secrets and run changed:
  const iosBuild: SequenceStage = {
    name: 'build',
    on: MAC,
    tools: { node: '22', xcode: '>=26', cocoapods: '1.16.2' },
    configs,
    secrets: IOS_SECRETS,
    env,
    ...limits,
    buildNumbers: [app],
    run: buildIos
  }
  const iosSign: SequenceStage = {
    name: 'sign',
    on: MAC,
    // Only the stashed archive: no repository on the signing Mac.
    checkout: false,
    apple: { distribution: 'adHoc', app },
    timeout: '2h',
    activityTimeout: '30m',
    publishes: [app],
    run: signIos
  }
  const androidMaestroBuild: SequenceStage = {
    name: 'build',
    on: [LINUX, MAC],
    tools: ANDROID_TOOLS,
    configs,
    secrets: ANDROID_SECRETS,
    env,
    ...limits,
    buildNumbers: [app],
    run: buildAndroidMaestro
  }
  const androidMaestroSign: SequenceStage = {
    name: 'sign',
    on: ANDROID_SIGNER,
    checkout: false,
    tools: SIGNING_TOOLS,
    configs,
    secrets: SIGNING_SECRETS,
    timeout: '30m',
    activityTimeout: '10m',
    publishes: [app],
    run: signAndroidMaestro
  }

  // As the Jenkinsfile's branches did: these build on every push, and any
  // other branch on request. The master's rule (`*` automatic) is the ceiling.
  m.workflow(
    'build',
    {
      triggers: [
        { push: true, branches: ['master', 'develop', 'staging', 'beta'] },
        { request: true }
      ],
      params: {
        e2e: { type: 'boolean', default: false },
        maestro: { type: 'boolean', default: false },
        // Read by an e2e run only: build co.edgesecure.app, not app.edge.develop.
        production: { type: 'boolean', default: false }
      }
    },
    w => {
      // The e2e variant alone: the branch's ordinary runs test and build the
      // rest. iOS is a device build signed ad hoc, so a phone in the ad hoc
      // profile installs it; Android is the Maestro APK's path.
      if (e2e) {
        w.parallel(
          'build',
          {
            'ios-e2e': [
              {
                ...iosBuild,
                secrets: E2E_IOS_SECRETS,
                run: buildIosE2e
              },
              { ...iosSign, run: signIosE2e }
            ],
            'android-e2e': [
              {
                ...androidMaestroBuild,
                secrets: E2E_ANDROID_SECRETS,
                run: buildAndroidE2e
              },
              // Signed from the develop configs' deploy-config.json and
              // keystores, as a develop build is, even for production:
              {
                ...androidMaestroSign,
                configs: configsFor(keystoreProfileOf(m)),
                run: signAndroidE2e
              }
            ]
          },
          { failFast: false }
        )
        return
      }

      // `npm run prepare` makes the config and API signer it needs without
      // secrets, so the tests run on any free machine.
      w.stage('test', {
        on: [LINUX, MAC],
        tools: { node: '22' },
        timeout: '1h',
        activityTimeout: '30m',
        run: runTests
      })

      // Each platform reports its own result, as the Jenkinsfile's parallel did.
      w.parallel(
        'build',
        {
          // Archived unsigned, then signed ad hoc and published for testers;
          // master's is also signed for the App Store and sent to TestFlight.
          ios: [
            iosBuild,
            iosSign,
            ...(uploadsToTestflight(m.branch)
              ? [
                  {
                    name: 'testflight',
                    on: MAC,
                    checkout: false,
                    apple: { distribution: 'appStore', app },
                    timeout: '2h',
                    activityTimeout: '30m',
                    run: uploadIos
                  } as const
                ]
              : [])
          ],
          // Built on a pool machine, then signed on the local network.
          android: [
            {
              name: 'build',
              // Gradle and the Android SDK run on either; Linux is cheaper.
              on: [LINUX, MAC],
              tools: ANDROID_TOOLS,
              configs,
              secrets: ANDROID_SECRETS,
              env,
              ...limits,
              buildNumbers: [app],
              run: buildAndroid
            },
            {
              name: 'sign',
              on: ANDROID_SIGNER,
              // Only the stashed APKs: no repository on the signing node.
              checkout: false,
              tools: SIGNING_TOOLS,
              configs,
              secrets: SIGNING_SECRETS,
              timeout: '30m',
              activityTimeout: '10m',
              publishes: [app],
              run: signAndroid
            }
          ],
          // Maestro variants of the same app, with the Maestro flag set: an
          // iPhone Simulator build, and an APK signed as the branch's is. The
          // Maestro branches always build them; any branch on request.
          ...(maestro
            ? {
                'ios-maestro': {
                  on: MAC,
                  tools: { node: '22', xcode: '>=26', cocoapods: '1.16.2' },
                  configs,
                  secrets: IOS_SECRETS,
                  env,
                  ...limits,
                  buildNumbers: [app],
                  publishes: [app],
                  run: buildIosMaestro
                },
                'android-maestro': [androidMaestroBuild, androidMaestroSign]
              }
            : {})
        },
        { failFast: false }
      )
    }
  )
}

/** The Jest suite, prepared as the Jenkinsfile's preTest runs it. */
export async function runTests(ctx: Stage) {
  await ctx.log.section('Install packages', async () => await ctx.sh('npm ci'))
  // The repository's .npmrc turns install scripts off, so `prepare` runs here.
  await ctx.log.section('Prepare', async () => await ctx.sh('npm run prepare'))
  await ctx.log.section('Jest', async () => await ctx.sh('npm test -- --ci'))
}

/**
 * Prepares the checkout as the Jenkinsfile does: the secret files, packages,
 * the run's profile's deploy patches (profileOf: the branch's, or for an e2e
 * run the develop app's or, with `production`, none) and Sentry keys, then
 * npm's `prepare` (config, patched packages, generated signer and contract
 * code). Each platform stamps its own version.
 */
async function prepare(
  ctx: Stage,
  secrets: string[],
  options: { maestro?: boolean; e2e?: boolean } = {}
): Promise<void> {
  // Checked again before any file is written, whatever the run's graph said:
  if (options.e2e === true) refuseE2eOn(ctx.run.branch)
  await ctx.log.section(
    'Secret files',
    async () => await writeSecrets(ctx, secrets)
  )
  if (options.maestro === true)
    await ctx.log.section(
      'Maestro',
      async () =>
        await setConfigFlags(ctx.workspace, { ENABLE_MAESTRO_BUILD: true })
    )
  if (options.e2e === true) {
    await ctx.log.section(
      'E2E flags',
      async () =>
        await setConfigFlags(ctx.workspace, { ENABLE_E2E_STACKS: true })
    )
    // Read and checked once, in its own section, so a refusal is logged
    // there. The key is named by a digest, never its values:
    const key = await ctx.log.section(
      'E2E fixture',
      async () => await readE2eKey(ctx.workspace)
    )
    await ctx.log.section(
      `E2E key ${e2eKeyDigest(key)} (the fixture's app entry)`,
      async () => await writeE2eKey(ctx.workspace, key)
    )
  }
  // The repository's .npmrc turns install scripts off, so `prepare` runs below.
  await ctx.log.section('Install packages', async () => await ctx.sh('npm ci'))
  await ctx.log.section('Prepare', async () => {
    await ctx.exec('node', [
      '-r',
      'sucrase/register',
      './scripts/patchFiles.ts',
      'edge',
      profileOf(ctx.run)
    ])
    await ctx.sh('npm run prepare')
  })
}

/** Stamps the run's version and build number, under a section that names them. */
async function stampVersion(
  ctx: Stage,
  stamp: (version: string, build: string) => Promise<void>
): Promise<string> {
  const version = await versionOf(ctx)
  const build = ctx.getBuildNumber(appFor(profileOf(ctx.run)))
  await ctx.log.section(
    `Version ${version} (${build})`,
    async () => await stamp(version, build)
  )
  return version
}

/** The run's version: package.json's, with the branch's suffix. */
async function versionOf(ctx: Stage): Promise<string> {
  const { version } = JSON.parse(await ctx.fs.read('package.json'))
  return `${version}${versionSuffix(ctx.run.branch)}`
}

/** Writes the version and build number into android/app/build.gradle. */
export async function setAndroidVersion(
  root: string,
  version: string,
  build: string
): Promise<void> {
  const file = join(root, 'android/app/build.gradle')
  let gradle = await readFile(file, 'utf8')
  // A pattern that no longer matches would leave the old version in place:
  const replace = (pattern: RegExp, text: string): void => {
    if (gradle.search(pattern) < 0) {
      throw new Error(`android/app/build.gradle has no ${String(pattern)}`)
    }
    gradle = gradle.replace(pattern, text)
  }
  replace(/versionName "[^"]*"/g, `versionName "${version}"`)
  replace(/versionCode [0-9]+/g, `versionCode ${build}`)
  await writeFile(file, gradle)
}

/** Writes the version and build number into the iOS project with agvtool. */
export async function setIosVersion(
  ctx: Stage,
  version: string,
  build: string
): Promise<void> {
  await ctx.exec('agvtool', ['new-marketing-version', version], { cwd: 'ios' })
  await ctx.exec('agvtool', ['new-version', '-all', build], { cwd: 'ios' })
}

/** Writes each secret file the stage declared into its directory. */
export async function writeSecrets(
  ctx: Stage,
  secrets: string[]
): Promise<void> {
  for (const name of secrets) {
    const directory = secretDirectory(name)
    if (directory == null) throw new Error(`No directory for ${name}`)
    await ctx.writeSecretFile(
      name,
      directory,
      SHIPPED.includes(name) ? { mode: 0o644 } : {}
    )
  }
}

export async function buildIos(ctx: Stage) {
  await prepare(ctx, IOS_SECRETS)
  const version = await archiveIos(ctx, UNSIGNED_IOS)
  // The testflight stage reserves no number of its own, so it names the
  // build by this.
  return { version, build: ctx.getBuildNumber(appFor(profileOf(ctx.run))) }
}

/**
 * Builds the iOS e2e variant: the run's device build (the develop app, or
 * production with `production`), archived as buildIos does, with the e2e
 * flags and the fixture's app key.
 */
export async function buildIosE2e(ctx: Stage) {
  await prepare(ctx, E2E_IOS_SECRETS, { maestro: true, e2e: true })
  const version = await archiveIos(ctx, UNSIGNED_IOS_E2E)
  return { version }
}

/**
 * Stamps the version, installs the pods and archives the app for iOS
 * devices without code signing, then keeps the archive and stashes it with
 * the entitlements for signing.
 */
async function archiveIos(ctx: Stage, stash: string): Promise<string> {
  const version = await stampVersion(
    ctx,
    async (version, build) => await setIosVersion(ctx, version, build)
  )
  // Without colour: VisionCamera's podspec reads `node --print` output, and
  // forced colour wraps its `undefined` in escapes, which it takes for a path.
  await ctx.log.section(
    'CocoaPods',
    async () => await ctx.sh('npm run prepare.ios', { color: false })
  )
  await ctx.log.section(
    'Archive',
    async () =>
      await ctx.sh(
        [
          'xcodebuild archive',
          '-workspace ios/edge.xcworkspace',
          '-scheme edge',
          '-configuration Release',
          "-destination 'generic/platform=iOS'",
          '-archivePath build/edge.xcarchive',
          'CODE_SIGNING_ALLOWED=NO'
        ].join(' ')
      )
  )
  await ctx.log.section(
    'Save the archive',
    async () => await ctx.artifacts.save('ios-archive', `${IOS_ARCHIVE}/**`)
  )
  await ctx.log.section(
    'Stash the archive for signing',
    async () => await ctx.stash(stash, [`${IOS_ARCHIVE}/**`, IOS_ENTITLEMENTS])
  )
  return version
}

/**
 * Signs the stashed archive ad hoc with the stage's distribution certificate
 * and ad hoc profile, so the devices registered on the host can install it,
 * and publishes it.
 */
export async function signIos(ctx: Stage) {
  return await resignAndPublish(ctx, {
    stash: UNSIGNED_IOS,
    built: 'build/ios/build'
  })
}

/** Signs the iOS e2e build ad hoc and publishes it as the e2e variant. */
export async function signIosE2e(ctx: Stage) {
  return await resignAndPublish(ctx, {
    stash: UNSIGNED_IOS_E2E,
    built: 'build/ios-e2e/build',
    variant: 'e2e'
  })
}

/**
 * Resigns a stashed archive ad hoc under the run's app and publishes it.
 * The unsigned archive carries no entitlements, so the project's are given;
 * the profile decides aps-environment.
 */
async function resignAndPublish(
  ctx: Stage,
  options: { stash: string; built: string; variant?: string }
): Promise<{ version: string }> {
  const app = appFor(profileOf(ctx.run))
  await ctx.log.section(
    'Unstash the archive',
    async () => await ctx.unstash(options.stash)
  )
  const { version } = await ctx.output<{ version: string }>(options.built)
  const { ipa } = await ctx.apple.resign({
    path: IOS_ARCHIVE,
    output: 'build/edge-adhoc.ipa',
    entitlements: { [app]: IOS_ENTITLEMENTS }
  })
  await ctx.log.section(
    'Publish',
    async () =>
      await ctx.publish({
        app,
        platform: 'ios',
        ...(options.variant == null ? {} : { variant: options.variant }),
        path: ipa,
        changelog: `${ctx.run.branch} ${version}`
      })
  )
  return { version }
}

/**
 * Signs the stashed archive for the App Store and uploads it to TestFlight,
 * on the branches that upload (master). App Store Connect takes only a
 * numeric version, without the branch's suffix.
 */
export async function uploadIos(ctx: Stage) {
  const app = appFor(ctx.run.branch)
  await ctx.log.section(
    'Unstash the archive',
    async () => await ctx.unstash(UNSIGNED_IOS)
  )
  const { version, build } = await ctx.output<{
    version: string
    build: string
  }>('build/ios/build')
  const { ipa } = await ctx.apple.resign({
    path: IOS_ARCHIVE,
    output: 'build/edge-appstore.ipa',
    entitlements: { [app]: IOS_ENTITLEMENTS },
    version: appStoreVersion(version)
  })
  await ctx.log.section(
    'Save the IPA',
    async () => await ctx.artifacts.save('ios-appstore-ipa', ipa)
  )
  const uploaded = await ctx.log.section(
    'Upload to TestFlight',
    async () =>
      await ctx.apple.testflight({
        path: ipa,
        // As every Edge build in App Store Connect answers export compliance.
        usesNonExemptEncryption: false,
        whatToTest: `${
          ctx.run.branch
        } ${version} (${build}), ${ctx.run.commit.slice(0, 9)}`
      })
  )
  return { version, testflight: uploaded.buildNumber }
}

/** The App Store's version of a branch's version: its numeric part, 4.53.0 of 4.53.0-d. */
export function appStoreVersion(version: string): string {
  return version.replace(/-.*$/, '')
}

/** Only master's builds go to TestFlight. */
export function uploadsToTestflight(branch: string): boolean {
  return branch === 'master'
}

/**
 * Builds the release APK. On master, as Jenkins does, it also builds the AAB
 * and the per-ABI APKs: the universal APK is the build's default variant and
 * each ABI's APK is a variant with its own version code.
 */
export async function buildAndroid(ctx: Stage) {
  await prepare(ctx, ANDROID_SECRETS)
  const version = await stampVersion(
    ctx,
    async (version, build) =>
      await setAndroidVersion(ctx.workspace, version, build)
  )
  if (ctx.run.branch !== 'master') {
    await ctx.log.section(
      'Build the APK',
      async () => await ctx.sh('./gradlew assembleRelease', { cwd: 'android' })
    )
  } else {
    await ctx.log.section('Build the AAB and APKs', async () => {
      await ctx.sh('./gradlew bundleRelease assembleRelease -PabiSplits', {
        cwd: 'android'
      })
    })
    await ctx.log.section(
      'Save the AAB',
      async () =>
        await ctx.artifacts.save(
          'android-aab',
          'android/app/build/outputs/bundle/release/*.aab'
        )
    )
  }
  await ctx.log.section(
    'Stash the APKs for signing',
    async () =>
      await ctx.stash(
        UNSIGNED_APKS,
        androidApks(ctx.run.branch).map(apk => `${APK_DIR}/${apk.file}`)
      )
  )
  return { version }
}

/**
 * Sets flags in config.json, keeping the rest: ENABLE_MAESTRO_BUILD for a
 * Maestro build, as scripts/deploy.ts does, and ENABLE_E2E_STACKS for the
 * e2e variant.
 */
export async function setConfigFlags(
  root: string,
  flags: Record<string, boolean>
): Promise<void> {
  const file = join(root, 'config.json')
  const text = await readFile(file, 'utf8')
  let config
  try {
    config = JSON.parse(text)
  } catch {
    // JSON.parse's own message quotes the text around the error:
    throw new Error('config.json is not valid JSON')
  }
  await writeFile(file, JSON.stringify({ ...config, ...flags }, null, 2))
}

interface ApiKeyPair {
  apiKey: string
  apiSecret: string
}

/**
 * The fixture's app key, checked against the fixture's own shape: an apiKey
 * that is non-empty printable ASCII with no whitespace, and an apiSecret of
 * even-length lowercase hex no longer than the limit scripts/makeApiSigner.ts
 * embeds. A refusal names the field, never a value.
 */
export async function readE2eKey(root: string): Promise<ApiKeyPair> {
  const text = await readFile(join(root, E2E_FIXTURE), 'utf8')
  let fixture
  try {
    fixture = JSON.parse(text)
  } catch {
    // JSON.parse's own message quotes the text around the error:
    throw new Error(`${E2E_FIXTURE} is not valid JSON`)
  }
  const app = fixture?.app
  if (app == null || typeof app !== 'object')
    throw new Error(`${E2E_FIXTURE} has no app entry`)
  const { apiKey, apiSecret } = app
  if (typeof apiKey !== 'string' || apiKey === '' || /\s/.test(apiKey))
    throw new Error(
      `${E2E_FIXTURE} app.apiKey must be a non-empty string with no whitespace`
    )
  if (!/^[\x20-\x7e]+$/.test(apiKey))
    throw new Error(`${E2E_FIXTURE} app.apiKey must be printable ASCII`)
  if (
    typeof apiSecret !== 'string' ||
    !/^(?:[0-9a-f]{2})+$/.test(apiSecret) ||
    apiSecret.length / 2 > MAX_SECRET_BYTES
  )
    throw new Error(
      `${E2E_FIXTURE} app.apiSecret must be even-length lowercase hex of 1 to ${MAX_SECRET_BYTES} bytes`
    )
  return { apiKey, apiSecret }
}

/** The first 8 hex characters of the key's SHA-256, to name it in logs. */
export function e2eKeyDigest(key: ApiKeyPair): string {
  return createHash('sha256')
    .update(JSON.stringify(key))
    .digest('hex')
    .slice(0, 8)
}

/** Writes the fixture's app key as edgeKey.json, owner-only, as the project secret would be. */
export async function writeE2eKey(
  root: string,
  key: ApiKeyPair
): Promise<void> {
  await writeFile(
    join(root, 'edgeKey.json'),
    JSON.stringify(key, null, 2) + '\n',
    { mode: 0o600 }
  )
}

/**
 * The one app the iPhone Simulator build wrote, as a path in the checkout.
 * Its name is the branch's product name, which the deploy patches change
 * (Edge Develop, Edge Beta), so it is found rather than named.
 */
export async function simulatorApp(root: string): Promise<string> {
  const apps = (await readdir(join(root, SIMULATOR_PRODUCTS))).filter(name =>
    name.endsWith('.app')
  )
  if (apps.length !== 1)
    throw new Error(
      `${SIMULATOR_PRODUCTS} should hold one app, but holds ${
        apps.length === 0 ? 'none' : apps.join(', ')
      }`
    )
  return `${SIMULATOR_PRODUCTS}/${apps[0]}`
}

/**
 * Builds the iOS Maestro variant as the Jenkinsfile does: the app with the
 * Maestro flag, for the iPhone Simulator, zipped and published as the
 * branch app's maestro variant (a download, never installed on a phone).
 */
export async function buildIosMaestro(ctx: Stage) {
  await prepare(ctx, IOS_SECRETS, { maestro: true })
  const version = await stampVersion(
    ctx,
    async (version, build) => await setIosVersion(ctx, version, build)
  )
  await ctx.log.section(
    'CocoaPods',
    async () => await ctx.sh('npm run prepare.ios', { color: false })
  )
  await ctx.log.section(
    'Build for the iPhone Simulator',
    async () =>
      await ctx.sh(
        [
          'xcodebuild build',
          '-workspace ios/edge.xcworkspace',
          '-scheme edge',
          '-sdk iphonesimulator',
          // Apple silicon only, as scripts/deploy.ts builds it: zcash-native
          // ships no x86_64 simulator slice.
          '-arch arm64',
          '-configuration Release',
          '-derivedDataPath build/derivedData'
        ].join(' ')
      )
  )
  await ctx.log.section(
    'Zip the app',
    async () =>
      await ctx.exec('ditto', [
        '-c',
        '-k',
        '--keepParent',
        await simulatorApp(ctx.workspace),
        MAESTRO_ZIP
      ])
  )
  await ctx.log.section(
    'Publish',
    async () =>
      await ctx.publish({
        app: appFor(profileOf(ctx.run)),
        platform: 'ios',
        variant: 'maestro',
        path: MAESTRO_ZIP,
        changelog: `${ctx.run.branch} ${version}`
      })
  )
  return { version }
}

/** Builds the Android Maestro variant: the release APK with the Maestro flag, signed on the signing node. */
export async function buildAndroidMaestro(ctx: Stage) {
  await prepare(ctx, ANDROID_SECRETS, { maestro: true })
  return await buildReleaseApk(ctx, UNSIGNED_MAESTRO_APK)
}

/**
 * Builds the Android e2e variant: the Maestro APK's path, with the e2e
 * flags and the fixture's app key.
 */
export async function buildAndroidE2e(ctx: Stage) {
  await prepare(ctx, E2E_ANDROID_SECRETS, { maestro: true, e2e: true })
  return await buildReleaseApk(ctx, UNSIGNED_E2E_APK)
}

/** Stamps the version, builds the plain release APK and stashes it for signing. */
async function buildReleaseApk(
  ctx: Stage,
  stash: string
): Promise<{ version: string }> {
  const version = await stampVersion(
    ctx,
    async (version, build) =>
      await setAndroidVersion(ctx.workspace, version, build)
  )
  await ctx.log.section(
    'Build the APK',
    async () => await ctx.sh('./gradlew assembleRelease', { cwd: 'android' })
  )
  await ctx.log.section(
    'Stash the APK for signing',
    async () => await ctx.stash(stash, [`${APK_DIR}/app-release.apk`])
  )
  return { version }
}

/**
 * The APKs a branch's build makes and publishes: the release APK, or on
 * master the universal APK as the default variant and each ABI's APK as a
 * variant with its own version code.
 */
export function androidApks(
  branch: string
): Array<{ file: string; variant?: string }> {
  if (branch !== 'master') return [{ file: 'app-release.apk' }]
  return [
    { file: 'app-universal-release.apk' },
    ...ABI_SPLITS.map(abi => ({ file: `app-${abi}-release.apk`, variant: abi }))
  ]
}

/**
 * The keystore file, key alias and password deploy-config.json gives a
 * deploy profile's Android build (keystoreProfileOf gives a run's), merged
 * as scripts/deploy.ts merges them: the edge entry, then its android entry,
 * then the profile's.
 */
export function androidSigning(
  config: unknown,
  profile: string
): { keystore: string; alias: string; password: string } {
  const at = (value: unknown, key: string): Record<string, unknown> => {
    const out =
      value != null && typeof value === 'object'
        ? (value as Record<string, unknown>)[key]
        : undefined
    return out != null && typeof out === 'object'
      ? (out as Record<string, unknown>)
      : {}
  }
  const edge = at(config, 'edge')
  const android = at(edge, 'android')
  const merged = { ...edge, ...android, ...at(android, profile) }
  const text = (key: string): string => {
    const value = merged[key]
    if (typeof value !== 'string' || value === '')
      throw new Error(`deploy-config.json has no ${key} for ${profile}`)
    return value
  }
  return {
    keystore: text('androidKeyStore'),
    alias: text('androidKeyStoreAlias'),
    password: text('androidKeyStorePassword')
  }
}

/**
 * Signs the stashed APKs with the branch's release keystore on the signing
 * node and publishes them. apksigner replaces the test keystore's signature
 * Gradle gave them; the password reaches it through its environment.
 */
export async function signAndroid(ctx: Stage) {
  await signApks(ctx, {
    stash: UNSIGNED_APKS,
    built: 'build/android/build',
    apks: androidApks(ctx.run.branch)
  })
}

/** Signs the Android Maestro build's APK as the branch's own and publishes it as the maestro variant. */
export async function signAndroidMaestro(ctx: Stage) {
  await signApks(ctx, {
    stash: UNSIGNED_MAESTRO_APK,
    built: 'build/android-maestro/build',
    apks: [{ file: 'app-release.apk', variant: 'maestro' }]
  })
}

/** Signs the Android e2e APK with the develop keystore and publishes it under the run's app as the e2e variant. */
export async function signAndroidE2e(ctx: Stage) {
  await signApks(ctx, {
    stash: UNSIGNED_E2E_APK,
    built: 'build/android-e2e/build',
    apks: [{ file: 'app-release.apk', variant: 'e2e' }]
  })
}

/** Signs a stash's APKs with the run's keystore from deploy-config.json and publishes them. */
async function signApks(
  ctx: Stage,
  options: {
    stash: string
    built: string
    apks: Array<{ file: string; variant?: string }>
  }
): Promise<void> {
  await ctx.log.section(
    'Unstash the APKs',
    async () => await ctx.unstash(options.stash)
  )
  const { version } = await ctx.output<{ version: string }>(options.built)
  const signing = androidSigning(
    JSON.parse(await readFile(ctx.secretFile('deploy-config.json'), 'utf8')),
    keystoreProfileOf(ctx.run)
  )
  if (ctx.run.params?.e2e === true && signing.keystore === RELEASE_KEYSTORE)
    throw new Error(
      `deploy-config.json gives the e2e build ${RELEASE_KEYSTORE}; an e2e APK is never signed with the release keystore`
    )
  const keystore = ctx.secretFile(signing.keystore)
  const apksigner = `"$ANDROID_HOME/build-tools/${BUILD_TOOLS}/apksigner"`
  const { apks } = options
  await ctx.log.section(`Sign with ${signing.keystore}`, async () => {
    await ctx.sh('mkdir -p signed')
    for (const apk of apks) {
      await ctx.sh(
        `${apksigner} sign --ks "${keystore}" --ks-key-alias "$KEY_ALIAS" --ks-pass env:KEY_PASSWORD --key-pass env:KEY_PASSWORD --out signed/${apk.file} ${APK_DIR}/${apk.file}`,
        { env: { KEY_ALIAS: signing.alias, KEY_PASSWORD: signing.password } }
      )
      await ctx.sh(`${apksigner} verify signed/${apk.file}`)
    }
  })
  const changelog = `${ctx.run.branch} ${version}`
  await ctx.log.section('Publish', async () => {
    for (const apk of apks)
      await ctx.publish({
        app: appFor(profileOf(ctx.run)),
        platform: 'android',
        ...(apk.variant == null ? {} : { variant: apk.variant }),
        path: `signed/${apk.file}`,
        changelog
      })
  })
}

/** The version suffix scripts/gitVersionFile.ts gives a branch. */
export function versionSuffix(branch: string): string {
  const special: Record<string, string> = {
    develop: '-d',
    master: '',
    beta: '',
    coinhub: '',
    staging: '-rc',
    test: '-t',
    yolo: '-yolo',
    'test-cheddar': '-cheddar',
    'test-feta': '-feta',
    'test-gouda': '-gouda',
    'test-halloumi': '-halloumi',
    'test-paneer': '-paneer',
    'test-kraft': '-kraft',
    'test-colby': '-colby',
    'test-string': '-string',
    'test-parm': '-parm',
    'test-swiss': '-swiss'
  }
  if (branch === '') return ''
  if (Object.prototype.hasOwnProperty.call(special, branch))
    return special[branch]!
  return '-' + branch.replace(/[^0-9a-zA-Z]+/g, '-')
}
