/**
 * The decisions `publishCli.ts` makes before it builds or publishes anything.
 *
 * Separate from that script because it does its work at module scope and so
 * cannot be imported, and these decisions are worth a test that runs the
 * code rather than one that matches the script's text. `--out` with the
 * value left off must not fall through to `npm publish --access public`,
 * which the script documents as irreversible: npm will not replace a
 * version, so a mis-fired publish burns the app's current version number.
 *
 * Pure: no filesystem, no `process.argv`, no spawning. The script stays the
 * shell that reads argv, touches the disk and runs npm.
 */
import { createHmac } from 'crypto'

/** What the flags asked for. */
interface PublishFlags {
  dryRun: boolean
  stageOnly: string | undefined
  allowUnsigned: boolean
  withSigner: boolean
  allowDirty: boolean
  allowBrokenPlugins: boolean
  allowUnpushed: boolean
  skipBuild: boolean
  tag: string | undefined
}

/**
 * A flag's value, or a stop.
 *
 * A missing value throws rather than answering `undefined` or the next
 * flag. As plain `argv[i + 1]`, `npm run publish:cli -- --out` with the path
 * left off would make the `if (stageOnly != null)` gate false and fall
 * through to `npm publish --access public`, so the flag a reader reaches for
 * to *avoid* publishing would be the one whose typo publishes, while
 * `--out --dry-run` would stage into a directory literally named
 * `--dry-run` and stop.
 */
export function flagValue(argv: string[], flag: string): string | undefined {
  const i = argv.indexOf(flag)
  if (i === -1) return undefined
  const value = argv[i + 1]
  if (value == null || value.startsWith('--')) {
    throw new Error(
      `${flag} needs a value. Nothing has been built or published.`
    )
  }
  return value
}

/** Every flag the publish script takes, read in one pass. */
export function parsePublishFlags(argv: string[]): PublishFlags {
  const has = (flag: string): boolean => argv.includes(flag)
  return {
    dryRun: has('--dry-run'),
    stageOnly: flagValue(argv, '--out'),
    allowUnsigned: has('--allow-unsigned'),
    withSigner: has('--with-signer'),
    allowDirty: has('--allow-dirty'),
    allowBrokenPlugins: has('--allow-broken-plugins'),
    allowUnpushed: has('--allow-unpushed'),
    skipBuild: has('--no-build'),
    tag: flagValue(argv, '--tag')
  }
}

/**
 * The `files` allowlist the published manifest should carry.
 *
 * npm's `files` is an allowlist, so `--with-signer` has to add the addon to
 * it and not merely copy the file into the stage: a package.json with the
 * unsigned four and an `edge_api_signer.node` beside the bundles packs the
 * four and drops the addon, publishing a tarball that cannot sign.
 */
export function packedFilesFor(opts: {
  withSigner: boolean
  packageFiles: readonly string[]
  signerFile: string
}): string[] {
  const { withSigner, packageFiles, signerFile } = opts
  return withSigner ? [...packageFiles, signerFile] : [...packageFiles]
}

/**
 * Whether the tarball that will be published can sign.
 *
 * Read off the manifest that will be published *and* the staged directory,
 * because either alone lies in one direction: the manifest alone says
 * "signed" for an addon npm will pack but that was never built, and the
 * directory alone says "signed" for an addon a reused `--out` left behind,
 * which would suppress the README's unsigned warning with no
 * `--with-signer` given at all.
 */
export function isSignedPublish(opts: {
  packedFiles: readonly string[]
  signerFile: string
  signerStaged: boolean
}): boolean {
  const { packedFiles, signerFile, signerStaged } = opts
  return packedFiles.includes(signerFile) && signerStaged
}

/**
 * What `git status` established about the working tree.
 *
 * Three states, because "could not ask git" is not "clean", and this is the
 * guard on the one action the script says cannot be undone, since npm will
 * not replace a version. A CI container where git reports "detected dubious
 * ownership in repository" (exit 128), an extracted source tarball with no
 * `.git`, and git missing from `PATH` are all `unknown`, never a clean tree
 * to publish.
 */
export type TreeState =
  | { kind: 'clean' }
  | { kind: 'dirty' }
  | { kind: 'unknown'; reason: string }

/**
 * What one `git status --porcelain` run says about the tree.
 *
 * Here rather than in the script, so a test can run the mapping, in which
 * no failure reads as clean: a spawn that never started, a non-zero exit,
 * and the two answers that count.
 */
export function treeStateOf(result: {
  error?: Error
  status: number | null
  stdout?: string | null
  stderr?: string | null
}): TreeState {
  if (result.error != null) {
    return {
      kind: 'unknown',
      reason: `git could not be run (${result.error.message})`
    }
  }
  if (result.status !== 0) {
    const stderr = (result.stderr ?? '').trim()
    return {
      kind: 'unknown',
      reason: `git status exited ${String(result.status)}${
        stderr === '' ? '' : `: ${stderr}`
      }`
    }
  }
  return (result.stdout ?? '').trim() === ''
    ? { kind: 'clean' }
    : { kind: 'dirty' }
}

/**
 * The commit being published, and whether GitHub can show it.
 *
 * The README's links into this repository are pinned to this commit, so a
 * commit that is not on any remote bakes 404s into a registry page npm
 * will not let anyone replace.
 */
export type HeadState =
  | { kind: 'pushed'; sha: string }
  | { kind: 'unpushed'; sha: string }
  /** HEAD was read, but the remote refs could not be refreshed. */
  | { kind: 'unverified'; sha: string; reason: string }
  | { kind: 'unknown'; reason: string }

/**
 * The remote branches a published commit may be pinned to.
 *
 * Long-lived ones only. A feature branch is rebased and force-pushed as a
 * matter of course, so a commit only it contains is gone from every branch
 * after the next force-push, and the registry page's links with it — and
 * npm will not let that page be replaced without a new version.
 */
const LONG_LIVED_BRANCHES = /^origin\/(develop|master|staging)$/

/**
 * What `git fetch`, `git rev-parse HEAD`, `git branch -r --contains HEAD`,
 * `git tag --contains HEAD` and `git ls-remote --tags origin` say.
 *
 * Pure, like `treeStateOf`, so the answers that matter — no HEAD at all, a
 * HEAD only a feature branch contains, refs that could not be refreshed —
 * can be run by a test. Pushed means a long-lived branch, or a tag the
 * remote has, contains HEAD, after a fetch: without the fetch a
 * remote-tracking ref still contains a commit GitHub dropped when the
 * branch was force-pushed or deleted, and a tag only this clone has names a
 * commit GitHub may never have seen. A fetch or remote listing that fails is
 * `unverified`.
 */
export function headStateOf(
  revParse: {
    error?: Error
    status: number | null
    stdout?: string | null
  },
  remoteBranches: { status: number | null; stdout?: string | null },
  tags: { status: number | null; stdout?: string | null } = {
    status: 0,
    stdout: ''
  },
  fetch: { error?: Error; status: number | null } = { status: 0 },
  remoteTags: { status: number | null; stdout?: string | null } = {
    status: 0,
    stdout: ''
  }
): HeadState {
  const sha = (revParse.stdout ?? '').trim()
  if (
    revParse.error != null ||
    revParse.status !== 0 ||
    !/^[0-9a-f]{40}$/.test(sha)
  ) {
    return {
      kind: 'unknown',
      reason:
        revParse.error != null
          ? `git could not be run (${revParse.error.message})`
          : `git rev-parse HEAD exited ${String(revParse.status)}`
    }
  }
  if (fetch.error != null || fetch.status !== 0) {
    return {
      kind: 'unverified',
      sha,
      reason:
        fetch.error != null
          ? `git fetch could not be run (${fetch.error.message})`
          : `git fetch exited ${String(fetch.status)}`
    }
  }
  // The remote's tag list is part of the answer: read as "no tags" on a
  // failure, it would refuse a tagged release as unpushed for the wrong
  // reason.
  if (remoteTags.status !== 0) {
    return {
      kind: 'unverified',
      sha,
      reason: `git ls-remote --tags exited ${String(remoteTags.status)}`
    }
  }
  const lines = (result: {
    status: number | null
    stdout?: string | null
  }): string[] =>
    result.status === 0
      ? (result.stdout ?? '')
          .split('\n')
          .map(line => line.replace(/^\*?\s*/, '').trim())
          .filter(line => line !== '' && !line.includes(' -> '))
      : []
  const onLongLived = lines(remoteBranches).some(ref =>
    LONG_LIVED_BRANCHES.test(ref)
  )
  // Only tags the remote has: `git tag --contains` lists local ones too,
  // and a release tagged here and not yet pushed is a commit GitHub lacks.
  const onRemote = new Set(
    lines(remoteTags)
      .map(line => /\trefs\/tags\/(.+?)(\^\{\})?$/.exec(line)?.[1])
      .filter((name): name is string => name != null)
  )
  const tagged = lines(tags).some(tag => onRemote.has(tag))
  return onLongLived || tagged
    ? { kind: 'pushed', sha }
    : { kind: 'unpushed', sha }
}

/**
 * Why a publish must stop before anything is built.
 *
 * Separate from the staged checks below, because the refusals fall into
 * phases: each call passes only the facts its phase has, rather than
 * placeholder inputs that keep a check from firing before its phase or
 * firing twice.
 *
 * Refusals rather than reports afterwards, because each of them is
 * irreversible once npm has the tarball.
 */
export function preBuildRefusal(opts: {
  flags: PublishFlags
  treeState: TreeState
  headState: HeadState
  /** `edgeCliKey.json`, the CLI's own key pair, is present. */
  hasCliKey: boolean
  /** That pair shares its apiKey or apiSecret with the app's `edgeKey.json`. */
  cliKeyIsAppKey: boolean
  /** `knownPluginBreakage.js`'s two lists, joined. */
  knownBrokenPlugins: readonly string[]
}): string | undefined {
  const {
    flags,
    treeState,
    headState,
    hasCliKey,
    cliKeyIsAppKey,
    knownBrokenPlugins
  } = opts

  // A version is published once, and the CLI moves in lockstep with the
  // app, so publishing while every EVM chain cannot create or load a wallet
  // burns the version number until the next app bump. The breakage is in a
  // dependency this repository cannot patch, but it can decline to ship it.
  if (knownBrokenPlugins.length > 0 && !flags.allowBrokenPlugins) {
    return (
      `${knownBrokenPlugins.length} plugin breakages are known in the ` +
      'bundled plugin packages (scripts/util/knownPluginBreakage.js), so ' +
      'the published CLI could not carry those chains: ' +
      `${knownBrokenPlugins.join('; ')}. Release and bump the fixed ` +
      'dependency first, or pass --allow-broken-plugins if publishing ' +
      'without them is deliberate.'
    )
  }

  if (treeState.kind === 'dirty' && !flags.allowDirty) {
    return (
      'The working tree has uncommitted changes. Commit them, or pass ' +
      '--allow-dirty if this is deliberate.'
    )
  }

  // Its own refusal, naming what git said, and with no override: the
  // README's links are pinned to HEAD, so a publish git cannot describe
  // cannot be given working links either. Every case that reaches this (no
  // git, no `.git`, "dubious ownership") fails to read HEAD too, so an
  // override would only move the failure past a full build.
  if (treeState.kind === 'unknown') {
    return (
      `Could not determine whether the working tree is clean: ${treeState.reason}. ` +
      'The registry copy has to be re-derivable from a commit, and the ' +
      'README links are pinned to it, so this stops rather than assuming. ' +
      'Fix git and run it again.'
    )
  }

  if (headState.kind === 'unknown') {
    return (
      `Could not read HEAD: ${headState.reason}. The README links are ` +
      'pinned to the commit being published. Fix git and run it again.'
    )
  }
  if (headState.kind === 'unverified' && !flags.allowUnpushed) {
    return (
      `Could not refresh or list the remote refs (${headState.reason}), so whether ` +
      `GitHub has HEAD (${headState.sha.slice(0, 9)}) is unknown, and the ` +
      "README's links point at it. Fix the fetch, or pass " +
      '--allow-unpushed if the links may break.'
    )
  }

  // Pushed before published: GitHub serves `blob/<sha>/…` only for a commit
  // it has, and a release commit made locally and pushed afterwards is the
  // ordinary order — which would publish a page of dead links.
  if (headState.kind === 'unpushed' && !flags.allowUnpushed) {
    return (
      `HEAD (${headState.sha.slice(0, 9)}) is on no long-lived remote ` +
      'branch (develop, master, staging) and no tag, and the README’s links ' +
      'point at it on GitHub. A feature branch does not count: its next ' +
      'force-push drops the commit. Publish from a merged commit, or pass ' +
      '--allow-unpushed if the links may break.'
    )
  }

  // The addon's shards reconstruct the secret it was built from, and the
  // runtime pad is a constant in this public repository, so a public tarball
  // hands that secret to anyone with `npm pack` and `strings`. It is built
  // from `edgeCliKey.json` alone, and never from the app's `edgeKey.json`.
  if (flags.withSigner && !hasCliKey) {
    return (
      'Refusing to publish the HMAC addon without edgeCliKey.json. The addon ' +
      'is built from that file alone, a key pair issued for the CLI: its ' +
      'shards reconstruct the secret it carries, and the runtime pad ' +
      '(NODE_API_SIGNER_BUNDLE_ID) is a constant in this public repository, ' +
      'so a public tarball exposes that secret to `npm pack` plus `strings`. ' +
      "Put the CLI's key pair in edgeCliKey.json, or publish without the " +
      'addon, which is the default.'
    )
  }

  if (flags.withSigner && cliKeyIsAppKey) {
    return (
      'Refusing to publish the HMAC addon: edgeCliKey.json holds the apiKey ' +
      'or apiSecret in edgeKey.json, the key the iOS and Android release ' +
      'builds sign with. The CLI needs a key pair of its own.'
    )
  }

  if (!flags.skipBuild && !hasCliKey && !flags.allowUnsigned) {
    return (
      'edgeCliKey.json is absent, so the Node HMAC addon cannot be built and ' +
      "the published CLI could not sign info-server requests. Put the CLI's " +
      'key pair in edgeCliKey.json, or pass --allow-unsigned to publish ' +
      'without it.'
    )
  }

  return undefined
}

/**
 * Why a publish must stop once the manifest that will be published is known.
 *
 * The last check before the stage is final. A `--with-signer` addon can be
 * in the directory and absent from the tarball, silently, and `files` is
 * npm's allowlist, so this is the one assertion that distinguishes the two.
 */
export function stagedManifestRefusal(opts: {
  flags: PublishFlags
  packedFiles: readonly string[]
  signerFile: string
}): string | undefined {
  const { flags, packedFiles, signerFile } = opts

  if (flags.withSigner && !packedFiles.includes(signerFile)) {
    return (
      `--with-signer was given but ${signerFile} is not in the manifest's ` +
      '`files`, so npm would pack a tarball without it and the package ' +
      'would be published as signed. Nothing has been published.'
    )
  }

  return undefined
}

/**
 * Why a publish to npm must stop once the shrinkwrap is final: it holds a git
 * source npm 10 and 11 prepare, by installing that package's own dev tree. No
 * lockfile pins that tree, every install from npm would fetch it, and an
 * install fails when any of it does. Only install.sh can tell them not to, so
 * a stage or a dry run, which put nothing on npm, are not refused.
 *
 * Passing this does not open the route to npm 12, which ignores a published
 * package's shrinkwrap and refuses git dependencies by default.
 */
export function preparedGitRefusal(opts: {
  flags: PublishFlags
  /** From `preparedGitSources` in scripts/cliShrinkwrap.ts. */
  prepared: readonly string[]
}): string | undefined {
  const { flags, prepared } = opts
  if (flags.dryRun || flags.stageOnly != null || prepared.length === 0) return
  return (
    'Refusing to publish to npm: npm-shrinkwrap.json holds git sources that ' +
    '`npm install -g` and `npx` of npm 10 and 11 would prepare, by ' +
    'installing the development dependencies of each, which nothing pins: ' +
    `${prepared.join(', ')}. ` +
    "The GitHub release's install.sh prevents that, and npm offers a " +
    'package no way to. Nothing has been published.'
  )
}

/**
 * Whether the CLI can be installed from npm. While it cannot, publish:cli
 * publishes nothing there, and the README offers the GitHub release instead.
 *
 * To open the route, set this and rewrite what says it is closed: the
 * passages of docs/EDGE_CLI.md that `closedRouteClaims` finds, which a test
 * holds to this, and in scripts/installCli.sh its header and its message to a
 * machine no release has a tarball for. The case of publishFlags.test.ts that
 * runs publish:cli against a closed route goes then.
 */
export const NPM_ROUTE_OPEN: boolean = false

/** What the guide may say of a CLI that cannot be installed from npm. */
const CLOSED_ROUTE_CLAIMS = [
  'not open yet',
  'once that route opens',
  'refuses to publish to npm',
  'Until it opens',
  'not yet',
  'Until a package is published',
  'it is not an npm package name'
]

/** The claims the guide makes that the CLI cannot be installed from npm. */
export function closedRouteClaims(guide: string): string[] {
  // The guide wraps its lines, so a claim can run over the end of one.
  const text = guide.replace(/\s+/g, ' ')
  return CLOSED_ROUTE_CLAIMS.filter(claim => text.includes(claim))
}

/**
 * Why a publish to npm must stop before anything is built: the route is
 * closed. A stage and a dry run put nothing on npm, and the GitHub release is
 * made from a stage.
 */
export function closedRouteRefusal(opts: {
  flags: PublishFlags
  npmRouteOpen: boolean
}): string | undefined {
  const { flags, npmRouteOpen } = opts
  if (npmRouteOpen || flags.dryRun || flags.stageOnly != null) return
  return (
    'Refusing to publish to npm: the CLI is released on GitHub only, until ' +
    'npm can install its git dependencies as the release does (see ' +
    'NPM_ROUTE_OPEN in scripts/util/publishArgs.ts, and "Releases on GitHub" ' +
    'in docs/EDGE_CLI.md). `--out <dir>` stages the package. Nothing has ' +
    'been built or published.'
  )
}

/**
 * npm's options in the install commands the README's header writes. The guide
 * has to give the same ones, which publish:cli checks.
 *
 * `--omit=peer`: `edge-currency-accountbased` declares React Native modules as
 * non-optional peers, so a plain `npm install -g` pulls React Native into a
 * command-line tool, and the first code block on a registry page is the one a
 * reader copies. `--ignore-scripts`: the CLI needs no dependency's install
 * script (its native modules have JavaScript fallbacks, and this repository
 * and the release installer install with scripts off), so an install runs no
 * code from the dependency tree, but for a git dependency's `prepare` script,
 * which cliShrinkwrap.ts refuses. `--legacy-peer-deps`: the published
 * `npm-shrinkwrap.json` is the app's tree, resolved with legacy peers, which
 * strict peer resolution judges invalid (`npm ci` refuses it).
 */
export const INSTALL_FLAGS = '--omit=peer --ignore-scripts --legacy-peer-deps'

/**
 * The part of the README above the guide, which only makes sense once the
 * thing has a package name. While the npm route is closed, as in the package
 * a GitHub release is made from, it offers no npm command, which would fail.
 */
export function readmeHeader(opts: {
  meta: { name: string; description: string; binName: string }
  npmRouteOpen: boolean
  /** Whether the package carries the native signer. */
  signed: boolean
}): string {
  const { meta, npmRouteOpen, signed } = opts
  const install = npmRouteOpen
    ? [
        '```sh',
        `npm install -g ${meta.name} ${INSTALL_FLAGS}`,
        `${meta.binName} --help`,
        '```'
      ]
    : [
        'Install it with the `install.sh` of a ' +
          '[CLI release](https://github.com/EdgeApp/edge-react-gui/releases?q=cli-v), ' +
          'as the guide below says. It is not on npm.'
      ]
  // `npx` resolves the same tree, so it takes the same flags, before the
  // package name, which is where npm reads its own options rather than
  // passing them to the command.
  const npx = npmRouteOpen
    ? [
        'Or without installing:',
        '',
        '```sh',
        `npx ${INSTALL_FLAGS} ${meta.name} --help`,
        '```',
        ''
      ]
    : []
  return [
    `# ${meta.name}`,
    '',
    meta.description,
    '',
    ...install,
    '',
    `Commands are listed by \`${meta.binName} help\`, and ` +
      `\`${meta.binName} help <command>\` explains one: that is the ` +
      'installed reference. The HTML reference the guide below links to is a ' +
      'generated file, and GitHub shows it as source.',
    '',
    ...npx,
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
}

/** An `apiKey` / `apiSecret` pair, as the key files hold it. */
export interface ApiKeyPair {
  apiKey: string
  apiSecret: string
}

/**
 * Whether two key pairs share an apiKey or an apiSecret.
 *
 * Either one is enough: the same apiKey presents as the app, and the same
 * apiSecret is the app's secret whatever id it travels under.
 */
export function sharesKey(a: ApiKeyPair, b: ApiKeyPair): boolean {
  const secret = (hex: string): string => hex.replace(/^0x/i, '').toLowerCase()
  return (
    (a.apiKey !== '' && a.apiKey === b.apiKey) ||
    (a.apiSecret !== '' && secret(a.apiSecret) === secret(b.apiSecret))
  )
}

/** What a signed publish asks the staged addon to sign. */
export const SIGNER_PROBE = 'GET\n/v1/infoRollup/edge-cli-publish-probe\n'

/**
 * Why a signed publish must stop once the addon is staged: it has to sign
 * with `edgeCliKey.json`'s key.
 *
 * The build makes the addon from that file alone, but `--no-build` stages
 * whatever `lib/` holds, which can be an addon built from some other secret.
 * Signing a probe with the staged binary and comparing the answer to an HMAC
 * of the CLI key reads what the addon carries rather than how it was made.
 */
export function stagedSignerRefusal(opts: {
  cliKey: ApiKeyPair
  /** The staged addon's answer to `SIGNER_PROBE`, or why it gave none. */
  staged: { apiKey: string; signature: string } | { error: string }
  signerFile: string
}): string | undefined {
  const { cliKey, staged, signerFile } = opts
  if ('error' in staged) {
    return (
      `The staged ${signerFile} could not sign: ${staged.error}. Nothing ` +
      'has been published.'
    )
  }
  const secret = Buffer.from(cliKey.apiSecret.replace(/^0x/i, ''), 'hex')
  const expected = createHmac('sha256', secret)
    .update(SIGNER_PROBE, 'utf8')
    .digest('base64')
  if (staged.apiKey !== cliKey.apiKey || staged.signature !== expected) {
    return (
      `The staged ${signerFile} does not sign with edgeCliKey.json's key, ` +
      'so it carries some other secret. Rebuild it with ' +
      '`npm run build:cli:all`, without --no-build, and publish again. ' +
      'Nothing has been published.'
    )
  }
  return undefined
}
