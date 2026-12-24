import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { before, describe, it } from 'node:test'

import { defaultConfig } from '../../config'
import { execFile } from '../../exec'
import { forgetAll } from '../../redact'
import { fakeClock } from '../../test/fakeClock'
import {
  DEV_SPACE,
  fakeRegistry,
  fakeSpaces,
  type ModuleWorld,
  moduleWorld,
  notInMason,
  scriptedExec
} from '../../test/fakes'
import { lockChecked } from '../../test/lockChecks'
import { worktree } from '../cache'
import { MODULES } from '../compositions'
import { LOCK_FILE, type LockHolder, readHolder } from '../dirLock'
import {
  checkLocalPack,
  checkPackedMain,
  LOCAL_PACK_TIMEOUT_MS,
  localPack,
  type LocalPackContext,
  PACK_CLAIM_WAIT_MS,
  PACK_DIR,
  packEnvOf
} from './localPack'
import { labelOf, type PlannedModule } from './packs'
import { integrity, tarballName } from './tarball'

const devSpace = defaultConfig({ HOME: '/nowhere' }).devSpace
const RUNNER_ENV = {
  PATH: '/runner/bin:/usr/bin:/bin',
  HOME: '/runner/home',
  ANDROID_HOME: '/runner/android'
}

let world: ModuleWorld
before(() => {
  world = moduleWorld()
})

interface Harness {
  ctx: LocalPackContext
  exec: ReturnType<typeof scriptedExec>
  dev: ReturnType<typeof fakeSpaces>
  lines: string[]
  served: Map<string, Buffer>
}

function harness(
  options: {
    platform?: NodeJS.Platform
    devKey?: boolean
    /** Another run on the same machine: its module cache and dev Space. */
    machine?: Harness
  } = {}
): Harness {
  const exec = scriptedExec()
  const other = options.machine
  const dev = other?.dev ?? fakeSpaces()
  const lines: string[] = []
  const served = other?.served ?? new Map<string, Buffer>()
  const cache = {
    ...world.cache(other?.ctx.cache.dir),
    exec: exec.exec,
    remoteFor: (module: string) =>
      world.origins[module === 'react-native-monero' ? 'zcash-native' : module]
  }
  return {
    exec,
    dev,
    lines,
    served,
    ctx: {
      cache,
      exec: exec.exec,
      env: {
        ...process.env,
        ...RUNNER_ENV,
        MASON_URL: 'https://mason.example.test',
        MASON_API_KEY: 'test-work-key-0001',
        MASON_SECRETS_KEY: 'test-tester-key-0001',
        MASON_PIN: 'test-pin'
      },
      platform: options.platform ?? 'darwin',
      devSpace,
      devKey: async () => {
        if (options.devKey === false) throw notInMason('devSpace', 'DEV_SPACE')
        return DEV_SPACE
      },
      s3For: () => dev,
      fetchFn: fakeRegistry(
        {},
        name =>
          served.get(name) ?? dev.objects.get(`${DEV_SPACE.bucket}/${name}`)
      ).fetchFn,
      say: line => lines.push(line),
      now: () => new Date('2026-12-01T10:00:00Z'),
      run4: () => 'Run1'
    }
  }
}

function core(pins: Record<string, string> = {}): PlannedModule {
  const commit = world.commits.core
  const name = tarballName('edge-core-js', '2.56.0', commit, pins)
  return {
    module: 'edge-core-js',
    spec: MODULES['edge-core-js'],
    ref: 'master',
    identifier: 'master',
    commit,
    package: 'edge-core-js',
    version: '2.56.0',
    url: `${devSpace.publicBase}/${name}`,
    pins,
    level: 1,
    value: labelOf(commit, pins),
    label: labelOf(commit, pins),
    root: true
  }
}

function monero(): PlannedModule {
  const commit = world.commits.zcash
  const name = tarballName('react-native-monero', '0.2.0', commit, {})
  return {
    module: 'react-native-monero',
    spec: MODULES['react-native-monero'],
    ref: 'paul/nodePlugins',
    identifier: 'paul_nodePlugins',
    commit,
    package: 'react-native-monero',
    version: '0.2.0',
    url: `${devSpace.publicBase}/${name}`,
    pins: {},
    level: 0,
    value: commit,
    label: commit,
    root: true
  }
}

const SYNC_URL = 'https://balls.edge.app/edge-sync-client-0.2.9-b09d998c.tgz'

describe('the local pack', () => {
  it('pins, installs, builds and packs in order, with the runner environment, and uploads public-read', async () => {
    forgetAll()
    const { ctx, exec, dev, lines } = harness()
    const m = core({ 'edge-sync-client': SYNC_URL })
    // What the worktree held when npm pack ran (it is removed afterwards):
    let pinned: any
    const inner = ctx.exec
    ctx.exec = async (file, args, options) => {
      if (file === 'sh' && args[1].startsWith('npm pack'))
        pinned = JSON.parse(
          readFileSync(join(options!.cwd!, 'package.json'), 'utf8')
        )
      return await inner(file, args, options)
    }
    const record = await localPack(ctx, m)
    const shells = exec.calls.filter(call => call.file === 'sh')
    assert.deepEqual(
      shells.map(call => call.command),
      [
        'npm install --package-lock-only --ignore-scripts --no-audit --no-fund',
        'npm ci --ignore-scripts --no-audit --no-fund',
        'npm pack --ignore-scripts=false --pack-destination .e2e-pack'
      ]
    )
    for (const call of shells) {
      assert.equal(call.env?.PATH, RUNNER_ENV.PATH)
      assert.equal(call.env?.HOME, RUNNER_ENV.HOME)
      assert.equal(call.env?.ANDROID_HOME, RUNNER_ENV.ANDROID_HOME)
      assert.equal(call.env?.HUSKY, '0')
      assert.equal(call.env?.CI, 'true')
      // No Mason key, master or pin reaches the branch's scripts:
      assert.deepEqual(
        Object.keys(call.env ?? {}).filter(name => name.startsWith('MASON_')),
        []
      )
      // The run's own worktree, labelled with its build branch's <run4>:
      assert.ok(
        call.cwd?.endsWith(`edge-core-js/${String(m.label)}_Run1`) === true
      )
    }
    const dir = shells[0].cwd!
    assert.equal(pinned.dependencies['edge-sync-client'], SYNC_URL)
    // Removed once packed:
    assert.equal(existsSync(dir), false)
    const name = m.url.slice(devSpace.publicBase.length + 1)
    assert.deepEqual(dev.puts, [
      {
        name: `${DEV_SPACE.bucket}/${name}`,
        contentType: 'application/octet-stream',
        acl: 'public-read'
      }
    ])
    const bytes = dev.objects.get(`${DEV_SPACE.bucket}/${name}`)!
    assert.deepEqual(record, {
      url: m.url,
      sha512: integrity(bytes),
      version: '2.56.0',
      commit: world.commits.core,
      pins: m.pins,
      uploaded: true,
      module: 'edge-core-js',
      via: 'local',
      recordedAt: '2026-12-01T10:00:00.000Z'
    })
    assert.ok(
      lines.includes(`  edge-core-js: pinned edge-sync-client to ${SYNC_URL}`)
    )
  })

  it('packs in its own new worktree, never another run’s', async () => {
    const { ctx, exec, dev } = harness()
    const m = core()
    // Another live run's worktree of the same commit, mid-pack:
    const other = await worktree(
      ctx.cache,
      m.module,
      m.commit!,
      `${String(m.label)}_Run2`
    )
    mkdirSync(join(other, PACK_DIR), { recursive: true })
    writeFileSync(
      join(other, PACK_DIR, 'edge-core-js-2.56.0-stale.tgz'),
      'stale'
    )
    writeFileSync(
      join(other, 'package.json'),
      '{"name":"edge-core-js","version":"9.9.9"}\n'
    )
    // Its git writes hold the clone's lock, and its install and pack none:
    const checked = lockChecked(exec.exec, ctx.cache.dir)
    ctx.exec = checked.exec
    ctx.cache.exec = checked.exec
    const record = await localPack(ctx, m)
    assert.deepEqual(checked.unlocked(), [])
    assert.equal(checked.work.length, 2)
    assert.deepEqual(checked.lockedWork(), [])
    assert.equal(record.version, '2.56.0')
    // One tarball, the clean one, uploaded from this run's worktree:
    const name = m.url.slice(devSpace.publicBase.length + 1)
    assert.deepEqual(
      dev.puts.map(put => put.name),
      [`${DEV_SPACE.bucket}/${name}`]
    )
    const mine = exec.calls.find(call => call.file === 'sh')!.cwd!
    assert.match(mine, /_Run1$/)
    assert.equal(existsSync(mine), false)
    // Another run's worktree is left as it was:
    assert.deepEqual(readdirSync(join(other, PACK_DIR)), [
      'edge-core-js-2.56.0-stale.tgz'
    ])
    assert.deepEqual(
      exec.calls.filter(call => call.file === 'sh').map(call => call.command),
      [
        'npm ci --ignore-scripts --no-audit --no-fund',
        'npm pack --ignore-scripts=false --pack-destination .e2e-pack'
      ]
    )
  })

  it('removes its worktree when a step fails, and draws a `<run4>` when given none', async () => {
    const { ctx, exec } = harness()
    ctx.run4 = undefined
    exec.fail = { match: 'npm ci', code: 1, output: 'ERR! broken' }
    await assert.rejects(localPack(ctx, core()), /failed at install/)
    const dir = exec.calls.find(call => call.file === 'sh')!.cwd!
    assert.match(dir, /_[1-9A-HJ-NP-Za-km-z]{4}$/)
    assert.equal(existsSync(dir), false)
  })

  it('refuses a tarball without package.json’s main, uploading and recording nothing', async () => {
    const { ctx, dev } = harness()
    const inner = ctx.exec
    const looked: string[][] = []
    ctx.exec = async (file, args, options) => {
      if (file === 'tar') {
        looked.push(args)
        return { code: 1, stdout: '', stderr: 'Not found in archive' }
      }
      return await inner(file, args, options)
    }
    await assert.rejects(
      localPack(ctx, core()),
      /has no lib\/index\.js, package\.json's main \(tar: Not found in archive\)$/
    )
    assert.equal(looked.length, 1)
    assert.equal(looked[0][2], 'package/lib/index.js')
    assert.deepEqual(dev.puts, [])
  })

  it('reads package.json’s main from a real tarball', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'edge-e2e-main-'))
    mkdirSync(join(dir, 'package', 'lib'), { recursive: true })
    writeFileSync(join(dir, 'package', 'package.json'), '{}')
    writeFileSync(join(dir, 'package', 'lib', 'index.js'), '')
    const tarball = join(dir, 'fixture.tgz')
    const made = await execFile('tar', ['-czf', tarball, 'package'], {
      cwd: dir
    })
    assert.equal(made.code, 0, made.stderr)
    await checkPackedMain(execFile, { main: './lib/index.js' }, tarball)
    await checkPackedMain(execFile, {}, tarball)
    await assert.rejects(
      checkPackedMain(execFile, { main: 'lib/node/index.js' }, tarball),
      /has no lib\/node\/index\.js, package\.json's main/
    )
  })

  it('records an existing name without building or uploading', async () => {
    const { ctx, exec, dev } = harness()
    const m = core()
    const name = m.url.slice(devSpace.publicBase.length + 1)
    dev.objects.set(`${DEV_SPACE.bucket}/${name}`, Buffer.from('served'))
    const record = await localPack(ctx, m)
    assert.equal(record.uploaded, false)
    assert.equal(record.sha512, integrity(Buffer.from('served')))
    assert.deepEqual(exec.calls, [])
    assert.deepEqual(dev.puts, [])
  })

  it('packs one tarball once for two runs on one machine that need it at once', async () => {
    const one = harness()
    const two = harness({ machine: one })
    two.ctx.run4 = () => 'Run2'
    const m = core()
    const [first, second] = await Promise.all([
      localPack(one.ctx, m),
      localPack(two.ctx, m)
    ])
    assert.equal(one.dev.puts.length, 1)
    // One uploaded it; the other found it on the dev Space:
    assert.notEqual(first.uploaded, second.uploaded)
    assert.equal(first.sha512, second.sha512)
    const packs = [...one.exec.calls, ...two.exec.calls].filter(
      call => call.command?.startsWith('npm pack') === true
    )
    assert.equal(packs.length, 1)
    assert.ok(
      [...one.lines, ...two.lines].some(line =>
        /^pack .*: waiting for run .* to finish its pack$/.test(line)
      )
    )
  })

  it('bounds its steps by LOCAL_PACK_TIMEOUT_MS, names their end in its claim, and is waited for until then', async () => {
    const one = harness()
    const two = harness({ machine: one })
    two.ctx.run4 = () => 'Run2'
    const clock = fakeClock('2026-12-01T10:00:00Z')
    one.ctx.cache.lock = { now: clock.now }
    two.ctx.cache.lock = {
      now: clock.now,
      pause: async () => {
        await new Promise(resolve => setTimeout(resolve, 20))
      }
    }
    const m = core()
    const name = m.url.slice(devSpace.publicBase.length + 1)
    const claimed = join(one.ctx.cache.dir, 'claims', `pack-${name}`, LOCK_FILE)
    const waiting = (): boolean =>
      two.lines.some(line =>
        /^pack .*: waiting for run .* to finish its pack$/.test(line)
      )
    const limits: number[] = []
    let noted: LockHolder | undefined
    const inner = one.ctx.exec
    one.ctx.exec = async (file, args, options) => {
      if (file === 'sh') limits.push(options?.timeoutMs ?? NaN)
      if (file === 'sh' && args[1].startsWith('npm pack')) {
        noted = readHolder(claimed)
        for (let i = 0; !waiting(); i++) {
          if (i === 2000) throw new Error('run two never waited')
          await new Promise(resolve => setTimeout(resolve, 5))
        }
        // The pack runs past a waiter's own PACK_CLAIM_WAIT_MS, but within
        // its LOCAL_PACK_TIMEOUT_MS:
        await clock.pause(90 * 60 * 1000)
      }
      return await inner(file, args, options)
    }
    const first = localPack(one.ctx, m)
    for (
      let i = 0;
      !one.lines.some(line => line.includes(': install: '));
      i++
    ) {
      if (i === 2000) throw new Error('run one never installed')
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    const [packed, found] = await Promise.all([first, localPack(two.ctx, m)])
    assert.ok(clock.elapsed() > PACK_CLAIM_WAIT_MS)
    assert.equal(packed.uploaded, true)
    assert.equal(found.uploaded, false)
    assert.equal(one.dev.puts.length, 1)
    // The claim named the end of the steps' time:
    assert.equal(
      Date.parse(String(noted?.until)) - Date.parse(String(noted?.at)),
      LOCAL_PACK_TIMEOUT_MS
    )
    // Each step had what was left of it:
    assert.equal(limits.length, 2)
    for (const [i, limit] of limits.entries()) {
      assert.ok(limit > 0 && limit <= LOCAL_PACK_TIMEOUT_MS, String(limit))
      if (i > 0) assert.ok(limit <= limits[i - 1])
    }
  })

  it('passes no run’s failed look at the dev Space to the runs waiting for the tarball', async () => {
    const one = harness()
    const two = harness({ machine: one })
    const three = harness({ machine: one })
    two.ctx.run4 = () => 'Run2'
    three.ctx.run4 = () => 'Run3'
    // Once the tarball is up, the next look at the dev Space hits a blip:
    let blipped = false
    for (const h of [one, two, three])
      h.ctx.s3For = () => ({
        ...h.dev,
        objectExists: async (...args) => {
          if (h.dev.puts.length > 0 && !blipped) {
            blipped = true
            throw new Error('socket hang up')
          }
          return await h.dev.objectExists(...args)
        }
      })
    const m = core()
    const results = await Promise.allSettled(
      [one, two, three].map(async h => await localPack(h.ctx, m))
    )
    assert.equal(one.dev.puts.length, 1)
    // The run whose look failed fails alone; the other waiter finds the
    // tarball the holder uploaded:
    const failed: unknown[] = []
    const uploaded: boolean[] = []
    for (const result of results)
      if (result.status === 'rejected') failed.push(result.reason)
      else uploaded.push(result.value.uploaded)
    assert.equal(failed.length, 1, String(failed))
    assert.match(String(failed[0]), /socket hang up/)
    assert.deepEqual(
      uploaded.filter(up => up),
      [true]
    )
    assert.equal(uploaded.length, 2)
  })

  it('takes a tarball that appeared on the dev Space while it packed as a cache hit, uploading nothing', async () => {
    const { ctx, dev, lines, exec } = harness()
    const m = core()
    const name = m.url.slice(devSpace.publicBase.length + 1)
    // Another run uploads the same name while this one runs npm pack:
    const inner = ctx.exec
    ctx.exec = async (file, args, options) => {
      const result = await inner(file, args, options)
      if (file === 'sh' && args[1].startsWith('npm pack'))
        dev.objects.set(`${DEV_SPACE.bucket}/${name}`, Buffer.from('theirs'))
      return result
    }
    const record = await localPack(ctx, m)
    assert.equal(record.uploaded, false)
    assert.equal(record.sha512, integrity(Buffer.from('theirs')))
    assert.equal(record.url, m.url)
    assert.deepEqual(dev.puts, [])
    assert.ok(
      lines.includes(
        `  edge-core-js: ${name} appeared on the dev Space while packing; using it`
      )
    )
    // Its worktree is removed all the same:
    const dir = exec.calls.find(call => call.file === 'sh')!.cwd!
    assert.equal(existsSync(dir), false)
  })

  it('fails a step as a harness error naming it, with its last lines', async () => {
    const { ctx, exec } = harness()
    exec.fail = {
      match: 'npm ci',
      code: 1,
      output: 'a\nb\nc\nd\ne\nf\nERR! broken'
    }
    await assert.rejects(localPack(ctx, core()), (error: Error) => {
      assert.equal(error.name, 'HarnessFault')
      assert.match(
        error.message,
        /pack edge-core-js@master failed at install: npm ci --ignore-scripts --no-audit --no-fund \(exit 1\): c \/ d \/ e \/ f \/ ERR! broken/
      )
      return true
    })
  })

  it('checks the served bytes', async () => {
    const { ctx, served } = harness()
    const m = core()
    served.set(
      m.url.slice(devSpace.publicBase.length + 1),
      Buffer.from('gunzipped')
    )
    await assert.rejects(
      localPack(ctx, m),
      /serves other bytes than were uploaded/
    )
    const missing = harness()
    missing.ctx.fetchFn = (async () =>
      new Response('', { status: 403 })) as unknown as typeof fetch
    await assert.rejects(localPack(missing.ctx, core()), /answered 403/)
  })

  it('fails when npm pack leaves no tarball', async () => {
    const { ctx, exec } = harness()
    const inner = exec.exec
    ctx.exec = async (file, args, options) =>
      file === 'sh' && args[1].includes('npm pack')
        ? { code: 0, stdout: '', stderr: '' }
        : await inner(file, args, options)
    await assert.rejects(localPack(ctx, core()), /npm pack left 0 tarballs/)
  })

  it('packs a native on a provisioned Mac, each command wrapped with its PATH', async () => {
    const { ctx, exec } = harness()
    const m = monero()
    await checkLocalPack(ctx, m)
    await localPack(ctx, m)
    const recipe = MODULES['react-native-monero'].pack
    // The host tools compile against the selected Xcode's SDK:
    assert.deepEqual(recipe?.prelude, [
      'export SDKROOT="$(xcrun --sdk macosx --show-sdk-path)"'
    ])
    const prefix = `${(recipe?.prelude ?? []).join('; ')}; export PATH="${(
      recipe?.path ?? []
    ).join(':')}:$PATH"; `
    const shells = exec.calls.filter(call => call.file === 'sh')
    const packing = shells.filter(call => call.args[1].startsWith(prefix))
    assert.deepEqual(
      packing.map(call => call.command),
      [
        'npm ci --ignore-scripts --no-audit --no-fund',
        ...(recipe?.build ?? []),
        ...(recipe?.commands ?? []).map(command => `command -v ${command}`),
        'npm pack --ignore-scripts=false --pack-destination .e2e-pack'
      ]
    )
    for (const call of packing) {
      assert.equal(
        call.env?.GIT_CONFIG_KEY_0,
        'url.https://github.com/.insteadOf'
      )
      assert.equal(call.env?.ANDROID_HOME, RUNNER_ENV.ANDROID_HOME)
    }
  })

  it('sets git-lfs’s filters for a zano pack, as its Masonfile does', () => {
    // Without them `git lfs pull` exits 0 and leaves pointer files:
    const env = MODULES['react-native-zano'].pack?.env ?? {}
    const count = Number(env.GIT_CONFIG_COUNT)
    const config = new Map(
      Array.from({ length: count }, (_, i) => [
        env[`GIT_CONFIG_KEY_${i}`],
        env[`GIT_CONFIG_VALUE_${i}`]
      ])
    )
    assert.deepEqual(Object.fromEntries(config), {
      'url.https://github.com/.insteadOf': 'git@github.com:',
      'filter.lfs.clean': 'git-lfs clean -- %f',
      'filter.lfs.smudge': 'git-lfs smudge -- %f',
      'filter.lfs.required': 'true'
    })
  })

  it('blocks a native off a Mac, or on a Mac missing a tool, before any npm', async () => {
    const message =
      /^react-native-monero@paul\/nodePlugins has no Mason pack workflow; rebase onto paul\/masonPack or run on a Mac$/
    const linux = harness({ platform: 'linux' })
    await assert.rejects(
      checkLocalPack(linux.ctx, monero()),
      (error: Error) => {
        assert.equal(error.name, 'Blocked')
        assert.match(error.message, message)
        return true
      }
    )
    assert.deepEqual(linux.exec.calls, [])
    const mac = harness()
    mac.exec.missing.add('xcodebuild')
    mac.ctx.env = { ...mac.ctx.env, ANDROID_HOME: '' }
    await assert.rejects(
      checkLocalPack(mac.ctx, monero()),
      /or run on a Mac \(this Mac lacks ANDROID_HOME, xcodebuild\)$/
    )
    assert.ok(
      mac.exec.calls.every(
        call => call.command?.startsWith('command -v') === true
      )
    )
    // A library needs no Mac:
    await checkLocalPack(linux.ctx, core())
    // An Xcode the module does not build with, and an NDK that is not there:
    const other = harness()
    other.exec.xcode = '27.0'
    other.exec.fail = { match: 'ndk/29.', code: 1, output: '' }
    await assert.rejects(
      checkLocalPack(other.ctx, monero()),
      /\(this Mac lacks Xcode >=26 <27 \(it has 27\.0\), the Android SDK's ndk;29\.0\.14206865\)$/
    )
  })

  it('blocks pins into a yarn library before any work', async () => {
    const { ctx, exec } = harness()
    const m = {
      ...core({ 'edge-core-js': 'https://balls.edge.app/x.tgz' }),
      module: 'edge-sync-client',
      spec: MODULES['edge-sync-client']
    }
    await assert.rejects(checkLocalPack(ctx, m), (error: Error) => {
      assert.equal(error.name, 'Blocked')
      assert.match(
        error.message,
        /^edge-sync-client@master cannot be packed: it installs with yarn 1/
      )
      return true
    })
    assert.deepEqual(exec.calls, [])
  })

  it('shows the logs a failed native build left', async () => {
    const { ctx, exec, lines } = harness()
    exec.fail = { match: 'npm pack', code: 1, output: 'see tmp/logs' }
    const inner = ctx.exec
    ctx.exec = async (file, args, options) =>
      file === 'sh' && args[1].startsWith('for f in tmp/logs/*.log;')
        ? { code: 0, stdout: '== tmp/logs/x.log\nld: broken\n', stderr: '' }
        : await inner(file, args, options)
    await assert.rejects(localPack(ctx, monero()), /failed at npm pack/)
    assert.ok(lines.includes('  react-native-monero: ld: broken'))
  })

  it('blocks a missing DEV_SPACE before any work', async () => {
    const { ctx, exec } = harness({ devKey: false })
    await assert.rejects(checkLocalPack(ctx, core()), /\(DEV_SPACE\)/)
    await assert.rejects(localPack(ctx, core()), /\(DEV_SPACE\)/)
    assert.deepEqual(exec.calls, [])
  })

  it('refuses a module with no recipe', async () => {
    const { ctx } = harness()
    await assert.rejects(
      checkLocalPack(ctx, { ...core(), spec: MODULES['edge-info-server'] }),
      /no pack recipe for edge-core-js/
    )
  })
})

describe('packEnvOf', () => {
  it("lays the recipe's variables over the runner's, drops every MASON_ one, and turns hooks off", () => {
    assert.deepEqual(
      packEnvOf(
        {
          PATH: '/bin',
          MASON_API_KEY: 'work',
          MASON_SECRETS_KEY: 'tester',
          MASON_URL: 'https://mason.example.test',
          MASON_PIN: 'pin',
          MASON_TARGET: 't',
          MY_MASON_NOTE: 'kept',
          HUSKY: '1'
        },
        { ANDROID_HOME: '/sdk', MASON_FROM_RECIPE: 'dropped' }
      ),
      {
        PATH: '/bin',
        MY_MASON_NOTE: 'kept',
        ANDROID_HOME: '/sdk',
        HUSKY: '0',
        CI: 'true'
      }
    )
    assert.deepEqual(packEnvOf({ MASON_API_KEY: 'work' }), {
      HUSKY: '0',
      CI: 'true'
    })
  })
})
