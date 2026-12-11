// The runner came from edge-tester's `src/e2e` at SRC. Each file here equals
// its source once the source's relative import specifiers are pointed at the
// files' new places and the paths it names are written as this tree's, but for
// the allowances below. EDGE_TESTER_CHECKOUT names an edge-tester checkout that
// holds SRC; without it the comparison is skipped.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, posix, relative } from 'node:path'
import { describe, it } from 'node:test'

export const SRC = '23c017f62663e35f413331b35e10f66bb29efd83'

const ROOT = join(__dirname, '..', '..')

/** The source files that land in a folder of their own. */
const COMPOSITIONS = [
  'compositions.ts',
  'compositions.test.ts',
  'cache.ts',
  'cache.test.ts',
  'modules.json'
]

/** Where a source file (`src/e2e/…`) lands in this tree. */
export function newPathOf(old: string): string {
  const rel = old.replace(/^src\/e2e\//, '')
  if (rel === old) throw new Error(`${old} is not under src/e2e`)
  if (rel === 'scan.test.ts') return 'e2e/runner/hygiene.test.ts'
  if (COMPOSITIONS.includes(rel) || rel.startsWith('build/'))
    return `e2e/runner/compositions/${rel}`
  return `e2e/runner/${rel}`
}

/**
 * Files that differ from their source by more than the normalisation, each
 * with the reason. Every other file must match.
 */
export const ALLOWANCES: Record<string, string> = {
  'e2e/runner/hygiene.test.ts':
    'scan.test.ts, widened to the publish rules of a public repository',
  'e2e/runner/gitignore.test.ts': "checks edge-react-gui's .gitignore",
  'e2e/runner/stacks/servers.json':
    'the rates server pinned at its branch head (the source pin is on a backup branch only)'
}

const SPECIFIER =
  /(\bfrom\s+|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)(['"])(\.{1,2}\/[^'"]*)\2/g

/** A relative specifier, from the old file, pointed at the target's new place. */
function respecify(old: string, spec: string, files: Set<string>): string {
  const target = posix.normalize(posix.join(posix.dirname(old), spec))
  const found = [target, `${target}.ts`, `${target}/index.ts`].find(path =>
    files.has(path)
  )
  if (found == null) {
    if (!target.startsWith('src/e2e/'))
      throw new Error(`${old} imports ${spec}, outside src/e2e`)
    return spec
  }
  const suffix = found.slice(target.length)
  const moved = newPathOf(found)
  const bare = moved.slice(0, moved.length - suffix.length)
  const next = posix.relative(posix.dirname(newPathOf(old)), bare)
  return next.startsWith('.') ? next : `./${next}`
}

/** The paths a file names, as this tree's. */
const PATHS: Array<[RegExp, string]> = [
  [/src\/e2e\/scan\.test\.ts/g, 'e2e/runner/hygiene.test.ts'],
  [/src\/e2e\/build\//g, 'e2e/runner/compositions/build/'],
  [
    /src\/e2e\/(compositions|cache)((?:\.test)?\.ts)/g,
    'e2e/runner/compositions/$1$2'
  ],
  [/src\/e2e\/modules\.json/g, 'e2e/runner/compositions/modules.json'],
  [/src\/e2e\b/g, 'e2e/runner']
]

/** A source file's text as it reads in this tree. */
export function normalized(
  old: string,
  text: string,
  files: Set<string>
): string {
  let out = text
  if (old.endsWith('.ts'))
    out = out.replace(
      SPECIFIER,
      (_match, lead: string, quote: string, spec: string) =>
        `${lead}${quote}${respecify(old, spec, files)}${quote}`
    )
  for (const [pattern, replacement] of PATHS)
    out = out.replace(pattern, replacement)
  return out
}

/** The source files at SRC, as `src/e2e/…` paths. */
export function sourceFiles(checkout: string): string[] {
  return execFileSync(
    'git',
    ['-C', checkout, 'ls-tree', '-r', '--name-only', SRC, 'src/e2e'],
    { encoding: 'utf8' }
  )
    .split('\n')
    .filter(line => line !== '')
}

export function sourceText(checkout: string, old: string): string {
  return execFileSync('git', ['-C', checkout, 'show', `${SRC}:${old}`], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  })
}

/** Every file under e2e/runner, as repository paths. */
function runnerFiles(dir = join(ROOT, 'e2e', 'runner')): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name)
    return entry.isDirectory()
      ? runnerFiles(path)
      : [relative(ROOT, path).split('\\').join('/')]
  })
}

const CHECKOUT = process.env.EDGE_TESTER_CHECKOUT ?? ''

describe('the copy from src/e2e', () => {
  it('places every source folder', () => {
    assert.equal(newPathOf('src/e2e/run.ts'), 'e2e/runner/run.ts')
    assert.equal(
      newPathOf('src/e2e/build/mason.ts'),
      'e2e/runner/compositions/build/mason.ts'
    )
    assert.equal(
      newPathOf('src/e2e/modules.json'),
      'e2e/runner/compositions/modules.json'
    )
    assert.equal(
      newPathOf('src/e2e/stacks/settings/layout.ts'),
      'e2e/runner/stacks/settings/layout.ts'
    )
    assert.equal(newPathOf('src/e2e/scan.test.ts'), 'e2e/runner/hygiene.test.ts')
    assert.throws(() => newPathOf('runTests.ts'))
  })

  it('points a specifier at the moved file', () => {
    const files = new Set([
      'src/e2e/run.ts',
      'src/e2e/cache.ts',
      'src/e2e/errors.ts',
      'src/e2e/build/mason.ts',
      'src/e2e/classes.json'
    ])
    assert.equal(
      normalized(
        'src/e2e/run.ts',
        "import { a } from './cache'\nimport b from './classes.json'\nconst c = require('./build/mason')\n",
        files
      ),
      "import { a } from './compositions/cache'\nimport b from './classes.json'\nconst c = require('./compositions/build/mason')\n"
    )
    assert.equal(
      normalized(
        'src/e2e/build/mason.ts',
        "import { x } from '../errors'\nimport { y } from '../cache'\n// see src/e2e/build/mason.ts and src/e2e/README.md\n",
        files
      ),
      "import { x } from '../../errors'\nimport { y } from '../cache'\n// see e2e/runner/compositions/build/mason.ts and e2e/runner/README.md\n"
    )
    assert.throws(
      () => normalized('src/e2e/run.ts', "import '../../util'\n", files),
      /outside src\/e2e/
    )
  })

  it(
    'holds each source file, unchanged but for the normalisation',
    { skip: CHECKOUT === '' ? 'EDGE_TESTER_CHECKOUT is not set' : false },
    () => {
      assert.ok(existsSync(CHECKOUT), `no checkout at ${CHECKOUT}`)
      const olds = sourceFiles(CHECKOUT)
      const files = new Set(olds)
      const expected = olds.map(newPathOf)
      const here = runnerFiles().filter(path => path !== 'e2e/runner/copy.test.ts')
      assert.deepEqual([...here].sort(), [...expected].sort())
      for (const old of olds) {
        const path = newPathOf(old)
        if (ALLOWANCES[path] != null) continue
        assert.equal(
          readFileSync(join(ROOT, path), 'utf8'),
          normalized(old, sourceText(CHECKOUT, old), files),
          `${path} differs from ${old}`
        )
      }
    }
  )

  it(
    'pins only the rates server differently in stacks/servers.json',
    { skip: CHECKOUT === '' ? 'EDGE_TESTER_CHECKOUT is not set' : false },
    () => {
      const old = JSON.parse(
        sourceText(CHECKOUT, 'src/e2e/stacks/servers.json')
      )
      const now = JSON.parse(
        readFileSync(join(ROOT, 'e2e/runner/stacks/servers.json'), 'utf8')
      )
      assert.equal(now.rates.commit, '91a2f4d65e36eb806f1611680d766c640753e91c')
      assert.deepEqual(
        { ...now, rates: { ...now.rates, commit: old.rates.commit } },
        old
      )
    }
  )
})
