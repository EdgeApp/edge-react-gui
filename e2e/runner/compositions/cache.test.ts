import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, afterEach, before, describe, it } from 'node:test'

import { Blocked } from '../errors'
import { type Exec, execFile, type ExecOptions, mustSucceed } from '../exec'
import { forgetAll } from '../redact'
import {
  archive,
  branchesWithPrefix,
  branchTip,
  type CacheContext,
  clone,
  fetchOrigin,
  gitEnv,
  GITHUB_OWNER,
  gitIn,
  isAncestor,
  lockfileHash,
  remoteOf,
  removeWorktree,
  resolveRef,
  showFile,
  worktree
} from './cache'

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

  it('clones bare once, then only resets the remote', async () => {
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
    assert.deepEqual(
      calls.map(call => call.args.slice(0, 2)),
      [
        ['clone', '--bare'],
        ['remote', 'set-url']
      ]
    )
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
      calls.filter(call => call.args[0] === 'worktree').length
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
