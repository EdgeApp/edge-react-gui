import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, afterEach, before, describe, it } from 'node:test'

import { Blocked, statusOf } from '../errors'
import { type Exec, execFile, type ExecOptions, mustSucceed } from '../exec'
import { forgetAll } from '../redact'
import { fakeClock } from '../test/fakeClock'
import { fakeMason } from '../test/fakeMason'
import { fixtureGit } from '../test/fakes'
import { lockChecked } from '../test/lockChecks'
import {
  archive,
  branchesWithPrefix,
  branchTip,
  type CacheContext,
  claim,
  clone,
  discardWorktree,
  fetchOrigin,
  gitEnv,
  GITHUB_OWNER,
  gitIn,
  isAncestor,
  MAINTENANCE,
  MAINTENANCE_TIMEOUT_MS,
  NETWORK_IDLE_MS,
  NETWORK_TIMEOUT_MS,
  ownLook,
  ownSetup,
  remoteOf,
  removeWorktree,
  resolveRef,
  showFile,
  worktree
} from './cache'
import { LOCK_FILE, pidAlive, setLockRunId } from './dirLock'

const MODULE = 'edge-fake-module'
const base = mkdtempSync(join(tmpdir(), 'edge-e2e-cache-'))
const source = join(base, 'source')

// The fixture repository ignores the developer's own git settings:
const fixtureEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com'
}

async function sourceGit(...args: string[]): Promise<string> {
  return mustSucceed(
    `git ${args[0]}`,
    await execFile('git', args, { cwd: source, env: fixtureEnv })
  ).trim()
}

async function commitFile(
  name: string,
  text: string,
  message: string
): Promise<string> {
  writeFileSync(join(source, name), text)
  await sourceGit('add', name)
  await sourceGit('commit', '--quiet', '--no-gpg-sign', '-m', message)
  return await sourceGit('rev-parse', 'HEAD')
}

interface Call {
  file: string
  args: string[]
  options?: ExecOptions
}

function recording(): { exec: Exec; calls: Call[] } {
  const calls: Call[] = []
  return {
    calls,
    exec: async (file, args, options) => {
      calls.push({ file, args, options })
      return await execFile(file, args, options)
    }
  }
}

let cacheCount = 0
function contextOf(exec: Exec = execFile): CacheContext {
  return {
    dir: join(base, `cache-${++cacheCount}`),
    exec,
    say: () => {},
    remoteFor: () => source
  }
}

describe('cache', () => {
  let first: string
  let second: string
  let fix: string
  let nested: string

  before(async () => {
    mkdirSync(source)
    await sourceGit('init', '--quiet', '--initial-branch=main')
    first = await commitFile('README.md', 'first\n', 'first')
    await sourceGit('tag', '-a', 'v1.0.0', '-m', 'release')
    second = await commitFile('package.json', '{"name":"fake"}\n', 'second')
    await sourceGit('checkout', '--quiet', '-b', 'jon/fix')
    fix = await commitFile('fix.txt', 'fixed\n', 'fix')
    await sourceGit('checkout', '--quiet', '-b', 'jon/deep/nested')
    nested = await commitFile('nested.txt', 'nested\n', 'nested')
    await sourceGit('checkout', '--quiet', 'main')
  })
  after(() => {
    rmSync(base, { recursive: true, force: true })
  })
  afterEach(() => {
    forgetAll()
  })

  it('always fetches over SSH, with no http.extraheader', () => {
    assert.equal(GITHUB_OWNER, 'EdgeApp')
    assert.equal(
      remoteOf('edge-core-js'),
      'git@github.com:EdgeApp/edge-core-js.git'
    )
    // In English, and with no automatic maintenance:
    assert.deepEqual(gitEnv({ PATH: '/bin' }), {
      PATH: '/bin',
      GIT_TERMINAL_PROMPT: '0',
      LC_ALL: 'C',
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'maintenance.auto',
      GIT_CONFIG_VALUE_0: 'false'
    })
    // Added after any config the environment carries:
    assert.deepEqual(
      gitEnv({
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: 'core.pager',
        GIT_CONFIG_VALUE_0: 'cat'
      }),
      {
        GIT_TERMINAL_PROMPT: '0',
        LC_ALL: 'C',
        GIT_CONFIG_COUNT: '2',
        GIT_CONFIG_KEY_0: 'core.pager',
        GIT_CONFIG_VALUE_0: 'cat',
        GIT_CONFIG_KEY_1: 'maintenance.auto',
        GIT_CONFIG_VALUE_1: 'false'
      }
    )
    assert.equal(
      Object.values(gitEnv()).some(
        value => value?.includes('extraheader') === true
      ),
      false
    )
  })

  it('blocks a clone that fails for want of GitHub access, naming it', async () => {
    const ctx: CacheContext = {
      dir: join(base, `cache-${++cacheCount}`),
      say: () => {},
      exec: async (file, args) => {
        assert.equal(args[args.length - 2], remoteOf('edge-private'))
        return {
          code: 128,
          stdout: '',
          stderr: 'Permission denied (publickey).'
        }
      }
    }
    await assert.rejects(clone(ctx, 'edge-private'), (error: Error) => {
      assert.ok(error instanceof Blocked)
      assert.equal(
        error.message,
        'the module cache could not fetch edge-private over SSH: the runner uses your own GitHub access (an SSH agent or key that can read EdgeApp/edge-private)'
      )
      return true
    })
    // A local remote's failure stays git's own:
    await assert.rejects(
      clone(
        {
          ...ctx,
          dir: join(base, `cache-${++cacheCount}`),
          remoteFor: () => '/nowhere',
          exec: async () => ({ code: 128, stdout: '', stderr: 'no such repo' })
        },
        'edge-private'
      ),
      /no such repo/
    )
  })

  it('clones bare once, then resets the remote only when it moved', async () => {
    const { exec, calls } = recording()
    const ctx = contextOf(exec)
    const path = await clone(ctx, MODULE)
    assert.equal(path, join(ctx.dir, `${MODULE}.git`))
    assert.equal(
      (
        await execFile('git', ['rev-parse', '--is-bare-repository'], {
          cwd: path
        })
      ).stdout.trim(),
      'true'
    )
    assert.equal(await clone(ctx, MODULE), path)
    const moved = { ...ctx, remoteFor: () => `${source}/.` }
    assert.equal(await clone(moved, MODULE), path)
    assert.deepEqual(
      calls.map(call => call.args.slice(0, 2)),
      [
        ['clone', '--bare'],
        ['remote', 'get-url'],
        ['remote', 'get-url'],
        ['remote', 'set-url']
      ]
    )
    assert.equal(existsSync(join(path, 'edge-e2e.lock')), false)
  })

  it('resolves branches, nested branches, tags and shas', async () => {
    const ctx = contextOf()
    assert.equal(await resolveRef(ctx, MODULE, 'main'), second)
    assert.equal(await resolveRef(ctx, MODULE, 'jon/fix'), fix)
    assert.equal(await resolveRef(ctx, MODULE, 'jon/deep/nested'), nested)
    assert.equal(await resolveRef(ctx, MODULE, 'v1.0.0'), first)
    assert.equal(await resolveRef(ctx, MODULE, first), first)
    assert.equal(await resolveRef(ctx, MODULE, second.slice(0, 12)), second)
  })

  it('blocks an unknown ref, naming the module and ref', async () => {
    const ctx = contextOf()
    for (const ref of ['jon/missing', 'f'.repeat(40)]) {
      await assert.rejects(resolveRef(ctx, MODULE, ref), (error: Error) => {
        assert.ok(error instanceof Blocked)
        assert.equal(
          error.message,
          `${MODULE} has no branch, tag or commit ${ref} on origin`
        )
        return true
      })
    }
  })

  it('archives a commit', async () => {
    const ctx = contextOf()
    const out = join(base, 'archives')
    const path = await archive(ctx, MODULE, fix, out)
    assert.equal(path, join(out, `${MODULE}-${fix.slice(0, 8)}.tar.gz`))
    const listing = mustSucceed('tar', await execFile('tar', ['-tzf', path]))
    assert.deepEqual(listing.trim().split('\n').sort(), [
      'README.md',
      'fix.txt',
      'package.json'
    ])
    const older = await archive(ctx, MODULE, first, out)
    assert.deepEqual(
      mustSucceed('tar', await execFile('tar', ['-tzf', older]))
        .trim()
        .split('\n'),
      ['README.md']
    )
  })

  it('fetches a commit the cache lacks before archiving it', async () => {
    const ctx = contextOf()
    await clone(ctx, MODULE)
    const late = await commitFile('late.txt', 'late\n', 'late')
    const path = await archive(ctx, MODULE, late, join(base, 'late'))
    const listing = mustSucceed('tar', await execFile('tar', ['-tzf', path]))
    assert.ok(listing.split('\n').includes('late.txt'))
    await sourceGit('reset', '--quiet', '--hard', second)
  })

  it('refuses a short sha', async () => {
    const { exec, calls } = recording()
    const ctx = contextOf(exec)
    await assert.rejects(archive(ctx, MODULE, fix.slice(0, 8), base), {
      message: `archive needs a full commit, not ${fix.slice(0, 8)}`
    })
    await assert.rejects(worktree(ctx, MODULE, 'main', 'short_Sha'), {
      message: 'worktree needs a full commit, not main'
    })
    assert.equal(calls.length, 0)
  })

  it('makes a worktree at a commit, and refuses its label again rather than share it', async () => {
    const { exec, calls } = recording()
    const ctx = contextOf(exec)
    const path = await worktree(ctx, MODULE, fix, 'once_Once')
    assert.equal(path, join(ctx.dir, 'worktrees', MODULE, 'once_Once'))
    assert.equal(
      (
        await execFile('git', ['rev-parse', 'HEAD'], { cwd: path })
      ).stdout.trim(),
      fix
    )
    const adds = (): number =>
      calls.filter(
        call => call.args[0] === 'worktree' && call.args[1] === 'add'
      ).length
    assert.equal(adds(), 1)
    await assert.rejects(worktree(ctx, MODULE, fix, 'once_Once'), {
      name: 'HarnessFault',
      message: `module cache: ${path} exists already, and a run's worktree is its own`
    })
    assert.equal(adds(), 1)
  })

  it('labels a worktree, and removes it', async () => {
    const ctx = contextOf()
    const labelled = await worktree(ctx, MODULE, fix, `${fix}-pabc123`)
    assert.equal(labelled, join(ctx.dir, 'worktrees', MODULE, `${fix}-pabc123`))
    const plain = await worktree(ctx, MODULE, fix, 'plain_Plain')
    assert.notEqual(plain, labelled)
    assert.equal(
      (await gitIn(ctx, ['rev-parse', 'HEAD'], labelled)).trim(),
      fix
    )
    await removeWorktree(ctx, MODULE, labelled)
    assert.ok(!existsSync(labelled))
    assert.ok(existsSync(plain))
  })

  it('answers branch tips and ancestry in the bare clone', async () => {
    const ctx = contextOf()
    await fetchOrigin(ctx, MODULE)
    assert.equal(await branchTip(ctx, MODULE, 'jon/fix'), fix)
    assert.equal(await branchTip(ctx, MODULE, 'jon/none'), undefined)
    assert.equal(await branchTip(ctx, MODULE, 'v1.0.0'), undefined)
    assert.deepEqual(await branchesWithPrefix(ctx, MODULE, 'jon/fix'), [
      { branch: 'jon/fix', commit: fix }
    ])
    assert.deepEqual(await branchesWithPrefix(ctx, MODULE, 'jon/none'), [])
    assert.equal(await isAncestor(ctx, MODULE, second, 'jon/fix'), true)
    assert.equal(await isAncestor(ctx, MODULE, fix, 'jon/fix'), true)
    assert.equal(await isAncestor(ctx, MODULE, fix, 'main'), false)
    assert.equal(await isAncestor(ctx, MODULE, 'e'.repeat(40), 'main'), false)
  })

  it('shows a file at a commit', async () => {
    const ctx = contextOf()
    assert.equal(await showFile(ctx, MODULE, fix, 'fix.txt'), 'fixed\n')
    assert.equal(
      await showFile(ctx, MODULE, second, 'package.json'),
      '{"name":"fake"}\n'
    )
    await assert.rejects(
      showFile(ctx, MODULE, first, 'fix.txt'),
      /^Error: git show failed/
    )
  })

  it('keeps whichever first clone landed, and throws when none did', async () => {
    // Another run's clone lands while this run's is made:
    const ctx = contextOf()
    const landed = contextOf(async (file, args, options) => {
      if (args[0] === 'clone') {
        await execFile(
          'git',
          [
            'clone',
            '--bare',
            '--quiet',
            source,
            join(ctx.dir, `${MODULE}.git`)
          ],
          options
        )
      }
      return await execFile(file, args, options)
    })
    landed.dir = ctx.dir
    const path = await clone(landed, MODULE)
    assert.equal(path, join(ctx.dir, `${MODULE}.git`))
    assert.deepEqual(
      readdirSync(ctx.dir).filter(name => name.includes('.tmp-')),
      []
    )
    // A clone that left nothing to rename, with none in place:
    const empty = contextOf(async () => ({ code: 0, stdout: '', stderr: '' }))
    await assert.rejects(
      clone(empty, MODULE),
      (error: NodeJS.ErrnoException) => error.code === 'ENOENT'
    )
    assert.equal(existsSync(join(empty.dir, `${MODULE}.git`)), false)
  })

  it("holds the clone's lock, naming this run, for each git write, and bounds its fetches", async () => {
    setLockRunId('20261213-1600-lock')
    try {
      const { exec, calls } = recording()
      const ctx = contextOf(exec)
      const checked = lockChecked(exec, ctx.dir)
      ctx.exec = checked.exec
      await fetchOrigin(ctx, MODULE)
      // origin moved, and moved back:
      await clone({ ...ctx, remoteFor: () => `${source}/.` }, MODULE)
      const late = await commitFile('locked.txt', 'locked\n', 'locked')
      await archive(ctx, MODULE, late, join(base, 'locked'))
      await sourceGit('reset', '--quiet', '--hard', second)
      const tree = await worktree(ctx, MODULE, fix, 'locked-tree')
      await removeWorktree(ctx, MODULE, tree)
      assert.deepEqual(checked.unlocked(), [])
      assert.deepEqual(
        checked.writes.map(write => write.command.split(' ').slice(0, 2)),
        [
          ['fetch', '--progress'],
          ['-c', 'maintenance.autoDetach=false'],
          ['remote', 'set-url'],
          ['remote', 'set-url'],
          ['fetch', '--progress'],
          ['worktree', 'prune'],
          ['worktree', 'add'],
          ['worktree', 'remove']
        ]
      )
      // The fetch's maintenance runs under the lock, for a bounded time:
      const maintenance = calls.filter(
        call => call.args.join(' ') === MAINTENANCE.join(' ')
      )
      assert.ok(maintenance.length > 0)
      for (const call of maintenance)
        assert.equal(call.options?.timeoutMs, MAINTENANCE_TIMEOUT_MS)
      // Every git call is in English, with no automatic maintenance:
      for (const call of calls.filter(call => call.file === 'git')) {
        const env = call.options?.env ?? {}
        const count = Number(env.GIT_CONFIG_COUNT)
        assert.equal(env.LC_ALL, 'C', call.args.join(' '))
        assert.equal(env[`GIT_CONFIG_KEY_${count - 1}`], 'maintenance.auto')
        assert.equal(env[`GIT_CONFIG_VALUE_${count - 1}`], 'false')
      }
      // A fetch under the lock writes its progress, and is killed once it
      // goes NETWORK_IDLE_MS with none, or past NETWORK_TIMEOUT_MS:
      const fetches = calls.filter(call => call.args[0] === 'fetch')
      assert.equal(fetches.length, 2)
      for (const call of fetches) {
        assert.ok(call.args.includes('--progress'), call.args.join(' '))
        assert.equal(call.options?.idleMs, NETWORK_IDLE_MS)
        assert.equal(call.options?.timeoutMs, NETWORK_TIMEOUT_MS)
      }
    } finally {
      setLockRunId(undefined)
    }
  })

  it('keeps a locked fetch whose pack is still arriving, writing all the while, and kills a silent one', async () => {
    // A source whose new commit is 300 objects of random bytes (1.5 MB,
    // which no compression shrinks), sent by an upload-pack that passes on
    // 2 KB every 12 ms, so its pack takes 9 s or more to arrive:
    const slow = join(base, 'slow')
    mkdirSync(slow)
    const slowGit = async (...args: string[]): Promise<string> =>
      mustSucceed(
        `git ${args[0]}`,
        await execFile('git', args, { cwd: slow, env: fixtureEnv })
      )
    await slowGit('init', '--quiet', '--initial-branch=main')
    writeFileSync(join(slow, 'README.md'), 'slow\n')
    await slowGit('add', '.')
    await slowGit('commit', '--quiet', '--no-gpg-sign', '-m', 'first')
    const throttle = join(base, 'throttle.js')
    writeFileSync(
      throttle,
      `let queue = Promise.resolve()
process.stdin.on('data', chunk => {
  queue = queue.then(async () => {
    for (let at = 0; at < chunk.length; at += 2048) {
      process.stdout.write(chunk.subarray(at, at + 2048))
      await new Promise(resolve => setTimeout(resolve, 12))
    }
  })
})
`
    )
    const uploadPack = join(base, 'slow-upload-pack')
    writeFileSync(
      uploadPack,
      `#!/bin/sh\ngit upload-pack "$@" | "${process.execPath}" "${throttle}"\n`
    )
    chmodSync(uploadPack, 0o755)
    // How long the run's fetches may go with nothing written: under the
    // pack's 9 s, and far over the pauses of a git on a loaded machine.
    let idleMs = 7000
    const ctx = {
      ...contextOf(
        async (file, args, options) =>
          await execFile(
            file,
            args,
            options?.idleMs == null ? options : { ...options, idleMs }
          )
      ),
      remoteFor: () => slow
    }
    const path = await fetchOrigin(ctx, MODULE)
    mustSucceed(
      'git config',
      await execFile(
        'git',
        ['config', 'remote.origin.uploadpack', uploadPack],
        { cwd: path, env: fixtureEnv }
      )
    )
    for (let i = 0; i < 300; i++)
      writeFileSync(join(slow, `blob-${i}`), randomBytes(5000))
    await slowGit('add', '.')
    await slowGit('commit', '--quiet', '--no-gpg-sign', '-m', 'many')
    const tip = (await slowGit('rev-parse', 'HEAD')).trim()
    const started = Date.now()
    await fetchOrigin(ctx, MODULE)
    // Well past the idle time, so a fetch silent while its pack arrives
    // would have been killed:
    assert.ok(Date.now() - started > idleMs, `took ${Date.now() - started} ms`)
    assert.equal(await branchTip(ctx, MODULE, 'main'), tip)

    // A source that never answers writes nothing, and is killed:
    writeFileSync(uploadPack, '#!/bin/sh\nexec sleep 20\n')
    idleMs = 500
    await assert.rejects(
      fetchOrigin(ctx, MODULE),
      /git wrote nothing for 500 ms/
    )
  })

  it('says a maintenance that fails, and keeps the fetch before it', async () => {
    const lines: string[] = []
    const ctx = {
      ...contextOf(async (file, args, options) =>
        args.join(' ') === MAINTENANCE.join(' ')
          ? {
              code: 1,
              stdout: '',
              stderr: 'fatal: write error: No space left on device\n'
            }
          : await execFile(file, args, options)
      ),
      say: (line: string) => lines.push(line)
    }
    const path = await fetchOrigin(ctx, MODULE)
    assert.equal(path, join(ctx.dir, `${MODULE}.git`))
    assert.equal(await resolveRef(ctx, MODULE, 'jon/fix'), fix)
    const said = `module cache: git maintenance in ${path} failed (exit 1): fatal: write error: No space left on device`
    assert.deepEqual(
      lines.filter(line => line.includes('maintenance')),
      [said, said]
    )
  })

  it('kills a maintenance at its limit with the gc it started, and removes the lock it left, so the next one runs', async () => {
    const maintained = join(base, 'maintained')
    mkdirSync(maintained)
    fixtureGit(maintained, 'init', '--quiet', '--initial-branch=main')
    let commits = 0
    const commit = (): void => {
      commits++
      writeFileSync(join(maintained, `f${commits}`), `${commits}\n`)
      fixtureGit(maintained, 'add', `f${commits}`)
      fixtureGit(maintained, 'commit', '--quiet', '-m', `c${commits}`)
    }
    commit()
    const gcPid = join(base, 'maintained-gc.pid')
    let stalls = true
    const lines: string[] = []
    const ctx: CacheContext = {
      ...contextOf(async (file, args, options) => {
        if (!stalls || args.join(' ') !== MAINTENANCE.join(' '))
          return await execFile(file, args, options)
        // As git's maintenance does, it takes its lock and starts a gc,
        // which here runs past the maintenance's limit:
        return await execFile(
          'sh',
          [
            '-c',
            `: > objects/maintenance.lock; sleep 30 & echo $! > ${gcPid}; wait`
          ],
          { ...options, timeoutMs: 1000 }
        )
      }),
      remoteFor: () => maintained,
      say: line => lines.push(line)
    }
    let gc: number | undefined
    try {
      const path = await fetchOrigin(ctx, MODULE)
      gc = Number(readFileSync(gcPid, 'utf8').trim())
      const lock = join(path, 'objects', 'maintenance.lock')
      // The gc died with it, and the lock it left is gone, said:
      assert.equal(pidAlive(gc), false)
      assert.equal(existsSync(lock), false)
      assert.deepEqual(
        lines.filter(line => line.includes('maintenance')),
        [
          `module cache: git maintenance in ${path} failed (exit 1): sh timed out after 1000 ms`,
          `module cache: removed ${lock}, which the killed maintenance left, so the next one runs`
        ]
      )
      // So git's own maintenance runs after the next fetches: with its
      // thresholds low, it repacks the packs they leave.
      stalls = false
      fixtureGit(path, 'config', 'gc.autoPackLimit', '2')
      fixtureGit(path, 'config', 'fetch.unpackLimit', '1')
      for (let i = 0; i < 3; i++) {
        commit()
        await fetchOrigin(ctx, MODULE)
      }
      const packs = readdirSync(join(path, 'objects', 'pack')).filter(name =>
        name.endsWith('.pack')
      )
      assert.ok(packs.length <= 2, `${packs.length} packs`)
    } finally {
      if (gc != null && pidAlive(gc)) process.kill(gc, 'SIGKILL')
    }
  })

  it('removes the worktrees of runs that are gone when it adds one, and says a failed removal', async () => {
    const lines: string[] = []
    // Each removal under the lock finds only the worktree's `.git` left:
    const removing: string[][] = []
    const ctx = {
      ...contextOf(async (file, args, options) => {
        if (args[0] === 'worktree' && args[1] === 'remove') {
          const path = args[args.length - 1]
          if (existsSync(path)) removing.push(readdirSync(path))
        }
        return await execFile(file, args, options)
      }),
      say: (line: string) => lines.push(line)
    }
    // A run whose process is gone (a dead pid) left its worktree, with its
    // installed modules:
    const left = await worktree(
      { ...ctx, lock: { runId: 'run-gone', pid: 999999 } },
      MODULE,
      fix,
      'left_Gone'
    )
    mkdirSync(join(left, 'node_modules', 'dep'), { recursive: true })
    writeFileSync(join(left, 'node_modules', 'dep', 'index.js'), '')
    const mine = await worktree(ctx, MODULE, fix, 'mine_Mine')
    assert.equal(existsSync(left), false)
    assert.equal(existsSync(mine), true)
    assert.ok(
      lines.some(line =>
        /^module cache: removing .*left_Gone, left by run run-gone$/.test(line)
      )
    )
    assert.deepEqual(removing, [['.git']])
    // A live run's worktree stays when another is added:
    const other = await worktree(ctx, MODULE, fix, 'other_Live')
    assert.equal(existsSync(mine), true)
    await discardWorktree(ctx, MODULE, other)
    assert.equal(existsSync(other), false)
    assert.deepEqual(removing, [['.git'], ['.git']])
    // A removal that fails is said, naming the path:
    const nowhere = join(ctx.dir, 'worktrees', MODULE, 'never_Made')
    await discardWorktree(ctx, MODULE, nowhere)
    assert.match(
      lines[lines.length - 1],
      new RegExp(
        `^module cache: could not remove ${nowhere} \\(a later run will\\): .*git worktree failed`
      )
    )
    await discardWorktree(ctx, MODULE, mine)
    assert.equal(existsSync(mine), false)
  })

  it("removes a gone run's worktree that git refuses, and goes on", async () => {
    const lines: string[] = []
    const ctx = { ...contextOf(), say: (line: string) => lines.push(line) }
    // A removal cut short: the files and `.git` went, the locked entry stayed.
    const damaged = await worktree(
      { ...ctx, lock: { runId: 'run-cut', pid: 999999 } },
      MODULE,
      fix,
      'cut_Short'
    )
    rmSync(join(damaged, '.git'))
    const mine = await worktree(ctx, MODULE, fix, 'mine_After')
    assert.equal(existsSync(mine), true)
    assert.equal(existsSync(damaged), false)
    // git's refusal is said, with its reason, before the worktree is deleted:
    const refused = lines.filter(line =>
      /^module cache: git refused to remove \S+\/cut_Short \(/.test(line)
    )
    assert.equal(refused.length, 1, lines.join('\n'))
    assert.match(
      refused[0],
      /\(git worktree failed \(exit \d+\): .+\); deleting it$/
    )
    const listed = await gitIn(
      ctx,
      ['worktree', 'list', '--porcelain'],
      join(ctx.dir, `${MODULE}.git`)
    )
    assert.ok(!listed.includes('cut_Short'), listed)
    // So no later run meets it again:
    lines.length = 0
    await worktree(ctx, MODULE, fix, 'mine_Later')
    assert.deepEqual(lines, [])
  })

  it('removes an older runner’s unlocked worktree once it has gone untouched for a day', async () => {
    const ctx = contextOf()
    const clonePath = await clone(ctx, MODULE)
    const tree = (label: string): string => {
      const path = join(ctx.dir, 'worktrees', MODULE, label)
      mkdirSync(join(ctx.dir, 'worktrees', MODULE), { recursive: true })
      return path
    }
    const old = tree('old-label')
    const recent = tree('recent-label')
    for (const path of [old, recent])
      await gitIn(
        ctx,
        ['worktree', 'add', '--detach', '--quiet', path, fix],
        clonePath
      )
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 3600 * 1000)
    utimesSync(old, twoDaysAgo, twoDaysAgo)
    await worktree(ctx, MODULE, fix, 'mine_Now')
    assert.equal(existsSync(old), false)
    assert.equal(existsSync(recent), true)
  })

  it('keeps a live run’s worktree when its clock moves after the run started', async () => {
    const ctx = contextOf()
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const uptime = process.uptime
    // The clock is stepped 30 s ahead once this run has started:
    process.uptime = () => uptime() + 30
    let mine: string
    try {
      mine = await worktree(ctx, MODULE, fix, 'mine_Stepped')
    } finally {
      process.uptime = uptime
    }
    // Adding another worktree reclaims those of gone runs:
    await worktree(ctx, MODULE, fix, 'theirs_Other')
    assert.equal(existsSync(mine), true)
  })

  it("runs a claim once at a time, and passes its holder's failure to its waiters", async () => {
    const lines: string[] = []
    const ctx = contextOf()
    const claimPath = join(ctx.dir, 'claims', 'thing', LOCK_FILE)
    const use = { label: 'thing', step: 'its work', waitMs: 60 * 60 * 1000 }
    assert.equal(
      await claim(ctx, 'thing', use, async () => {
        assert.ok(existsSync(claimPath))
        return 'done'
      }),
      'done'
    )
    assert.equal(existsSync(claimPath), false)
    // A holder that fails records it; a run that waited for the claim
    // meanwhile fails at once with that error, naming the holder's run:
    const clock = fakeClock(new Date().toISOString())
    const timed = { ...ctx, lock: { now: clock.now, pause: clock.pause } }
    let release: () => void = () => {}
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    const holder = claim(
      { ...timed, lock: { ...timed.lock, runId: 'run-holder' } },
      'thing',
      use,
      async () => {
        await held
        throw Object.assign(new Error('the pack broke'), {
          name: 'HarnessFault'
        })
      }
    )
    let worked = false
    const waiter = claim(
      { ...timed, say: (line: string) => lines.push(line) },
      'thing',
      use,
      async () => {
        worked = true
      }
    )
    release()
    await assert.rejects(holder, /the pack broke/)
    await assert.rejects(waiter, (error: Error) => {
      assert.equal(error.name, 'HarnessFault')
      assert.match(
        error.message,
        /^thing: run run-holder failed it at .* while this run waited: the pack broke$/
      )
      return true
    })
    assert.equal(worked, false)
    assert.ok(lines.some(line => line.startsWith('thing: waiting for run')))
    // A run that asks for the claim after the failure, though its process
    // began before it, did not wait for it: it does the work itself, and
    // its success clears the record:
    await clock.pause(1000)
    assert.equal(await claim(timed, 'thing', use, async () => 'again'), 'again')
    assert.equal(
      existsSync(join(ctx.dir, 'claims', 'thing', 'failed.json')),
      false
    )
    // A Mason refusal keeps its status:
    await assert.rejects(
      claim(timed, 'mason', use, async () => {
        throw Object.assign(new Error('refused'), {
          name: 'MasonError',
          status: 409
        })
      })
    )
    const failure = JSON.parse(
      readFileSync(join(ctx.dir, 'claims', 'mason', 'failed.json'), 'utf8')
    )
    assert.equal(failure.status, 409)
  })

  it("blocks a holder and its waiter on the master's own refusal", async () => {
    for (const status of [404, 409, 422]) {
      const ctx = contextOf()
      const timed = { ...ctx, lock: { pollMs: 5 } }
      const use = {
        label: 'mason',
        step: 'its request',
        waitMs: 60 * 60 * 1000
      }
      const fake = fakeMason()
      fake.fault = () => status
      const master = await fake.master({ retryDelays: [] })
      let release: () => void = () => {}
      const held = new Promise<void>(resolve => {
        release = resolve
      })
      const holder = claim(timed, 'mason', use, async () => {
        await held
        await master.call(async client => await client.runs.list())
      })
      const waiter = claim(timed, 'mason', use, async () => undefined)
      release()
      for (const run of [holder, waiter])
        await assert.rejects(run, (error: Error) => {
          assert.equal(statusOf(error), 'blocked')
          assert.match(error.message, new RegExp(`gateway ${status}`))
          return true
        })
      assert.equal(fake.requests.length, 1)
    }
  })

  it("passes the holder's Mason status to a waiter, and keeps a claim's own wait", async () => {
    const ctx = contextOf()
    const use = { label: 'mason', step: 'its request', waitMs: 60 * 60 * 1000 }
    const clock = fakeClock(new Date().toISOString())
    const timed = { ...ctx, lock: { now: clock.now, pause: clock.pause } }
    let release: () => void = () => {}
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    const holder = claim(timed, 'mason', use, async () => {
      await held
      throw Object.assign(new Error('Mason refused the run'), {
        name: 'MasonError',
        status: 409
      })
    })
    const waiter = claim(timed, 'mason', use, async () => 'never')
    release()
    await assert.rejects(holder, /Mason refused the run/)
    await assert.rejects(waiter, (error: Error & { status?: number }) => {
      assert.equal(error.name, 'MasonError')
      assert.equal(error.status, 409)
      assert.equal(statusOf(error), 'blocked')
      return true
    })
    // The context's lock options never replace a claim's own wait:
    const live = contextOf()
    const liveClock = fakeClock()
    const dir = join(live.dir, 'claims', 'held')
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, LOCK_FILE),
      JSON.stringify({ runId: 'run-other', pid: 4242, at: clock.now() })
    )
    await assert.rejects(
      claim(
        {
          ...live,
          lock: {
            waitMs: 1000,
            alive: () => true,
            now: liveClock.now,
            pause: liveClock.pause
          }
        },
        'held',
        { label: 'held', step: 'its work', waitMs: 5 * 60 * 1000 },
        async () => 'never'
      ),
      /locked by run run-other .*waited 5 minutes/
    )
    assert.ok(liveClock.elapsed() >= 5 * 60 * 1000)
  })

  it("records no failure of the holder's own setup, so a waiter runs its own checks", async () => {
    const ctx = contextOf()
    const use = { label: 'thing', step: 'its work', waitMs: 60 * 60 * 1000 }
    const failedPath = join(ctx.dir, 'claims', 'setup', 'failed.json')
    let release: () => void = () => {}
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    const holder = claim(ctx, 'setup', use, async () => {
      await held
      await ownSetup(async () => {
        throw new Blocked('this Mac lacks ANDROID_HOME')
      })
    })
    const waiter = claim(
      { ...ctx, lock: { pollMs: 10 } },
      'setup',
      use,
      async () => 'built'
    )
    release()
    await assert.rejects(holder, /lacks ANDROID_HOME/)
    assert.equal(await waiter, 'built')
    assert.equal(existsSync(failedPath), false)
  })

  it("records no failure of a holder's look, so a run that waited looks itself", async () => {
    const ctx = contextOf()
    const use = { label: 'thing', step: 'its work', waitMs: 60 * 60 * 1000 }
    const failedPath = join(ctx.dir, 'claims', 'look', 'failed.json')
    let release: () => void = () => {}
    const held = new Promise<void>(resolve => {
      release = resolve
    })
    const holder = claim(ctx, 'look', use, async () => {
      await held
      await ownLook(async () => {
        throw new Error('socket hang up')
      })
    })
    const waiter = claim(
      { ...ctx, lock: { pollMs: 10 } },
      'look',
      use,
      async () => 'found'
    )
    release()
    await assert.rejects(holder, /socket hang up/)
    assert.equal(await waiter, 'found')
    assert.equal(existsSync(failedPath), false)
  })

  it('reads an unreadable failure record as none, and never loses the holder’s error to its write', async () => {
    const lines: string[] = []
    const ctx = { ...contextOf(), say: (line: string) => lines.push(line) }
    const use = { label: 'thing', step: 'its work', waitMs: 60 * 60 * 1000 }
    const dir = join(ctx.dir, 'claims', 'torn')
    const failedPath = join(dir, 'failed.json')
    // A record a full disk or a kill cut short:
    mkdirSync(dir, { recursive: true })
    writeFileSync(failedPath, '{"runId":"run-x","at":"20')
    assert.equal(await claim(ctx, 'torn', use, async () => 'done'), 'done')
    assert.ok(
      lines.includes(`thing: removing ${failedPath}, which cannot be read`)
    )
    assert.equal(existsSync(failedPath), false)
    // A record that cannot be written is said; the holder's error stands:
    try {
      await assert.rejects(
        claim(ctx, 'torn', use, async () => {
          chmodSync(dir, 0o500)
          throw new Error('the pack broke')
        }),
        /^Error: the pack broke$/
      )
    } finally {
      chmodSync(dir, 0o700)
    }
    assert.ok(
      lines.some(line =>
        line.startsWith(
          `thing: could not record this run's failure in ${failedPath}: `
        )
      )
    )
    assert.deepEqual(
      readdirSync(dir).filter(name => name.startsWith('failed.json.')),
      []
    )
  })

  it('never sets an http.extraheader on any git call', async () => {
    const { exec, calls } = recording()
    const ctx = contextOf(exec)
    assert.equal(await resolveRef(ctx, MODULE, 'jon/fix'), fix)
    await clone(ctx, MODULE)
    await showFile(ctx, MODULE, fix, 'fix.txt')
    assert.ok(calls.length > 3)
    for (const call of calls) {
      const env = call.options?.env ?? {}
      assert.equal(
        Object.values(env).some(
          value => value?.includes('extraheader') === true
        ),
        false
      )
    }
  })
})
