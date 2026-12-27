// The local pack: the Masonfile's pack steps run by the runner itself in a
// module-cache worktree, uploaded to the Edge dev Space with DEV_SPACE, which
// the runner reads from Mason with the tester key (testingSecrets.ts). A
// native module packs only on a provisioned Mac.

import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'

import { coerce, satisfies } from 'semver'

import type { RunnerConfig } from '../../config'
import { Blocked, HarnessFault } from '../../errors'
import type { Exec } from '../../exec'
import type { SpacesClient } from '../../spaces'
import type { Space } from '../../testingSecrets'
import {
  type CacheContext,
  claim,
  discardWorktree,
  ownLook,
  worktree
} from '../cache'
import { newRunId } from '../compositions'
import type { PackRecord, PlannedModule } from './packs'
import {
  applyPins,
  installCommands,
  integrity,
  refuseYarnPins,
  tarballName,
  withPath
} from './tarball'

export interface LocalPackContext {
  cache: CacheContext
  exec: Exec
  /** The runner's own environment, which every command inherits. */
  env: NodeJS.ProcessEnv
  platform: NodeJS.Platform
  /** The dev Space's public address. */
  devSpace: RunnerConfig['devSpace']
  /** The dev Space's key, bucket and region (DEV_SPACE); blocks when Mason has none. */
  devKey: () => Promise<Space>
  /** An S3 client for a Space. */
  s3For: (space: Space) => SpacesClient
  fetchFn: typeof fetch
  say: (line: string) => void
  now: () => Date
  /**
   * The build branch's `<run4>` (four base58 characters, tests pin it; not
   * the runner's own run id), which ends the branch's name and labels the
   * worktrees this run packs in, so two runs never share one; a fresh one
   * when not given.
   */
  run4?: () => string
}

/** Where `npm pack` leaves the tarball, inside the worktree. */
export const PACK_DIR = '.e2e-pack'

/**
 * How long a local pack's steps (its install, build, command checks and
 * `npm pack`) may run in all: each step is given what is left, and is
 * killed past it. The tarball's claim names the moment this runs out.
 */
export const LOCAL_PACK_TIMEOUT_MS = 60 * 60 * 1000

/**
 * How long a run waits for another run on this machine packing one
 * tarball, or, while that run lives, past the moment its claim names for
 * its steps' end (LOCAL_PACK_TIMEOUT_MS from the claim): its looks at the
 * dev Space, its worktree and its upload come within this.
 */
export const PACK_CLAIM_WAIT_MS = 60 * 60 * 1000

const recipeOf = (
  m: PlannedModule
): NonNullable<PlannedModule['spec']['pack']> => {
  if (m.spec.pack == null)
    throw new HarnessFault(`modules.json has no pack recipe for ${m.module}`)
  return m.spec.pack
}

/**
 * The checks before any work, for a local pack the pack cache misses: the
 * dev Space's key (DEV_SPACE), no pins into a yarn library, and for a native
 * module a Mac with the tools, the Xcode and the Android SDK packages its
 * Masonfile names, which a builder gets from Mason.
 */
export async function checkLocalPack(
  ctx: LocalPackContext,
  m: PlannedModule
): Promise<void> {
  await ctx.devKey()
  const recipe = recipeOf(m)
  try {
    refuseYarnPins(recipe.installer, m.pins)
  } catch (error) {
    throw new Blocked(
      `${m.module}@${m.ref} cannot be packed: ${(error as Error).message}`
    )
  }
  if (!recipe.native) return
  const message = `${m.module}@${
    m.ref
  } has no Mason pack workflow; rebase onto ${String(
    m.spec.packBranch
  )} or run on a Mac`
  if (ctx.platform !== 'darwin') throw new Blocked(message)
  const missing: string[] = []
  if ((ctx.env.ANDROID_HOME ?? '') === '') missing.push('ANDROID_HOME')
  for (const command of recipe.requires ?? []) {
    const found = await ctx.exec('sh', ['-c', `command -v ${command}`], {
      env: ctx.env
    })
    if (found.code !== 0) missing.push(command)
  }
  if (missing.length === 0) {
    if (recipe.xcode != null) {
      const answer = await ctx.exec('xcodebuild', ['-version'], {
        env: ctx.env
      })
      const version = /^Xcode (\S+)/m.exec(answer.stdout)?.[1]
      const found = version == null ? null : coerce(version)
      if (found == null || !satisfies(found, recipe.xcode))
        missing.push(`Xcode ${recipe.xcode} (it has ${version ?? 'none'})`)
    }
    for (const name of recipe.android ?? []) {
      const dir = join(ctx.env.ANDROID_HOME ?? '', ...name.split(';'))
      const found = await ctx.exec('sh', ['-c', `test -d "${dir}"`], {
        env: ctx.env
      })
      if (found.code !== 0) missing.push(`the Android SDK's ${name}`)
    }
  }
  if (missing.length > 0)
    throw new Blocked(`${message} (this Mac lacks ${missing.join(', ')})`)
}

/** GETs the served tarball, answering its integrity. */
async function servedIntegrity(
  ctx: LocalPackContext,
  url: string
): Promise<string> {
  const response = await ctx.fetchFn(url)
  if (response.status !== 200)
    throw new HarnessFault(`GET ${url} answered ${response.status}`)
  return integrity(new Uint8Array(await response.arrayBuffer()))
}

/**
 * Packs one branch module locally, answering its pack record. The tarball's
 * claim (`<cache>/claims/pack-<tarball>/`) is held from the first look at
 * the dev Space through the upload, so runs on one machine that need one
 * tarball (two compositions sharing a module at one commit and pins) pack
 * it once: the others wait, then find it on the dev Space. Its steps run
 * for LOCAL_PACK_TIMEOUT_MS in all at most, and the claim names when that
 * runs out, which its waiters wait for.
 */
export async function localPack(
  ctx: LocalPackContext,
  m: PlannedModule
): Promise<PackRecord> {
  const dev = await ctx.devKey()
  const devS3 = ctx.s3For(dev)
  const recipe = recipeOf(m)
  const commit = m.commit!
  const name = tarballName(m.package, m.version, commit, m.pins)
  const url = `${ctx.devSpace.publicBase}/${name}`
  const record = (sha512: string, uploaded: boolean): PackRecord => ({
    url,
    sha512,
    version: m.version,
    commit,
    pins: m.pins,
    uploaded,
    module: m.module,
    via: 'local',
    recordedAt: ctx.now().toISOString()
  })

  return await claim(
    { ...ctx.cache, say: ctx.say },
    `pack-${name}`,
    {
      label: `pack ${name}`,
      step: 'its pack',
      waitMs: PACK_CLAIM_WAIT_MS,
      holdMs: LOCAL_PACK_TIMEOUT_MS
    },
    async () => {
      // A look that fails (the dev Space unreachable a moment) is this
      // run's own, which the runs waiting on the claim do not inherit:
      const found = await ownLook(async () => {
        if (!(await devS3.objectExists(dev.key, dev.bucket, name)))
          return undefined
        ctx.say(
          `  ${m.module}: ${name} is already on the dev Space; not packing`
        )
        return record(await servedIntegrity(ctx, url), false)
      })
      if (found != null) return found

      // The run's own worktree, made fresh here and removed after the pack:
      const dir = await worktree(
        ctx.cache,
        m.module,
        commit,
        `${String(m.label)}_${ctx.run4?.() ?? newRunId()}`
      )
      try {
        return await packIn(ctx, m, dir, {
          dev,
          devS3,
          recipe,
          name,
          url,
          record
        })
      } finally {
        await discardWorktree(ctx.cache, m.module, dir)
      }
    }
  )
}

/**
 * The environment a local pack's steps run in: the runner's, without any
 * `MASON_*` variable, so a `--with` branch's install and build scripts, and
 * the dependency scripts they run, never see the work or tester key (or
 * the master and pin they go with), with the module's recipe's own over
 * it, and no husky hooks.
 */
export function packEnvOf(
  base: NodeJS.ProcessEnv,
  recipeEnv: NodeJS.ProcessEnv = {}
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [name, value] of Object.entries({ ...base, ...recipeEnv }))
    if (!name.startsWith('MASON_')) env[name] = value
  return { ...env, HUSKY: '0', CI: 'true' }
}

/**
 * Fails unless the tarball holds package.json's `main`, as the Masonfiles'
 * own `checkPackedMain` does, so a pack whose build never ran (its prepare
 * skipped, say) is never uploaded or recorded: a name on the dev Space is
 * reused for good, never replaced.
 */
export async function checkPackedMain(
  exec: Exec,
  pkg: { main?: unknown },
  tarball: string
): Promise<void> {
  if (typeof pkg.main !== 'string' || pkg.main === '') return
  const main = pkg.main.replace(/^\.\//, '')
  const listed = await exec('tar', ['-tzf', tarball, `package/${main}`])
  if (listed.code !== 0) {
    const said = listed.stderr.trim()
    throw new HarnessFault(
      `the tarball ${tarball} has no ${main}, package.json's main${
        said === '' ? '' : ` (tar: ${said})`
      }`
    )
  }
}

/** Installs, builds, packs and uploads a module in its run's new worktree. */
async function packIn(
  ctx: LocalPackContext,
  m: PlannedModule,
  dir: string,
  input: {
    dev: Space
    devS3: SpacesClient
    recipe: ReturnType<typeof recipeOf>
    name: string
    url: string
    record: (sha512: string, uploaded: boolean) => PackRecord
  }
): Promise<PackRecord> {
  const { dev, devS3, recipe, name, url, record } = input
  const env = packEnvOf(ctx.env, recipe.env)
  // The steps share LOCAL_PACK_TIMEOUT_MS:
  const ends = Date.now() + LOCAL_PACK_TIMEOUT_MS
  const step = async (title: string, command: string): Promise<string> => {
    ctx.say(`  ${m.module}: ${title}`)
    const result = await ctx.exec(
      'sh',
      ['-c', withPath(command, recipe.path, recipe.prelude)],
      {
        cwd: dir,
        env,
        timeoutMs: Math.max(ends - Date.now(), 1)
      }
    )
    if (result.code !== 0) {
      const tail = (result.stderr + result.stdout).trim().split('\n').slice(-5)
      throw new HarnessFault(
        `pack ${m.module}@${m.ref} failed at ${title} (exit ${
          result.code
        }): ${tail.join(' / ')}`
      )
    }
    return result.stdout
  }

  const pinned = Object.keys(m.pins).length > 0
  const pkgPath = join(dir, 'package.json')
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
  if (pinned) {
    writeFileSync(
      pkgPath,
      `${JSON.stringify(applyPins(pkg, m.pins), null, 2)}\n`
    )
    for (const [pkgName, pin] of Object.entries(m.pins))
      ctx.say(`  ${m.module}: pinned ${pkgName} to ${pin}`)
  }
  for (const command of installCommands(recipe.installer, pinned))
    await step(`install: ${command}`, command)
  for (const command of recipe.build) await step(`build: ${command}`, command)
  for (const command of recipe.commands ?? [])
    await step(`check ${command}`, `command -v ${command}`)
  mkdirSync(join(dir, PACK_DIR), { recursive: true })
  // The runner starts under `npm run`, which exports this repository's
  // `ignore-scripts=true` (.npmrc) to its children; without the flag, npm
  // would skip the prepare that builds the package and pack it unbuilt:
  try {
    await step(
      'npm pack',
      `npm pack --ignore-scripts=false --pack-destination ${PACK_DIR}`
    )
  } catch (error) {
    // A native build leaves the real error in its own files, which go with
    // the worktree:
    for (const glob of recipe.failureLogs ?? []) {
      const logs = await ctx.exec(
        'sh',
        [
          '-c',
          `for f in ${glob}; do [ -f "$f" ] && { echo "== $f"; tail -n 80 "$f"; }; done; true`
        ],
        { cwd: dir, env }
      )
      for (const line of logs.stdout.split('\n'))
        if (line !== '') ctx.say(`  ${m.module}: ${line}`)
    }
    throw error
  }
  const packed = readdirSync(join(dir, PACK_DIR)).filter(file =>
    file.endsWith('.tgz')
  )
  if (packed.length !== 1) {
    throw new HarnessFault(
      `npm pack left ${packed.length} tarballs in ${PACK_DIR} for ${m.module}`
    )
  }
  await checkPackedMain(ctx.exec, pkg, join(dir, PACK_DIR, packed[0]))
  renameSync(join(dir, PACK_DIR, packed[0]), join(dir, PACK_DIR, name))
  const bytes = readFileSync(join(dir, PACK_DIR, name))
  const sha512 = integrity(bytes)

  // Another machine packed the same commit and pins meanwhile: its tarball
  // is the one to use, as before packing. The name fixes the commit and
  // pins it was packed from, not its bytes (a native build can differ from
  // one pack to the next), so the record takes the integrity the dev Space
  // serves, never this pack's sha512:
  if (await devS3.objectExists(dev.key, dev.bucket, name)) {
    ctx.say(
      `  ${m.module}: ${name} appeared on the dev Space while packing; using it`
    )
    return record(await servedIntegrity(ctx, url), false)
  }
  ctx.say(`  ${m.module}: upload ${url}`)
  await devS3.putObject(
    dev.key,
    dev.bucket,
    name,
    bytes,
    'application/octet-stream',
    { acl: 'public-read' }
  )
  const served = await servedIntegrity(ctx, url)
  if (served !== sha512) {
    throw new HarnessFault(
      `${url} serves other bytes than were uploaded (${served}, not ${sha512})`
    )
  }
  return record(sha512, true)
}
