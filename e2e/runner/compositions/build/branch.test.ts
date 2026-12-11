import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { before, describe, it } from 'node:test'

import type { Exec } from '../../exec'
import { forgetAll, hide } from '../../redact'
import {
  fakeRegistry,
  FIXTURE_GIT_ENV,
  fixtureGit,
  type ModuleWorld,
  moduleWorld,
  scriptedExec
} from '../../test/fakes'
import { type CacheContext, worktree } from '../cache'
import {
  buildBranchOf,
  type Composition,
  compositionHash,
  parseWiths,
  resolveComposition
} from '../compositions'
import {
  type BranchContext,
  checkPushAccess,
  identifierOfBranch,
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
  return {
    exec,
    lines,
    composition,
    plan,
    hash,
    branch: buildBranchOf(composition, plan.modules, hash),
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
    const { ctx, exec, lines, composition, plan, hash, branch } = await setup()
    assert.match(
      branch,
      /^e2e-build_paul_e2eStackSwitch_[0-9a-f]{8}_[1-9A-HJ-NP-Za-km-z]{4}$/
    )
    await checkPushAccess(ctx, composition.gui.commit, branch)
    const pushed = await pushBuildBranch(ctx, {
      composition,
      plan,
      hash,
      branch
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
    const { ctx, composition, plan, hash, branch } = await setup([
      'edge-core-js=2.57.0',
      'edge-login-ui-rn=3.1.0'
    ])
    const theirs = world.pushGui(branch, { 'theirs.txt': 'theirs\n' })
    const pushed = await pushBuildBranch(ctx, {
      composition,
      plan,
      hash,
      branch
    })
    assert.equal(pushed.pushed, false)
    assert.equal(originGit('rev-parse', `refs/heads/${branch}`), theirs)
  })

  it('commits a pin that changes neither file, and resets a worktree a failed attempt moved', async () => {
    const { ctx, exec, composition, plan, hash } = await setup()
    const branch = `e2e-build_empty_${hash.slice(0, 8)}`
    const dir = await worktree(
      ctx.cache,
      'edge-react-gui',
      composition.gui.commit,
      `build-${hash.slice(0, 8)}`
    )
    fixtureGit(dir, 'checkout', '--quiet', '--detach', world.commits.guiOld)
    writeFileSync(join(dir, 'package.json'), '{"moved":true}\n')
    const inner = exec.exec
    const noLockChange: Exec = async (file, args, options) =>
      file === 'npm'
        ? { code: 0, stdout: '', stderr: '' }
        : await inner(file, args, options)
    const pushed = await pushBuildBranch(
      { ...ctx, exec: noLockChange },
      { composition, plan: { ...plan, rootPins: {} }, hash, branch }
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
      const { ctx, exec, composition, plan, hash, branch } = await setup()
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
          { composition, plan, hash, branch }
        ),
        new RegExp(`${failing} broke|git commit failed`)
      )
      assert.ok(
        !existsSync(
          join(
            ctx.cache.dir,
            'worktrees',
            'edge-react-gui',
            `build-${hash.slice(0, 8)}`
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
    const { ctx, composition, plan, hash, branch } = await setup()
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
      branch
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
    const result = await pruneBuilds(ctx)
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

    pushAged('e2e-build_stuck_00000003', 30)
    exec.gitAnswers.push({
      match: '--delete',
      result: { code: 1, stdout: '', stderr: 'protected branch' }
    })
    await assert.rejects(
      pruneBuilds(ctx),
      /deleting e2e-build_stuck_00000003 failed: protected branch/
    )
  })
})
