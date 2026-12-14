import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, afterEach, before, describe, it } from 'node:test'

import { Blocked } from '../errors'
import { type Exec, execFile, type ExecOptions, mustSucceed } from '../exec'
import { forgetAll } from '../redact'
import { fakeClock } from '../test/fakeClock'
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
  lockfileHash,
  NETWORK_TIMEOUT_MS,
  remoteOf,
  removeWorktree,
  resolveRef,
  showFile,
  worktree
} from './cache'
import { LOCK_FILE, setLockRunId } from './dirLock'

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
    await assert.rejects(worktree(ctx, MODULE, 'main'), {
      message: 'worktree needs a full commit, not main'
    })
    assert.equal(calls.length, 0)
  })

  it('makes a worktree at a commit once', async () => {
    const { exec, calls } = recording()
    const ctx = contextOf(exec)
    const path = await worktree(ctx, MODULE, fix)
    assert.equal(path, join(ctx.dir, 'worktrees', MODULE, fix))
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
    assert.equal(await worktree(ctx, MODULE, fix), path)
    assert.equal(adds(), 1)
  })

  it('labels a worktree, and removes it', async () => {
    const ctx = contextOf()
    const labelled = await worktree(ctx, MODULE, fix, `${fix}-pabc123`)
    assert.equal(labelled, join(ctx.dir, 'worktrees', MODULE, `${fix}-pabc123`))
    const plain = await worktree(ctx, MODULE, fix)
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

  it('hashes the lockfile', () => {
    const dir = (name: string): string => {
      const path = join(base, 'lock', name)
      mkdirSync(path, { recursive: true })
      return path
    }
    const npm = dir('npm')
    writeFileSync(join(npm, 'package-lock.json'), '{"lockfileVersion":3}')
    writeFileSync(join(npm, 'yarn.lock'), 'ignored')
    const yarn = dir('yarn')
    writeFileSync(join(yarn, 'yarn.lock'), '# yarn lockfile v1')
    const npmHash = lockfileHash(npm)
    const yarnHash = lockfileHash(yarn)
    assert.match(npmHash ?? '', /^[0-9a-f]{16}$/)
    assert.match(yarnHash ?? '', /^[0-9a-f]{16}$/)
    assert.notEqual(npmHash, yarnHash)
    assert.equal(lockfileHash(npm), npmHash)
    assert.equal(lockfileHash(dir('none')), undefined)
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
          ['fetch', '--quiet'],
          ['remote', 'set-url'],
          ['remote', 'set-url'],
          ['fetch', '--quiet'],
          ['worktree', 'list'],
          ['worktree', 'prune'],
          ['worktree', 'add'],
          ['worktree', 'remove']
        ]
      )
      // A fetch under the lock is killed past NETWORK_TIMEOUT_MS:
      const fetches = calls.filter(call => call.args[0] === 'fetch')
      assert.equal(fetches.length, 2)
      for (const call of fetches)
        assert.equal(call.options?.timeoutMs, NETWORK_TIMEOUT_MS)
    } finally {
      setLockRunId(undefined)
    }
  })

  it('removes the worktrees of runs that are gone when it adds one, and says a failed removal', async () => {
    const lines: string[] = []
    const ctx = { ...contextOf(), say: (line: string) => lines.push(line) }
    // A run whose process is gone (a dead pid) left its worktree:
    const left = await worktree(
      { ...ctx, lock: { runId: 'run-gone', pid: 999999 } },
      MODULE,
      fix,
      'left_Gone'
    )
    const mine = await worktree(ctx, MODULE, fix, 'mine_Mine')
    assert.equal(existsSync(left), false)
    assert.equal(existsSync(mine), true)
    assert.ok(
      lines.includes(`module cache: removing ${left}, left by run run-gone`) ||
        lines.some(line =>
          /^module cache: removing .*left_Gone, left by run run-gone$/.test(
            line
          )
        )
    )
    // A live run's worktree stays when another is added:
    const other = await worktree(ctx, MODULE, fix, 'other_Live')
    assert.equal(existsSync(mine), true)
    await discardWorktree(ctx, MODULE, other)
    assert.equal(existsSync(other), false)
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
    // A holder that fails records it; a waiter that began before then fails
    // at once with that error, naming the holder's run:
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
    // A run that begins after the failure tries again, and its success
    // clears the record:
    await clock.pause(1000)
    assert.equal(
      await claim(
        timed,
        'thing',
        { ...use, since: clock.now() },
        async () => 'again'
      ),
      'again'
    )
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
