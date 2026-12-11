// The runner's boundaries and what a public repository may hold, scanned:
//
//   - over every runner file (e2e/runner/**/*.ts but tests and e2e/runner/test/**,
//     whose fakes name both on purpose): no runner file names maestro-d, a
//     native device tool or an admin's machine view; only devices.ts names
//     the test-devices routes or their headers; no module reads keys/ or
//     thirdParty/;
//   - over every file under e2e/runner (code, tests, fakes, README, JSON): no
//     Mason server or its port; no DigitalOcean API route; G-2, no real
//     bucket, Space host (a `fixture-` one aside) or region; G-5, no
//     developer path; no SSH login to root and no bench address; the Mason
//     project of the testing secrets named only in the files that name it
//     today; and, when E2E_HYGIENE_TERMS names a terms file, none of its
//     terms.
//
// The terms file is `{ "terms": [...] }` or one term a line (blank lines and
// lines starting with # skipped). It is never committed: it holds the names
// this scan must not find.
//
// Every pattern is built by concatenation, so this file does not match itself.

import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { describe, it } from 'node:test'

const ROOT = __dirname

function runnerFiles(dir = ROOT): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name)
    if (entry.isDirectory())
      return relative(ROOT, path) === 'test' || entry.name === 'node_modules'
        ? []
        : runnerFiles(path)
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')
      ? [path]
      : []
  })
}

/** Every file under a directory, but the ignored key directories. */
function everything(root = ROOT, dir = root): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name)
    if (entry.isDirectory())
      // The runner's own key files are never read, by a scan or anything else:
      return relative(root, path) === 'keys' ||
        relative(root, path) === 'third' + 'Party' ||
        entry.name === 'node_modules'
        ? []
        : everything(root, path)
    return [path]
  })
}

const BANNED = [
  /maestro-d/,
  /MaestroD/,
  /maestro-d-hub/,
  /\bxcrun\b/,
  /\badb\b/,
  /\bidevice/
]
const DEVICE_ROUTES = [/\/api\/v2\/test-devices/, /X-Maestro-/i]

const q = `['"\`]`
const FIXTURE_BUCKET = 'fixture-' + 'bucket'
const FIXTURE_REGION = 'fixture-' + '1'

/** One guardrail hit: the form, and the 1-based line. */
interface Hit {
  form: string
  line: number
}

const G5: Array<{ form: string; pattern: RegExp }> = [
  { form: 'G-5 Users home', pattern: new RegExp('/' + 'Users/') },
  {
    form: 'G-5 home directory',
    pattern: new RegExp('/' + 'home/(?!edge-e2e\\b)(?!\\$\\{)')
  },
  { form: 'G-5 worktrees', pattern: new RegExp('git-' + 'worktrees') },
  {
    form: 'G-5 cursor directory',
    pattern: new RegExp('\\.' + 'cursor/|~/\\.' + 'cursor')
  },
  {
    form: 'G-5 tester checkout',
    // Mason's API path for the project's secrets names it, as it may:
    pattern: new RegExp('(?<!projects/)edge-' + 'tester[/_]')
  }
]

const BUCKET_LITERAL = new RegExp(
  `${q}?\\b[bB]ucket${q}?\\s*[:=]\\s*${q}([^'"\`$]*)${q}`
)
const BUCKET_KEY = new RegExp(`\\b[bB]ucket${q}?\\s*[:=]`)
const REGION_LITERAL = new RegExp(
  `${q}?\\b[rR]egion${q}?\\s*[:=]\\s*${q}([^'"\`$]*)${q}`
)
const SPACE_HOST = new RegExp(
  '(?<![a-z0-9-])(?!fixture-)[a-z0-9-]+\\.[a-z0-9-]+\\.' +
    'digitalocean' +
    'spaces\\.com',
  'i'
)
const ROOT_LOGIN = new RegExp('\\broot' + '@')
const BENCH = new RegExp('\\b10\\.' + '10\\.[0-9]{1,3}\\.[0-9]{1,3}\\b')

/** The G-2 and G-5 hits in one file's text. */
export function guardrailHits(text: string): Hit[] {
  const lines = text.split('\n')
  const hits: Hit[] = []
  lines.forEach((line, i) => {
    const at = i + 1
    const bucket = BUCKET_LITERAL.exec(line)
    // An empty string names no bucket (a fake key good for any):
    if (bucket != null && bucket[1] !== '' && bucket[1] !== FIXTURE_BUCKET)
      hits.push({ form: 'G-2 bucket literal', line: at })
    if (SPACE_HOST.test(line)) hits.push({ form: 'G-2 Space host', line: at })
    const region = REGION_LITERAL.exec(line)
    if (
      region != null &&
      region[1] !== FIXTURE_REGION &&
      lines.slice(Math.max(0, i - 3), i + 4).some(near => BUCKET_KEY.test(near))
    )
      hits.push({ form: 'G-2 region beside a bucket', line: at })
    for (const { form, pattern } of G5)
      if (pattern.test(line)) hits.push({ form, line: at })
    if (ROOT_LOGIN.test(line)) hits.push({ form: 'root login', line: at })
    if (BENCH.test(line)) hits.push({ form: 'bench address', line: at })
  })
  return hits
}

/**
 * The files that name the Mason project of the testing secrets, as the
 * source did; no other file may.
 */
export const NAMES_THE_PROJECT = [
  'README.md',
  'cli.test.ts',
  'cli.ts',
  'cliRun.test.ts',
  'compositions/build/compose.test.ts',
  'copy.test.ts',
  'harness.ts',
  'run.test.ts',
  'run.ts',
  'spaces.ts',
  'test/fakeBench.ts',
  'test/fakeMason.ts',
  'test/fakes.ts',
  'testingSecrets.test.ts',
  'testingSecrets.ts'
]
const PROJECT = new RegExp('\\bedge-' + 'tester\\b', 'i')

/** Reads a terms file, failing the scan when it holds nothing to check. */
export function termsOf(path: string): string[] {
  const refuse = (): Error =>
    new Error(
      `E2E_HYGIENE_TERMS names ${path}, which is missing, holds no terms, or is JSON but not { "terms": [...] }`
    )
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    throw refuse()
  }
  let json: any
  try {
    json = JSON.parse(text)
  } catch (error) {}
  // JSON is the object shape; anything else is one term a line:
  const terms: unknown =
    json != null && typeof json === 'object'
      ? json.terms
      : text
          .split('\n')
          .map(line => line.trim())
          .filter(line => line !== '' && !line.startsWith('#'))
  if (!Array.isArray(terms)) throw refuse()
  const usable = terms.filter(
    (term): term is string => typeof term === 'string' && term.trim() !== ''
  )
  if (usable.length === 0) throw refuse()
  return terms.map(term => (typeof term === 'string' ? term : ''))
}

/** The terms hits in files: file, line and the term's index, never the term. */
export function termHits(
  files: string[],
  terms: string[],
  root: string
): string[] {
  const out: string[] = []
  for (const file of files) {
    const lines = readFileSync(file, 'utf8').toLowerCase().split('\n')
    terms.forEach((term, index) => {
      const needle = term.trim().toLowerCase()
      if (needle === '') return
      lines.forEach((line, i) => {
        if (line.includes(needle))
          out.push(`${relative(root, file)}:${i + 1} holds term ${index}`)
      })
    })
  }
  return out
}

/** The terms check: a note when the variable is unset. */
export function checkTerms(
  env: NodeJS.ProcessEnv,
  files: string[],
  root: string
): { hits: string[]; note?: string } {
  const path = env.E2E_HYGIENE_TERMS
  if (path == null || path === '')
    return {
      hits: [],
      note: 'E2E_HYGIENE_TERMS is unset: only the committed patterns ran'
    }
  return { hits: termHits(files, termsOf(path), root) }
}

describe('scans', () => {
  const files = runnerFiles()

  it('finds the runner files, and none under test/', () => {
    const names = files.map(file => relative(ROOT, file))
    assert.ok(names.includes('devices.ts'))
    assert.ok(names.includes('run.ts'))
    assert.ok(names.includes(join('compositions', 'build', 'mason.ts')))
    assert.ok(
      !names.some(
        name => name.startsWith(`test${'/'}`) || name.endsWith('.test.ts')
      )
    )
  })

  it('no runner file names maestro-d or a native device tool', () => {
    for (const file of files) {
      const text = readFileSync(file, 'utf8')
      for (const pattern of BANNED)
        assert.ok(
          !pattern.test(text),
          `${relative(ROOT, file)} names ${String(pattern)}`
        )
    }
  })

  it('only devices.ts names the test-devices routes or X-Maestro- headers', () => {
    const naming = files.filter(file =>
      DEVICE_ROUTES.some(pattern => pattern.test(readFileSync(file, 'utf8')))
    )
    assert.deepEqual(
      naming.map(file => relative(ROOT, file)),
      ['devices.ts']
    )
  })

  it('no module reads keys/ or thirdParty/: the secrets come from Mason', () => {
    const reads = [
      new RegExp('third' + 'Party'),
      new RegExp(`${q}` + 'keys' + `(/|${q})`)
    ]
    for (const file of files) {
      const text = readFileSync(file, 'utf8')
      for (const pattern of reads)
        assert.ok(
          !pattern.test(text),
          `${relative(ROOT, file)} names ${String(pattern)}`
        )
    }
  })

  it('no file under e2e/runner names a Mason server or its port: the caller passes them in', () => {
    const all = everything()
    assert.ok(all.some(file => file.endsWith('README.md')))
    assert.ok(all.some(file => file.endsWith('hygiene.test.ts')))
    const banned = new RegExp(
      ['ja' + 'ck3', 'ke' + 'fir', ':' + '9300'].join('|'),
      'i'
    )
    for (const file of all) {
      const text = readFileSync(file, 'utf8')
      assert.ok(
        !banned.test(text),
        `${relative(ROOT, file)} names a Mason server: ${String(
          banned.exec(text)?.[0]
        )}`
      )
    }
  })

  it('no file under e2e/runner calls DigitalOcean: stacks are Mason machines', () => {
    const banned = new RegExp(
      [
        'api\\.' + 'digitalocean\\.com',
        '/' + 'reserved_ips',
        '/' + 'domains/'
      ].join('|')
    )
    for (const file of everything()) {
      const text = readFileSync(file, 'utf8')
      assert.ok(
        !banned.test(text),
        `${relative(ROOT, file)} names ${String(banned.exec(text)?.[0])}`
      )
    }
  })

  it("no runner file asks for an admin's view: the caller's own machines only", () => {
    const banned = new RegExp(
      ['testMachines\\.' + 'manage', 'test-machines\\?' + 'all'].join('|')
    )
    for (const file of files) {
      const text = readFileSync(file, 'utf8')
      assert.ok(
        !banned.test(text),
        `${relative(ROOT, file)} names ${String(banned.exec(text)?.[0])}`
      )
    }
  })

  it('no file under e2e/runner breaks G-2 or G-5, logs in to root or names a bench address', () => {
    const hits = everything().flatMap(file =>
      guardrailHits(readFileSync(file, 'utf8')).map(
        hit => `${relative(ROOT, file)}:${hit.line} ${hit.form}`
      )
    )
    assert.deepEqual(hits, [])
  })

  it('only the files that named it name the Mason project of the testing secrets', () => {
    const naming = everything()
      .filter(file => PROJECT.test(readFileSync(file, 'utf8')))
      .map(file => relative(ROOT, file).split('\\').join('/'))
    assert.deepEqual(
      naming.filter(name => !NAMES_THE_PROJECT.includes(name)),
      []
    )
  })

  it('no file under e2e/runner holds a term of E2E_HYGIENE_TERMS', t => {
    const { hits, note } = checkTerms(process.env, everything(), ROOT)
    if (note != null) t.diagnostic(note)
    assert.deepEqual(hits, [])
  })
})

describe('the scans catch what they ban', () => {
  it('fails a planted fixture with one of each banned form, naming each', () => {
    const dir = mkdtempSync(join(tmpdir(), 'edge-e2e-scan-'))
    const planted = [
      `const a = { bucket: '${'real' + '-bucket'}' }`,
      `const b = "${'https://real.nyc3.' + 'digitalocean' + 'spaces.com'}"`,
      `const c = { ${'Bucket'}: x,`,
      `  region: '${'nyc' + '3'}' }`,
      `const d = '${'/' + 'Users/someone'}'`,
      `const e = '${'/' + 'home/someone'}'`,
      `const f = '${'~/git-' + 'worktrees/x'}'`,
      `const g = '${'~/.' + 'cursor/keys'}'`,
      `const h = '${'edge-' + 'tester_branch'}'`,
      `const i = '${'/' + 'home/edge-e2e/ok'}' + \`/${'home'}/\${user}\``,
      `const l = '${'/api/v2/projects/edge-' + 'tester/secrets'}'`,
      `const j = { bucket: '${FIXTURE_BUCKET}', region: '${FIXTURE_REGION}' }`,
      `const k = 'https://balls.edge.app/x'`,
      `const m = '${'root' + '@203.0.113.7'}'`,
      `const n = '${'10.' + '10.8.1'}'`,
      `const o = '${'https://fixture-bucket.fixture-1.digitalocean' + 'spaces.com'}'`
    ].join('\n')
    const file = join(dir, 'planted.ts')
    writeFileSync(file, planted)
    const hits = guardrailHits(readFileSync(file, 'utf8'))
    assert.deepEqual(hits, [
      { form: 'G-2 bucket literal', line: 1 },
      { form: 'G-2 Space host', line: 2 },
      { form: 'G-2 region beside a bucket', line: 4 },
      { form: 'G-5 Users home', line: 5 },
      { form: 'G-5 home directory', line: 6 },
      { form: 'G-5 worktrees', line: 7 },
      { form: 'G-5 cursor directory', line: 8 },
      { form: 'G-5 tester checkout', line: 9 },
      { form: 'root login', line: 14 },
      { form: 'bench address', line: 15 }
    ])
  })

  it('fails a planted term naming its index, never the term', () => {
    const dir = mkdtempSync(join(tmpdir(), 'edge-e2e-scan-'))
    const file = join(dir, 'planted.md')
    writeFileSync(file, 'one\nholds Planted-Term here\n')
    const terms = join(dir, 'terms.json')
    writeFileSync(terms, JSON.stringify({ terms: ['absent', 'planted-term'] }))
    const { hits } = checkTerms({ E2E_HYGIENE_TERMS: terms }, [file], dir)
    assert.deepEqual(hits, ['planted.md:2 holds term 1'])
    assert.ok(!hits.join('\n').toLowerCase().includes('planted-term'))
    const lines = join(dir, 'terms.txt')
    writeFileSync(lines, '# a comment\n\nabsent\nplanted-term\n')
    assert.deepEqual(
      checkTerms({ E2E_HYGIENE_TERMS: lines }, [file], dir).hits,
      ['planted.md:2 holds term 1']
    )
  })

  it('fails a terms file that is missing, empty or not its shape, and notes an unset variable', () => {
    const dir = mkdtempSync(join(tmpdir(), 'edge-e2e-scan-'))
    const cases: Array<[string, string | undefined]> = [
      ['missing.json', undefined],
      ['empty.json', JSON.stringify({ terms: [] })],
      ['blank.json', JSON.stringify({ terms: [''] })],
      ['comments.txt', '# only\n\n'],
      ['shape.json', JSON.stringify(['a'])]
    ]
    for (const [name, text] of cases) {
      const path = join(dir, name)
      if (text != null) writeFileSync(path, text)
      assert.throws(
        () => checkTerms({ E2E_HYGIENE_TERMS: path }, [], dir),
        (error: Error) =>
          error.message ===
          `E2E_HYGIENE_TERMS names ${path}, which is missing, holds no terms, or is JSON but not { "terms": [...] }`
      )
    }
    const number = join(dir, 'number.txt')
    writeFileSync(number, '9300\n')
    assert.deepEqual(termsOf(number), ['9300'])
    const unset = checkTerms({}, [], dir)
    assert.deepEqual(unset.hits, [])
    assert.match(unset.note ?? '', /E2E_HYGIENE_TERMS is unset/)
  })
})
