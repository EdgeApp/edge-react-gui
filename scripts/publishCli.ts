/**
 * Stages and publishes the CLI as its own npm package.
 *
 * Nothing about this needs the CLI to move out of this repository. Rollup has
 * already inlined every module it uses from `src/`, so the published package
 * is two bundles, an optional native addon, a README and a licence — the app's
 * sources are not part of it and the published manifest is not the app's.
 * That is also why the app's own `package.json` stays `private: true`: the
 * thing published here is assembled in a temporary directory and the app
 * itself can never be pushed to npm by accident.
 *
 * Usage:
 *
 *   npm run publish:cli -- --dry-run         # pack and report, publish nothing
 *   npm run publish:cli -- --out /tmp/pkg    # stage for inspection, then stop
 *   npm run publish:cli                      # publish
 *   npm run publish:cli -- --tag next        # publish under a dist-tag
 *
 * A signed build needs `edgeCliKey.json`, the CLI's own key pair, and nothing
 * else: with it, `build:cli:all` generates the XOR-split secret shards,
 * compiles the Node HMAC addon and rolls up both bundles. The app's
 * `edgeKey.json` is never read for the addon. Without the CLI key the addon
 * cannot be built at all, so publishing then needs `--allow-unsigned` said out
 * loud rather than quietly shipping a CLI that cannot sign.
 */
import { spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'

import {
  CLI_PACKAGE_FILES,
  CLI_PACKAGE_META,
  CLI_SIGNER_FILE
} from '../src/cli/npmMeta'
import { NPM_LOCK_ARGS } from './buildCliRelease'
import {
  installedManifests,
  type Lockfile,
  preparedGitSources,
  shapingOverrides
} from './cliShrinkwrap'
import {
  type ApiKeyPair,
  closedRouteClaims,
  closedRouteRefusal,
  type HeadState,
  headStateOf,
  isSignedPublish,
  packedFilesFor,
  parsePublishFlags,
  preBuildRefusal,
  preparedGitRefusal,
  sharesKey,
  SIGNER_PROBE,
  stagedManifestRefusal,
  stagedSignerRefusal,
  type TreeState,
  treeStateOf
} from './util/publishArgs'

const {
  KNOWN_MISSING,
  KNOWN_UNLOADABLE
} = require('./util/knownPluginBreakage')

const ROOT = path.resolve(__dirname, '..')
const MANIFEST = path.join(ROOT, 'src/cli/generated/npmPackage.json')
// From `npmMeta.ts`, which is where the decision lives. A second spelling
// here could let the manifest and the staging directory disagree.
const SIGNER = CLI_SIGNER_FILE

const argv = process.argv.slice(2)

/**
 * Every flag, read by the module that owns the rules.
 *
 * The parsing, the `files` allowlist and the three refusals live in
 * `scripts/util/publishArgs.ts` so that they can be imported and run by a
 * test: this script does its work at module scope, so a test could otherwise
 * reach only its source text, and a regex over source passes for a reformat
 * that breaks the logic. `--with-signer` is off by default
 * and needs `edgeCliKey.json`, the CLI's own key pair, because the addon's
 * shards reconstruct the secret it carries and the runtime pad is a constant
 * in this public repository — see the note in `src/cli/npmMeta.ts`.
 */
const flags = parsePublishFlags(argv)
// Only the ones this shell still reads for itself; the rest are the
// refusals' business, and `flags` is passed to them whole.
const { dryRun, skipBuild, stageOnly, tag, withSigner } = flags

function run(command: string, args: string[], cwd = ROOT): void {
  const result = spawnSync(command, args, { cwd, stdio: 'inherit' })
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed (${result.status})`)
  }
}

/**
 * Ask git about the working tree, and say so when it could not be asked.
 *
 * A git failure must not read as a clean tree, or the dirty-tree refusal, on
 * the one action this file says cannot be undone, fails open. `treeStateOf`
 * is the mapping, where a test runs it.
 */
function readTreeState(): TreeState {
  return treeStateOf(
    spawnSync('git', ['status', '--porcelain'], { cwd: ROOT, encoding: 'utf8' })
  )
}

/**
 * HEAD, and whether a long-lived branch or a tag the remote has contains
 * it, after a fetch.
 */
function readHeadState(): HeadState {
  const fetch = spawnSync('git', ['fetch', '--quiet', '--tags', 'origin'], {
    cwd: ROOT,
    encoding: 'utf8'
  })
  return headStateOf(
    spawnSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }),
    spawnSync('git', ['branch', '-r', '--contains', 'HEAD'], {
      cwd: ROOT,
      encoding: 'utf8'
    }),
    spawnSync('git', ['tag', '--contains', 'HEAD'], {
      cwd: ROOT,
      encoding: 'utf8'
    }),
    fetch,
    spawnSync('git', ['ls-remote', '--tags', 'origin'], {
      cwd: ROOT,
      encoding: 'utf8'
    })
  )
}

// ------------------------------------------------------------ preconditions

// A publish from a dirty tree cannot be reproduced from any commit, and the
// one artifact nobody can re-derive later is the one in the registry. The
// refusals before anything is built live in `publishArgs.ts`, where a test
// can run them: each one is irreversible once npm has the tarball.
/** A key file's pair, or `undefined` when the file is absent. */
function readKeyPair(name: string): ApiKeyPair | undefined {
  const file = path.join(ROOT, name)
  if (!fs.existsSync(file)) return undefined
  const json = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<
    string,
    unknown
  >
  return {
    apiKey: typeof json.apiKey === 'string' ? json.apiKey : '',
    apiSecret: typeof json.apiSecret === 'string' ? json.apiSecret : ''
  }
}

const treeState = readTreeState()
// The addon is built from the CLI's own key pair. The app's key is read only
// to refuse a CLI key that is a copy of it.
const cliKey = readKeyPair('edgeCliKey.json')
const appKey = readKeyPair('edgeKey.json')
// Only what this phase actually judges: the tree, the key, and the flags.
// The allowlist check belongs to the manifest and is made below.
const headState = readHeadState()
const earlyRefusal = preBuildRefusal({
  flags,
  treeState,
  headState,
  hasCliKey: cliKey != null,
  cliKeyIsAppKey: cliKey != null && appKey != null && sharesKey(cliKey, appKey),
  knownBrokenPlugins: [...KNOWN_MISSING, ...KNOWN_UNLOADABLE]
})
if (earlyRefusal != null) throw new Error(earlyRefusal)

if (!skipBuild) {
  if (cliKey != null) {
    run('npm', ['run', 'build:cli:all'])
  } else {
    console.warn(
      '! edgeCliKey.json absent: building without the native signer. The ' +
        'published CLI makes unsigned info-server requests, cannot read ' +
        'gated plugin keys, and needs an `edgeApiKey` of its own before it ' +
        'will start at all.'
    )
    run('npm', ['run', 'build:cli'])
  }
}

// After the build, not before it. The manifest is generated and committed, so
// a stale one would publish the wrong dependency list — and its one real
// check reads the *built* bundles for the packages they require. Run before
// the build, it would inspect whatever `lib/` happened to hold: nothing on a
// fresh clone, or the output of an older build.
// `--require-bundles` makes an absent `lib/` a failure rather than a skip,
// which is only safe to demand here, after the build that creates it.
run('node', [
  '-r',
  'sucrase/register',
  'scripts/buildCliManifest.ts',
  '--check',
  '--require-bundles'
])

// ----------------------------------------------------------------- staging

// `files` in the generated manifest lists the unsigned set, and npm's
// `files` is an allowlist, so `--with-signer` has to add the addon to it,
// not merely copy the file into the stage: a package.json with the unsigned
// four and an `edge_api_signer.node` beside the bundles packs the four and
// drops the addon.
const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8')) as Record<
  string,
  unknown
>
manifest.files = packedFilesFor({
  withSigner,
  packageFiles: CLI_PACKAGE_FILES,
  signerFile: CLI_SIGNER_FILE
})
// The in-repo copy carries a "generated, do not edit" marker. Published
// manifests should not.
delete manifest.$comment

// Absolute, so the staged addon below is required as a file: a relative
// `--out` such as `build/cli-package` would be looked up as a package name.
const stage = path.resolve(
  stageOnly ?? fs.mkdtempSync(path.join(os.tmpdir(), 'edge-cli-publish-'))
)
fs.mkdirSync(stage, { recursive: true })

interface Staged {
  from: string
  to: string
  required: boolean
}
// Derived from the manifest's own `files`, so the staged directory and the
// allowlist npm packs by cannot name different sets.
const STAGED_FROM: Record<string, string> = {
  'edgeCli.js': 'lib/edgeCli.js',
  'edgeEngine.js': 'lib/edgeEngine.js',
  LICENSE: 'LICENSE',
  // Written from `docs/EDGE_CLI.md` further down rather than copied.
  'README.md': '',
  // Resolved by npm once the manifest is staged.
  'npm-shrinkwrap.json': '',
  [CLI_SIGNER_FILE]: `lib/${CLI_SIGNER_FILE}`
}
const files: Staged[] = (manifest.files as string[])
  .filter(to => STAGED_FROM[to] !== '')
  .map(to => ({
    from: STAGED_FROM[to],
    to,
    // The addon is the one entry whose absence is not fatal: `build:cli`
    // produces the bundles, `build:cli:native` the addon, and the
    // precondition above has already refused `--with-signer` without the
    // secret it needs.
    required: to !== CLI_SIGNER_FILE
  }))

for (const file of files) {
  const source = path.join(ROOT, file.from)
  if (!fs.existsSync(source)) {
    if (file.required) {
      throw new Error(`${file.from} is missing. Run \`npm run build:cli\`.`)
    }
    continue
  }
  fs.copyFileSync(source, path.join(stage, file.to))
}

// The bin needs the execute bit. npm infers it from the shebang on install,
// but a packed tarball that already has it behaves the same way everywhere.
fs.chmodSync(path.join(stage, 'edgeCli.js'), 0o755)

// From the manifest the tarball will carry, not from a file's presence in
// a directory `--out` may have left behind: a reused stage with a stale
// addon would make this true with no `--with-signer` at all, and suppress
// the README's unsigned warning, the one paragraph that explains why the
// installed CLI refuses to start without an `edgeApiKey`.
const packedFiles = manifest.files as string[]
const signed = isSignedPublish({
  packedFiles,
  signerFile: SIGNER,
  signerStaged: fs.existsSync(path.join(stage, SIGNER))
})

// `docs/EDGE_CLI.md` is the CLI's documentation, so it is the README rather
// than a second description written to drift from it. The header is the part
// that only makes sense once the thing has a package name.
// `--omit=peer --ignore-scripts --legacy-peer-deps`, in the generated half as
// well as in the guide below it.
// `edge-currency-accountbased` declares React Native modules as
// non-optional peers, so a plain `npm install -g` pulls React Native into a
// command-line tool — and the first code block on a registry page is the one
// a reader copies. The precondition below refuses a header that disagrees
// with the guide about this. `--ignore-scripts` because the CLI needs no
// dependency's install script (its native modules have JavaScript
// fallbacks, and this repository and the release installer install with
// scripts off), so an install runs no code from the dependency tree, but for
// a git dependency's `prepare` script, which cliShrinkwrap.ts refuses.
// `--legacy-peer-deps` because the published `npm-shrinkwrap.json` is the
// app's tree, resolved with legacy peers, which strict peer resolution
// judges invalid (`npm ci` refuses it). `npx` resolves the same
// tree, so it takes all three flags too — before the package name, which is
// where npm reads its own options rather than passing them to the command.
const INSTALL_FLAGS = '--omit=peer --ignore-scripts --legacy-peer-deps'
const guideSource = fs.readFileSync(path.join(ROOT, 'docs/EDGE_CLI.md'), 'utf8')
// While the guide says the npm route is closed, as in the package a GitHub
// release is made from, the header offers no npm command, which would fail.
const npmRouteClosed = closedRouteClaims(guideSource).length > 0
const header = [
  `# ${CLI_PACKAGE_META.name}`,
  '',
  CLI_PACKAGE_META.description,
  '',
  ...(npmRouteClosed
    ? [
        'Install it with the `install.sh` of a ' +
          '[CLI release](https://github.com/EdgeApp/edge-react-gui/releases?q=cli-v), ' +
          'as the guide below says. It is not on npm.'
      ]
    : [
        '```sh',
        `npm install -g ${CLI_PACKAGE_META.name} ${INSTALL_FLAGS}`,
        `${CLI_PACKAGE_META.binName} --help`,
        '```'
      ]),
  '',
  'Commands are listed by `' +
    CLI_PACKAGE_META.binName +
    ' help`, and `' +
    CLI_PACKAGE_META.binName +
    ' help <command>` explains one: that is the installed reference. ' +
    'The HTML reference the guide below links to is a generated file, and ' +
    'GitHub shows it as source.',
  '',
  ...(npmRouteClosed
    ? []
    : [
        'Or without installing:',
        '',
        '```sh',
        `npx ${INSTALL_FLAGS} ${CLI_PACKAGE_META.name} --help`,
        '```',
        ''
      ]),
  signed
    ? ''
    : 'This build carries no native HMAC signer, so it makes unsigned ' +
      'info-server requests and cannot read gated plugin keys. It needs an ' +
      '`edgeApiKey` of its own — in `./keys.json`, in ' +
      '`~/.edge-cli/keys.json`, or passed with `-k` — or the engine refuses ' +
      'to start. `--fake` needs none.\n',
  '---',
  ''
].join('\n')
/**
 * The guide, with its links rewritten for a registry page.
 *
 * npm resolves a README's relative links against `repository.url` plus
 * `repository.directory`, which is `src/cli`, so `](./api/dist/index.html)`
 * would point at `tree/HEAD/src/cli/api/dist/index.html`, which does not
 * exist, and the installed package ships none of those files either. The
 * first of them is the document's own pointer at the generated reference.
 *
 * Pinned to the commit being published, not to `master`: the docs are not
 * on `master` until a release reaches it, and afterwards `master` is a
 * different version from the one installed. The tree is clean (or the
 * operator said otherwise), so HEAD is what the tarball was built from; and
 * `preBuildRefusal` stopped before the build unless HEAD is on a remote
 * branch, because GitHub serves `blob/<sha>` only for a commit it has.
 */
if (headState.kind === 'unknown') throw new Error(headState.reason)
const GITHUB_DOCS = `https://github.com/EdgeApp/edge-react-gui/blob/${headState.sha}/docs/`
const guide = guideSource.replace(/\]\(\.\//g, `](${GITHUB_DOCS}`)

// Two preconditions over the text about to be staged, beside the dirty-tree
// and unsigned-build checks above.
//
// The links, because the rewrite above is one pass over prose and a new link
// spelled `](../x)` or `](docs/x)` would slip past it.
const leftoverLinks = [...guide.matchAll(/\]\((\.\.?\/|docs\/)[^)]*\)/g)]
if (leftoverLinks.length > 0) {
  throw new Error(
    'The staged README still has repository-relative links, which are dead ' +
      `on the registry page: ${leftoverLinks
        .map(m => m[0])
        .join(', ')}. Make them absolute in docs/EDGE_CLI.md.`
  )
}

// And the claim, because the README is the registry page: a guide saying the
// package is not published would sit a few lines under a header telling the
// reader to `npm install -g` it. What the guide says of the closed npm route
// picks the header above, and closedRouteRefusal below judges it, on a real
// publish only.
const DENIALS = [
  'not yet',
  'Until a package is published',
  'it is not an npm package name'
]
// The install line the header writes, once the route is open, has to be the
// one the guide endorses, or the registry page's first code block is one the
// document then calls wrong.
const guideInstall = `npm install -g ${CLI_PACKAGE_META.name} ${INSTALL_FLAGS}`
if (!guide.includes(guideInstall)) {
  throw new Error(
    `The guide does not contain the install line the header writes ` +
      `("${guideInstall}"), so the staged README would contradict itself ` +
      'about installing. Make docs/EDGE_CLI.md and INSTALL_FLAGS agree.'
  )
}

const denial = DENIALS.find(text => guide.includes(text))
if (denial != null) {
  throw new Error(
    `The staged README says the package is not published ("${denial}"), ` +
      'which is the first thing a registry reader is there to find out. ' +
      'Fix docs/EDGE_CLI.md.'
  )
}

fs.writeFileSync(path.join(stage, 'README.md'), header + guide)

// Last check before the stage is final: `--with-signer` is the publish path
// the CLI is meant to use once it has a key pair of its own, and its failure
// is silent: the addon in the directory but absent from the tarball, and the
// report saying "included". `files` is npm's allowlist, so this is the one
// assertion that distinguishes the two.
const stageRefusal = stagedManifestRefusal({
  flags,
  packedFiles: manifest.files as string[],
  signerFile: CLI_SIGNER_FILE
})
if (stageRefusal != null) throw new Error(stageRefusal)

// And the addon in the stage has to sign with the CLI's key, whatever
// produced it: `--no-build` stages what `lib/` already holds.
if (withSigner && cliKey != null) {
  let staged: { apiKey: string; signature: string } | { error: string }
  try {
    // A native addon, loaded from the stage so the check reads the very
    // file npm will pack.

    const addon = require(path.join(stage, CLI_SIGNER_FILE)) as {
      signMessage: (message: string) => { apiKey: string; signature: string }
    }
    staged = addon.signMessage(SIGNER_PROBE)
  } catch (error: unknown) {
    staged = { error: error instanceof Error ? error.message : String(error) }
  }
  const signerRefusal = stagedSignerRefusal({
    cliKey,
    staged,
    signerFile: CLI_SIGNER_FILE
  })
  if (signerRefusal != null) throw new Error(signerRefusal)
}

fs.writeFileSync(
  path.join(stage, 'package.json'),
  JSON.stringify(manifest, null, 2) + '\n'
)

// The dependency tree, published as npm-shrinkwrap.json, which npm 10 and 11
// honor in a published package (a package-lock.json they ignore): their
// `npm install -g` and `npx` then install this tree, and the release tarballs
// built from this stage install it too, with the npm they carry. Only the
// release's install.sh keeps that npm from also installing the dev tree of a
// git source it prepares, so a real publish with one is refused below. npm 12
// ignores a published package's shrinkwrap and refuses git dependencies by
// default, so opening the npm route takes more than that. The tree is the
// app's: resolved from the app's package-lock.json and overrides, never the
// registry's newest in range, then checked entry by entry against that lock
// (scripts/cliShrinkwrap.ts), which refuses anything the app's tests did not
// run on. That script ends by trying the release installer's `npm ci` on the
// stage as a dry run, with the version of npm the release carries, so it runs
// last: nothing may change the stage between it and the packing.
const APP_LOCK = path.join(ROOT, 'package-lock.json')
for (const name of ['npm-shrinkwrap.json', 'package-lock.json'])
  fs.rmSync(path.join(stage, name), { force: true })
fs.copyFileSync(APP_LOCK, path.join(stage, 'package-lock.json'))
const appOverrides: Record<string, unknown> =
  JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
    .overrides ?? {}
const writeManifest = (): void => {
  fs.writeFileSync(
    path.join(stage, 'package.json'),
    JSON.stringify(manifest, null, 2) + '\n'
  )
}
manifest.overrides = appOverrides
writeManifest()
console.log("\nResolving the app's dependency tree into npm-shrinkwrap.json")
run('npm', NPM_LOCK_ARGS, stage)
fs.renameSync(
  path.join(stage, 'package-lock.json'),
  path.join(stage, 'npm-shrinkwrap.json')
)
// Only the overrides that shape this tree stay in the published manifest.
const shaping = shapingOverrides(
  appOverrides,
  JSON.parse(fs.readFileSync(path.join(stage, 'npm-shrinkwrap.json'), 'utf8'))
)
if (Object.keys(shaping).length > 0) manifest.overrides = shaping
else delete manifest.overrides
writeManifest()
run(
  'node',
  ['-r', 'sucrase/register', 'scripts/cliShrinkwrap.ts', stage, APP_LOCK],
  ROOT
)

// ----------------------------------------------------------------- report

const staged = fs.readdirSync(stage).sort()
console.log(`\nStaged ${manifest.name as string}@${manifest.version as string}`)
console.log(`  ${stage}`)
let total = 0
for (const name of staged) {
  const size = fs.statSync(path.join(stage, name)).size
  total += size
  console.log(`  ${(size / 1024).toFixed(0).padStart(7)} KB  ${name}`)
}
console.log(`  ${(total / 1024).toFixed(0).padStart(7)} KB  total (unpacked)`)
console.log(
  `  native signer: ${
    signed ? `included (${process.platform}-${process.arch})` : 'ABSENT'
  }`
)

if (stageOnly != null) {
  console.log('\n--out given, so stopping before publish.')
  process.exit(0)
}

// ---------------------------------------------------------------- publish

const readLock = (file: string): Lockfile =>
  JSON.parse(fs.readFileSync(file, 'utf8'))
const preparedRefusal = preparedGitRefusal({
  flags,
  prepared: preparedGitSources(
    readLock(APP_LOCK),
    readLock(path.join(stage, 'npm-shrinkwrap.json')),
    installedManifests(APP_LOCK)
  )
})
if (preparedRefusal != null) throw new Error(preparedRefusal)
// After it, so a publish the tree forbids is not answered with "fix the guide".
const guideRefusal = closedRouteRefusal({ flags, guide })
if (guideRefusal != null) throw new Error(guideRefusal)

const publishArgs = ['publish']
// A scoped package is restricted unless this says otherwise, and the first
// publish is the one that decides.
publishArgs.push('--access', 'public')
if (tag != null) publishArgs.push('--tag', tag)
if (dryRun) publishArgs.push('--dry-run')
console.log(`\n$ npm ${publishArgs.join(' ')}\n`)
run('npm', publishArgs, stage)

if (dryRun) {
  console.log('\nDry run: nothing was published.')
} else {
  console.log(
    `\nPublished ${manifest.name as string}@${manifest.version as string}.`
  )
}
