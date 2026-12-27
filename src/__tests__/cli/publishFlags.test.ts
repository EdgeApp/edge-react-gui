import { describe, expect, it } from '@jest/globals'
import { spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'

import { NPM_LOCK_ARGS } from '../../../scripts/buildCliRelease'
import { CLI_PACKAGE_FILES, CLI_SIGNER_FILE } from '../../cli/npmMeta'

const ROOT = path.resolve(__dirname, '../../..')
const source = fs.readFileSync(path.join(ROOT, 'scripts/publishCli.ts'), 'utf8')
const guide = fs.readFileSync(path.join(ROOT, 'docs/EDGE_CLI.md'), 'utf8')

/**
 * That the script still routes its decisions through the tested module.
 *
 * `publishArgs.test.ts` is where the decisions themselves are asserted, by
 * running them from `scripts/util/publishArgs.ts`. This script does its work
 * at module scope and cannot be imported, so what is checked here is that it
 * has not grown a second copy of them, which is the only way the two could
 * disagree.
 */
describe('publishCli delegates its decisions', () => {
  it('parses its flags through publishArgs', () => {
    expect(source).toContain("from './util/publishArgs'")
    expect(source).toContain('parsePublishFlags(argv)')
  })

  it('takes the packed file list and the signed decision from it', () => {
    expect(source).toContain('packedFilesFor({')
    expect(source).toContain('isSignedPublish({')
    // The addon is not in the default allowlist, which is what makes
    // `packedFilesFor` a decision rather than a formality.
    expect(CLI_PACKAGE_FILES).not.toContain(CLI_SIGNER_FILE)
  })

  it('asks each phase\u2019s refusal at that phase', () => {
    // Two functions, not one called twice. With one, each call would have to
    // fabricate the inputs for the checks that do not apply to it yet: the
    // pre-build call a `packedFiles`, so the allowlist check cannot fire
    // before a manifest exists, and the staged call a clean tree, so the
    // dirty check cannot fire twice. Which refusals a call could reach would
    // then be decided by arguments that are not facts.
    expect(source).toContain('preBuildRefusal({')
    expect(source).toContain('stagedManifestRefusal({')
    expect(source.split('preBuildRefusal({').length - 1).toBe(1)
    expect(source.split('stagedManifestRefusal({').length - 1).toBe(1)
    // And the pre-build phase judges the tree, which is the guard on the
    // one action the script says cannot be undone.
    expect(source).toContain('readTreeState()')
  })

  it('keeps no second copy of the rules it delegates', () => {
    // Shapes of the rules `publishArgs.ts` owns. A reader adding one back
    // locally is how the script and the module would drift apart.
    expect(source).not.toMatch(/value\.startsWith\('--'\)/)
    expect(source).not.toMatch(
      /manifest\.files = \[\.\.\.CLI_PACKAGE_FILES, CLI_SIGNER_FILE\]/
    )
  })

  it('still stops before publishing when --out was given', () => {
    // The gate a valueless `--out` must not slip past.
    expect(source).toContain('stopping before publish')
    expect(source).toMatch(/npm publish|'publish'/)
  })

  it('asks whether npm would prepare a git source before it publishes', () => {
    expect(source).toMatch(
      /preparedGitRefusal\(\{[\s\S]*preparedGitSources\([\s\S]*if \(preparedRefusal != null\) throw[\s\S]*run\('npm', publishArgs, stage\)/
    )
  })

  it('refuses a publish while the npm route is closed, before it runs anything', () => {
    // The real script, where `npm` and `git` only record that they were run,
    // so nothing could be published whatever it did.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'publish-cli-'))
    try {
      const ran = path.join(dir, 'ran')
      for (const name of ['npm', 'git', 'node']) {
        const stub = `#!/bin/sh\necho "${name} $*" >> '${ran}'\nexit 1\n`
        fs.writeFileSync(path.join(dir, name), stub, { mode: 0o755 })
      }
      const { status, stderr } = spawnSync(
        process.execPath,
        ['-r', 'sucrase/register', 'scripts/publishCli.ts'],
        { cwd: ROOT, encoding: 'utf8', env: { ...process.env, PATH: dir } }
      )
      expect(stderr).toContain(
        'Refusing to publish to npm: the CLI is released'
      )
      expect(status).toBe(1)
      expect(fs.existsSync(ran)).toBe(false)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('takes the README’s header, and whether the route is open, from it', () => {
    expect(source).toMatch(
      /const header = readmeHeader\(\{\n +meta: CLI_PACKAGE_META,\n +npmRouteOpen: NPM_ROUTE_OPEN,\n +signed\n\}\)/
    )
    expect(source).toContain("'README.md'), header + guide)")
    expect(source).toContain('NPM_ROUTE_OPEN ? closedRouteClaims(guide) : []')
  })
})

describe('the published package installs no code of its own choosing', () => {
  it('tells every reader to install with scripts off, by npm and by npx', () => {
    // The guide's line, which publish:cli refuses to publish without. The
    // README header's two commands are in publishArgs.test.ts.
    expect(guide).toContain(
      'npm install -g @edgeapp/cli --omit=peer --ignore-scripts --legacy-peer-deps'
    )
    expect(guide).toContain(
      'npx --omit=peer --ignore-scripts --legacy-peer-deps @edgeapp/cli'
    )
    expect(guide).not.toMatch(/npm install -g @edgeapp\/cli --omit=peer +#/)
  })

  it('publishes the app’s tree, checked against its lock, as npm-shrinkwrap.json', () => {
    expect(CLI_PACKAGE_FILES).toContain('npm-shrinkwrap.json')
    // Seeded with the app's lock and overrides, locked with the release
    // build's arguments, then checked entry by entry against that lock.
    expect(source).toMatch(
      /rmSync\(path\.join\(stage, name\)[\s\S]*copyFileSync\(APP_LOCK, path\.join\(stage, 'package-lock\.json'\)\)[\s\S]*manifest\.overrides = appOverrides[\s\S]*run\('npm', NPM_LOCK_ARGS, stage\)[\s\S]*renameSync[\s\S]*\nwriteManifest\(\)\n[\s\S]*'scripts\/cliShrinkwrap\.ts', stage, APP_LOCK/
    )
    // Its last step tries the install, so the stage is packed as it left it.
    const [, afterCheck] = source.split(
      "'scripts/cliShrinkwrap.ts', stage, APP_LOCK"
    )
    expect(afterCheck).toContain("run('npm', publishArgs, stage)")
    expect(afterCheck).not.toMatch(
      /writeManifest|\b(?:write|append|copy|cp|rename|rm|unlink|truncate|chmod|mkdir|symlink|link|createWriteStream)\w*\(/
    )
    expect(NPM_LOCK_ARGS).toContain('--legacy-peer-deps')
  })
})
