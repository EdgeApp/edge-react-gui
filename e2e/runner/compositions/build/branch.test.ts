import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { before, describe, it } from 'node:test'

import type { Exec, ExecOptions } from '../../exec'
import { forgetAll, hide } from '../../redact'
import {
  fakeRegistry,
  FIXTURE_GIT_ENV,
  fixtureGit,
  type ModuleWorld,
  moduleWorld,
  scriptedExec
} from '../../test/fakes'
import { lockChecked } from '../../test/lockChecks'
import {
  type CacheContext,
  NETWORK_IDLE_MS,
  NETWORK_TIMEOUT_MS
} from '../cache'
import {
  buildBranchOf,
  type Composition,
  compositionHash,
  newRunId,
  parseWiths,
  resolveComposition
} from '../compositions'
import {
  type BranchContext,
  checkPushAccess,
  identifierOfBranch,
  PRUNE_BATCH,
  pruneBuilds,
  pushBuildBranch
} from './branch'
import { type PackPlan, planPacks } from './packs'

const TOKEN = 'ghp_scottyFetchNotReal0001'
const DAY = 24 * 3600 * 1000
const NOW = new Date('2026-12-01T10:00:00Z')

let world: ModuleWorld
before(() => {
  world = moduleWorld()
})

interface Setup {
  ctx: BranchContext
  exec: ReturnType<typeof scriptedExec>
  lines: string[]
  composition: Composition
  plan: PackPlan
  hash: string
  branch: string
  /** The branch's `<run4>`, which labels its worktree. */
  run4: string
}

async function setup(withs = ['edge-core-js=2.57.0']): Promise<Setup> {
  const exec = scriptedExec()
  const lines: string[] = []
  const cache: CacheContext = {
    ...world.cache(undefined, TOKEN),
    exec: exec.exec
  }
  const fetchFn = fakeRegistry(world.registry).fetchFn
  const composition = await resolveComposition(
    { cache, exec: exec.exec, fetchFn },
    parseWiths(['edge-react-gui=paul/e2eStackSwitch', ...withs])
  )
  const plan = await planPacks(
    { cache, fetchFn, publicBase: 'https://balls.edge.app' },
    composition
  )
  const hash = compositionHash(
    composition.gui.commit,
    plan.modules.map(m => [m.module, m.value])
  )
  const run4 = newRunId()
  return {
    exec,
    lines,
    composition,
    plan,
    hash,
    branch: buildBranchOf(composition, plan.modules, hash, run4),
    run4,
    ctx: {
      cache,
      exec: exec.exec,
      env: { ...FIXTURE_GIT_ENV },
      say: line => lines.push(hide(line)),
      now: () => NOW
    }
  }
}

const originGit = (...args: string[]): string =>
  fixtureGit(world.origins['edge-react-gui'], ...args)

/** The calls that reach origin, which must carry no token. */
function assertNoToken(exec: Setup['exec'], lines: string[]): void {
  const pushes = exec.calls.filter(
    call => call.file === 'git' && call.args[0] === 'push'
  )
  assert.ok(pushes.length > 0)
  for (const call of pushes) {
    assert.ok(!call.args.join(' ').includes(TOKEN))
    for (const [name, value] of Object.entries(call.env ?? {})) {
      // No config carries a header (gitEnv sets maintenance.auto alone):
      if (name.startsWith('GIT_CONFIG_KEY_'))
        assert.equal(value, 'maintenance.auto', name)
      assert.ok(!String(value).includes(TOKEN), name)
      assert.ok(
        !String(value).includes(
          Buffer.from(`x-access-token:${TOKEN}`).toString('base64')
        ),
        name
      )
    }
    assert.equal(call.env?.GIT_TERMINAL_PROMPT, '0')
  }
  for (const line of lines) assert.ok(!line.includes(TOKEN))
}

describe('the build branch', () => {
  it('commits only the pinned package.json and lockfile, and pushes with no token', async () => {
    forgetAll()
    const { ctx, exec, lines, composition, plan, hash, branch, run4 } =
      await setup()
    assert.match(
      branch,
      /^e2e-build_paul_e2eStackSwitch_[0-9a-f]{8}_[1-9A-HJ-NP-Za-km-z]{4}$/
    )
    await checkPushAccess(ctx, composition.gui.commit, branch)
    const pushed = await pushBuildBranch(ctx, {
      composition,
      plan,
      hash,
      branch,
      run4
    })
    assert.equal(pushed.pushed, true)
    assert.equal(originGit('rev-parse', `refs/heads/${branch}`), pushed.commit)
    assert.equal(
      originGit('rev-parse', `${pushed.commit}^`),
      composition.gui.commit
    )
    assert.equal(
      originGit('show', '--name-only', '--format=', pushed.commit),
      'package-lock.json\npackage.json'
    )
    const pkg = JSON.parse(originGit('show', `${pushed.commit}:package.json`))
    assert.equal(pkg.dependencies['edge-core-js'], '2.57.0')
    assert.equal(pkg.peerDependencies['zcash-native'], '*')
    // The machine's own identity (here the fixture's environment) commits:
    // the runner adds no author or committer of its own.
    assert.equal(
      originGit('log', '-1', '--format=%an <%ae>|%cn <%ce>', pushed.commit),
      'Test <test@example.com>|Test <test@example.com>'
    )
    const commit = exec.calls.find(
      call => call.file === 'git' && call.args[0] === 'commit'
    )
    assert.ok(commit != null)
    assert.ok(!commit.args.some(arg => arg.startsWith('--author')))
    for (const key of [
      'GIT_AUTHOR_NAME',
      'GIT_AUTHOR_EMAIL',
      'GIT_COMMITTER_NAME',
      'GIT_COMMITTER_EMAIL'
    ]) {
      assert.equal(commit.env?.[key], ctx.env[key], key)
    }
    const message = originGit('log', '-1', '--format=%B', pushed.commit)
    assert.equal(
      message,
      [
        'e2e build paul_e2eStackSwitch',
        '',
        `edge-react-gui paul/e2eStackSwitch owner paul ${composition.gui.commit}`,
        'edge-core-js 2.57.0 owner none - npm:2.57.0',
        '',
        `Composition ${hash}`
      ].join('\n')
    )
    assertNoToken(exec, lines)
    const url = fixtureGit(
      join(ctx.cache.dir, 'edge-react-gui.git'),
      'config',
      'remote.origin.url'
    )
    assert.ok(!url.includes(TOKEN))
    // The worktree is gone:
    assert.ok(
      !existsSync(
        join(
          ctx.cache.dir,
          'worktrees',
          'edge-react-gui',
          `build-${hash.slice(0, 8)}`
        )
      )
    )
    assert.equal(identifierOfBranch(branch), 'paul_e2eStackSwitch')
    // A branch from before run ids, and one whose identifier ends like a hash:
    assert.equal(
      identifierOfBranch('e2e-build_paul_e2eStackSwitch_0e5ac28a'),
      'paul_e2eStackSwitch'
    )
    assert.equal(
      identifierOfBranch('e2e-build_paul_x_0e5ac28a_0e5a_abcdef01_Zz9a'),
      'paul_x_0e5ac28a_0e5a'
    )
  })

  it('blocks a machine whose credentials cannot push', async () => {
    const { ctx, exec, composition, branch } = await setup()
    exec.gitAnswers.push({
      match: 'push --dry-run',
      result: {
        code: 128,
        stdout: '',
        stderr: 'remote: denied\nfatal: Authentication failed for origin'
      }
    })
    await assert.rejects(
      checkPushAccess(ctx, composition.gui.commit, branch),
      (error: Error) => {
        assert.equal(error.name, 'Blocked')
        assert.equal(
          error.message,
          "this machine's git credentials cannot push to EdgeApp/edge-react-gui: fatal: Authentication failed for origin"
        )
        return true
      }
    )
  })

  it('answers pushed: false when another machine pushed the branch first', async () => {
    const { ctx, composition, plan, hash, branch, run4 } = await setup([
      'edge-core-js=2.57.0',
      'edge-login-ui-rn=3.1.0'
    ])
    const theirs = world.pushGui(branch, { 'theirs.txt': 'theirs\n' })
    const pushed = await pushBuildBranch(ctx, {
      composition,
      plan,
      hash,
      branch,
      run4
    })
    assert.equal(pushed.pushed, false)
    assert.equal(originGit('rev-parse', `refs/heads/${branch}`), theirs)
  })

  it('commits a pin that changes neither file', async () => {
    const { ctx, exec, composition, plan, hash, run4 } = await setup()
    const branch = `e2e-build_empty_${hash.slice(0, 8)}`
    const inner = exec.exec
    const noLockChange: Exec = async (file, args, options) =>
      file === 'npm'
        ? { code: 0, stdout: '', stderr: '' }
        : await inner(file, args, options)
    const pushed = await pushBuildBranch(
      { ...ctx, exec: noLockChange },
      { composition, plan: { ...plan, rootPins: {} }, hash, branch, run4 }
    )
    assert.equal(pushed.pushed, true)
    assert.equal(
      originGit('rev-parse', `${pushed.commit}^`),
      composition.gui.commit
    )
    assert.equal(
      originGit('show', '--name-only', '--format=', pushed.commit),
      ''
    )
  })

  it('removes the worktree after a failed install, commit or push', async () => {
    for (const failing of ['npm', 'commit', 'push']) {
      const { ctx, exec, composition, plan, hash, branch, run4 } = await setup()
      const inner = exec.exec
      const failed: Exec = async (file, args, options) => {
        if (
          (failing === 'npm' && file === 'npm') ||
          (file === 'git' && args[0] === failing)
        )
          return { code: 1, stdout: '', stderr: `${failing} broke` }
        return await inner(file, args, options)
      }
      await assert.rejects(
        pushBuildBranch(
          { ...ctx, exec: failed },
          { composition, plan, hash, branch, run4 }
        ),
        new RegExp(`${failing} broke|git commit failed`)
      )
      assert.ok(
        !existsSync(
          join(
            ctx.cache.dir,
            'worktrees',
            'edge-react-gui',
            `build-${hash.slice(0, 8)}_${run4}`
          )
        ),
        failing
      )
    }
  })
})

describe('the build commit identity', () => {
  /** The fixture environment without its GIT_AUTHOR_* and GIT_COMMITTER_*. */
  function bareEnv(globalConfig: string): NodeJS.ProcessEnv {
    const {
      GIT_AUTHOR_NAME: _authorName,
      GIT_AUTHOR_EMAIL: _authorEmail,
      GIT_COMMITTER_NAME: _committerName,
      GIT_COMMITTER_EMAIL: _committerEmail,
      ...env
    }: NodeJS.ProcessEnv = FIXTURE_GIT_ENV
    return { ...env, GIT_CONFIG_GLOBAL: globalConfig }
  }

  it("commits as the machine's configured git account", async () => {
    const { ctx, composition, plan, hash, branch, run4 } = await setup()
    // A fresh branch: an earlier case pushed this composition's already.
    try {
      originGit('branch', '-D', branch)
    } catch {}
    const config = join(
      mkdtempSync(join(tmpdir(), 'edge-e2e-gitconfig-')),
      'config'
    )
    writeFileSync(
      config,
      '[user]\n\tname = Machine Dev\n\temail = dev@example.com\n'
    )
    ctx.env = bareEnv(config)
    await checkPushAccess(ctx, composition.gui.commit, branch)
    const pushed = await pushBuildBranch(ctx, {
      composition,
      plan,
      hash,
      branch,
      run4
    })
    assert.equal(
      originGit('log', '-1', '--format=%an <%ae>|%cn <%ce>', pushed.commit),
      'Machine Dev <dev@example.com>|Machine Dev <dev@example.com>'
    )
  })

  it('blocks before any work when the machine has no git identity', async () => {
    const { ctx, exec, composition, branch } = await setup()
    ctx.env = bareEnv('/dev/null')
    await assert.rejects(
      checkPushAccess(ctx, composition.gui.commit, branch),
      (error: unknown) =>
        (error as Error).name === 'Blocked' &&
        (error as Error).message.includes('no git identity')
    )
    assert.ok(
      !exec.calls.some(call => call.file === 'git' && call.args[0] === 'push')
    )
  })
})

describe("the GUI clone's lock", () => {
  it('is held for each git write of the build branch, and of a prune', async () => {
    const { ctx, composition, plan, hash, branch, run4 } = await setup()
    const limits: Array<{
      push: string
      idleMs?: number
      timeoutMs?: number
    }> = []
    const timing: Exec = async (file, args, options) => {
      if (args[0] === 'push')
        limits.push({
          push: args.join(' '),
          idleMs: options?.idleMs,
          timeoutMs: options?.timeoutMs
        })
      return await ctx.exec(file, args, options)
    }
    const checked = lockChecked(timing, ctx.cache.dir)
    const locked = {
      ...ctx,
      exec: checked.exec,
      cache: { ...ctx.cache, exec: checked.exec }
    }
    // The push-access dry run, which runs under the composition's claim:
    await checkPushAccess(locked, composition.gui.commit, branch)
    const pushed = await pushBuildBranch(locked, {
      composition,
      plan,
      hash,
      branch,
      run4
    })
    assert.equal(pushed.pushed, true)
    await pruneBuilds(locked)
    assert.deepEqual(checked.unlocked(), [])
    // The npm install between its git steps holds no lock:
    assert.ok(
      checked.work.some(item => item.command.startsWith('npm install')),
      JSON.stringify(checked.work)
    )
    assert.deepEqual(checked.lockedWork(), [])
    const commands = checked.writes.map(write =>
      write.command.split(' ').slice(0, 2).join(' ')
    )
    // Each push, the dry run's included, is killed once it goes
    // NETWORK_IDLE_MS with nothing written, or past NETWORK_TIMEOUT_MS; the
    // build branch's push writes its progress:
    assert.deepEqual(
      limits.map(({ push }) => push.split(' ').slice(0, 3).join(' ')),
      ['push --dry-run --quiet', 'push --quiet --progress']
    )
    for (const limit of limits) {
      assert.equal(limit.idleMs, NETWORK_IDLE_MS, limit.push)
      assert.equal(limit.timeoutMs, NETWORK_TIMEOUT_MS, limit.push)
    }
    for (const command of [
      'worktree add',
      'add package.json',
      'commit --quiet',
      'push --quiet',
      'worktree remove',
      'fetch --progress'
    ])
      assert.ok(commands.includes(command), command)
  })
})

describe('builds prune', () => {
  it('deletes only e2e-build_* branches older than 14 days, with no token', async () => {
    const { ctx, exec, lines } = await setup()
    const pushAged = (branch: string, days: number): void => {
      const date = new Date(NOW.getTime() - days * DAY).toISOString()
      const env = {
        ...FIXTURE_GIT_ENV,
        GIT_COMMITTER_DATE: date,
        GIT_AUTHOR_DATE: date
      }
      execFileSync(
        'git',
        ['checkout', '--quiet', '-B', branch, world.commits.gui],
        { cwd: world.guiWork, env }
      )
      writeFileSync(join(world.guiWork, 'aged.txt'), branch)
      execFileSync('git', ['add', 'aged.txt'], { cwd: world.guiWork, env })
      execFileSync(
        'git',
        ['commit', '--quiet', '--no-gpg-sign', '-m', branch],
        { cwd: world.guiWork, env }
      )
      execFileSync(
        'git',
        ['push', '--quiet', '--force', 'origin', `HEAD:refs/heads/${branch}`],
        { cwd: world.guiWork, env }
      )
      execFileSync('git', ['checkout', '--quiet', 'master'], {
        cwd: world.guiWork,
        env
      })
    }
    pushAged('e2e-build_old_00000001', 20)
    pushAged('e2e-build_young_00000002', 3)
    pushAged('jon/oldFeature', 40)
    // The delete holds the GUI clone's lock, and is killed once it goes
    // NETWORK_IDLE_MS with nothing written, or past NETWORK_TIMEOUT_MS:
    const deleteLimits: Array<Pick<ExecOptions, 'idleMs' | 'timeoutMs'>> = []
    const checked = lockChecked(async (file, args, options) => {
      if (args[0] === 'push' && args.includes('--delete'))
        deleteLimits.push({
          idleMs: options?.idleMs,
          timeoutMs: options?.timeoutMs
        })
      return await ctx.exec(file, args, options)
    }, ctx.cache.dir)
    const result = await pruneBuilds({
      ...ctx,
      exec: checked.exec,
      cache: { ...ctx.cache, exec: checked.exec }
    })
    assert.deepEqual(checked.unlocked(), [])
    assert.ok(checked.writes.some(write => write.command.includes('--delete')))
    assert.deepEqual(deleteLimits, [
      { idleMs: NETWORK_IDLE_MS, timeoutMs: NETWORK_TIMEOUT_MS }
    ])
    assert.deepEqual(result.deleted, ['e2e-build_old_00000001'])
    assert.ok(result.kept >= 1)
    const heads = originGit(
      'for-each-ref',
      '--format=%(refname:strip=2)',
      'refs/heads'
    )
    assert.ok(!heads.includes('e2e-build_old_00000001'))
    assert.ok(heads.includes('e2e-build_young_00000002'))
    assert.ok(heads.includes('jon/oldFeature'))
    assert.ok(lines.includes('deleted e2e-build_old_00000001 (20 days old)'))
    assert.ok(
      lines.some(line => /^builds prune: deleted 1, kept \d+$/.test(line))
    )
    assertNoToken(exec, lines)

    // Every stale branch goes in one push, under one hold of the lock:
    pushAged('e2e-build_older_00000004', 21)
    pushAged('e2e-build_oldest_00000005', 22)
    const before = exec.calls.length
    const again = await pruneBuilds(ctx)
    assert.deepEqual(again.deleted.sort(), [
      'e2e-build_older_00000004',
      'e2e-build_oldest_00000005'
    ])
    const deletes = exec.calls
      .slice(before)
      .filter(call => call.file === 'git' && call.args.includes('--delete'))
    assert.equal(deletes.length, 1)
    assert.ok(PRUNE_BATCH >= 2)

    pushAged('e2e-build_stuck_00000003', 30)
    exec.gitAnswers.push({
      match: '--delete',
      result: { code: 1, stdout: '', stderr: 'protected branch' }
    })
    await assert.rejects(
      pruneBuilds(ctx),
      /^HarnessFault: deleting e2e-build_stuck_00000003 failed: protected branch$/
    )
    exec.gitAnswers.length = 0

    // In batches of two, past the first: a branch another prune deleted
    // meanwhile counts as deleted, and one origin refuses fails alone, with
    // its reason, once every batch has been tried:
    for (let i = 1; i <= 5; i++) pushAged(`e2e-build_b${i}_0000001${i}`, 25)
    const hook = join(world.origins['edge-react-gui'], 'hooks', 'update')
    writeFileSync(
      hook,
      '#!/bin/sh\n[ "$1" = refs/heads/e2e-build_b3_00000013 ] && exit 1\nexit 0\n',
      { mode: 0o755 }
    )
    try {
      let raced = false
      const pushes: string[][] = []
      lines.length = 0
      await assert.rejects(
        pruneBuilds(
          {
            ...ctx,
            exec: async (file, args, options) => {
              if (args.includes('--delete')) {
                pushes.push(args.slice(args.indexOf('--delete') + 1))
                if (!raced) {
                  raced = true
                  originGit(
                    'update-ref',
                    '-d',
                    'refs/heads/e2e-build_b1_00000011'
                  )
                }
              }
              return await ctx.exec(file, args, options)
            }
          },
          2
        ),
        (error: Error) => {
          assert.equal(error.name, 'HarnessFault')
          assert.equal(
            error.message,
            'deleting e2e-build_b3_00000013 failed: [remote rejected] (hook declined)'
          )
          return true
        }
      )
      assert.deepEqual(pushes, [
        ['e2e-build_b1_00000011', 'e2e-build_b2_00000012'],
        ['e2e-build_b2_00000012'],
        ['e2e-build_b3_00000013', 'e2e-build_b4_00000014'],
        ['e2e-build_b5_00000015', 'e2e-build_stuck_00000003']
      ])
      const left = originGit(
        'for-each-ref',
        '--format=%(refname:strip=2)',
        'refs/heads/e2e-build_*'
      )
        .split('\n')
        .filter(branch => /^e2e-build_(b\d|stuck)_/.test(branch))
      assert.deepEqual(left, ['e2e-build_b3_00000013'])
      assert.deepEqual(lines, [
        'deleted e2e-build_b1_00000011 (already gone from origin)',
        'deleted e2e-build_b2_00000012 (25 days old)',
        'deleted e2e-build_b4_00000014 (25 days old)',
        'deleted e2e-build_b5_00000015 (25 days old)',
        'deleted e2e-build_stuck_00000003 (30 days old)',
        lines[5]
      ])
      assert.match(lines[5], /^builds prune: deleted 5, kept \d+$/)
    } finally {
      rmSync(hook, { force: true })
    }
  })
})
