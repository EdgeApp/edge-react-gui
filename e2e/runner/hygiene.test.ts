// The runner's boundaries and what a public repository may hold, scanned:
//
//   - over every runner file (e2e/runner/**/*.ts but tests and e2e/runner/test/**,
//     whose fakes name them on purpose): no runner file names maestro-d, a
//     native device tool or an admin's machine view; no module reads keys/ or
//     thirdParty/;
//   - over all of e2e's code, the specs and the shared CLI among it, but tests
//     and e2e/runner/test/**, whose fake Mason answers those routes: only
//     masonClient.ts names a Mason route (/api/v2/, but login's own path)
//     or an X-Maestro- header, so all else reaches Mason through its library;
//   - over every file under e2e/runner and e2e/fundPool (code, tests, fakes,
//     README, JSON, templates): no Mason server or its port; no
//     DigitalOcean API route; no real bucket, Space host (a `fixture-` one
//     aside) or region; no developer path; no SSH login to root and no bench address; never the
//     name of the Mason project that holds the testing secrets (the runner
//     finds it from the tester key's scope); and, when E2E_HYGIENE_TERMS
//     names a terms file, none of its terms;
//   - over every file under e2e/fundPool as well, whose service a person
//     installs on a private network: no private address of a host, no `.local`
//     name, no PEM block and no certificate pin with a value.
//
// The terms file is `{ "terms": [...] }` or one term a line (blank lines and
// lines starting with # skipped). It is never committed: it holds the names
// this scan must not find.
//
// Every pattern is built by concatenation, so this file does not match itself.

import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import { describe, it } from 'node:test'

const ROOT = __dirname
const FUND_POOL = join(dirname(ROOT), 'fundPool')

/** The code of the runner, or of the fund pool: no tests and no fakes. */
function codeFiles(root: string, dir = root): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name)
    if (entry.isDirectory())
      return relative(root, path) === 'test' || entry.name === 'node_modules'
        ? []
        : codeFiles(root, path)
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
/**
 * A route of Mason's, or one of its headers. Login's own v2 path is not one,
 * though it looks like it.
 */
const MASON_WIRE = /\/api\/v2\/(?!login\/)|X-Maestro-/i

/** The lines of a file's text that speak to Mason past its library. */
export const masonWireHits = (text: string): number[] =>
  text.split('\n').flatMap((line, i) => (MASON_WIRE.test(line) ? [i + 1] : []))

const q = `['"\`]`
const FIXTURE_BUCKET = 'fixture-' + 'bucket'
const FIXTURE_REGION = 'fixture-' + '1'

/** One guardrail hit: the form, and the 1-based line. */
interface Hit {
  form: string
  line: number
}

const DEVELOPER_PATHS: Array<{ form: string; pattern: RegExp }> = [
  { form: 'Users home', pattern: new RegExp('/' + 'Users/') },
  {
    form: 'home directory',
    pattern: new RegExp('/' + 'home/(?!edge-e2e\\b)(?!\\$\\{)')
  },
  { form: 'worktrees', pattern: new RegExp('git-' + 'worktrees') },
  {
    form: 'cursor directory',
    pattern: new RegExp('\\.' + 'cursor/|~/\\.' + 'cursor')
  },
  {
    // The runner names no project: it finds the one its tester key sees.
    form: 'the secrets project named',
    pattern: new RegExp('edge-' + 'tester', 'i')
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

/** The bucket and developer-path hits in one file's text. */
export function guardrailHits(text: string): Hit[] {
  const lines = text.split('\n')
  const hits: Hit[] = []
  lines.forEach((line, i) => {
    const at = i + 1
    const bucket = BUCKET_LITERAL.exec(line)
    // An empty string names no bucket (a fake key good for any):
    if (bucket != null && bucket[1] !== '' && bucket[1] !== FIXTURE_BUCKET)
      hits.push({ form: 'bucket literal', line: at })
    if (SPACE_HOST.test(line)) hits.push({ form: 'Space host', line: at })
    const region = REGION_LITERAL.exec(line)
    if (
      region != null &&
      region[1] !== FIXTURE_REGION &&
      lines.slice(Math.max(0, i - 3), i + 4).some(near => BUCKET_KEY.test(near))
    )
      hits.push({ form: 'region beside a bucket', line: at })
    for (const { form, pattern } of DEVELOPER_PATHS)
      if (pattern.test(line)) hits.push({ form, line: at })
    if (ROOT_LOGIN.test(line)) hits.push({ form: 'root login', line: at })
    if (BENCH.test(line)) hits.push({ form: 'bench address', line: at })
  })
  return hits
}

/** What a hand install knows and the repository must not. */
const INSTALL_FORMS: Array<{ form: string; pattern: RegExp }> = [
  {
    // Four numbers: `10.x`, `172.16.x` to `172.31.x`, `192.168.x`, `169.254.x`.
    form: 'private address',
    pattern:
      /(?<![\d.])(10\.\d{1,3}|172\.(1[6-9]|2\d|3[01])|192\.168|169\.254)\.\d{1,3}\.\d{1,3}(?![\d.]*\d)/
  },
  {
    form: 'private address',
    pattern:
      /(?<![0-9a-z:])(f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):[0-9a-f:]*[0-9a-f]/i
  },
  { form: 'local name', pattern: /[a-z0-9-]\.local(?![a-z0-9_-])/i },
  { form: 'PEM block', pattern: /-----BEGIN [A-Z]/ },
  { form: 'certificate pin', pattern: /sha256\/\/[a-z0-9+/]{8}/i }
]

/** The hits of those forms in one file's text. */
export function installHits(text: string): Hit[] {
  return text
    .split('\n')
    .flatMap((line, i) =>
      INSTALL_FORMS.filter(({ pattern }) => pattern.test(line)).map(
        ({ form }) => ({ form, line: i + 1 })
      )
    )
}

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
  const files = [...codeFiles(ROOT), ...codeFiles(FUND_POOL)]
  const all = [...everything(), ...everything(FUND_POOL)]

  it('finds the runner files, and none under test/', () => {
    const names = files.map(file => relative(ROOT, file))
    assert.ok(names.includes('devices.ts'))
    assert.ok(names.includes('run.ts'))
    assert.ok(names.includes(join('compositions', 'build', 'mason.ts')))
    assert.ok(names.includes(join('..', 'fundPool', 'ledger.ts')))
    assert.ok(
      !names.some(
        name =>
          name.startsWith(`test/`) ||
          name.includes(join('fundPool', 'test')) ||
          name.endsWith('.test.ts')
      )
    )
  })

  it('no file under e2e/fundPool names a machine of a private network, or holds a certificate or a pin', () => {
    const service = everything(FUND_POOL)
    const names = service.map(file => relative(FUND_POOL, file))
    // Its tests and fakes are read too:
    assert.ok(names.includes('ledger.test.ts'), names.join(' '))
    assert.ok(names.includes(join('test', 'holdLedger.ts')))
    assert.deepEqual(
      service.flatMap(file =>
        installHits(readFileSync(file, 'utf8')).map(
          hit => `${relative(ROOT, file)}:${hit.line} ${hit.form}`
        )
      ),
      []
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

  it("only masonClient.ts names a Mason route or header, in all of e2e's code", () => {
    const code = everything(dirname(ROOT)).filter(
      file =>
        file.endsWith('.ts') &&
        !file.endsWith('.test.ts') &&
        !relative(ROOT, file).startsWith(`test${sep}`)
    )
    const names = code.map(file => relative(ROOT, file))
    assert.ok(names.includes(join('..', 'cli.ts')), names.join(' '))
    assert.ok(names.includes('machines.ts'))
    const naming = code.filter(
      file => masonWireHits(readFileSync(file, 'utf8')).length > 0
    )
    assert.deepEqual(
      naming.map(file => relative(ROOT, file)),
      ['masonClient.ts']
    )
  })

  it('no module reads keys/ or thirdParty/: the secrets come from Mason', () => {
    const reads = [
      new RegExp('third' + 'Party'),
      new RegExp(q + 'keys' + `(/|${q})`)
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

  it('no file under e2e/runner or e2e/fundPool names a Mason server or its port: the caller passes them in', () => {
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

  it('no file under e2e/runner or e2e/fundPool calls DigitalOcean: stacks are Mason machines', () => {
    const banned = new RegExp(
      [
        'api\\.' + 'digitalocean\\.com',
        '/' + 'reserved_ips',
        '/' + 'domains/'
      ].join('|')
    )
    for (const file of all) {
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

  it('no file under e2e/runner or e2e/fundPool names a real bucket or a developer path, logs in to root, names a bench address or the secrets project', () => {
    const hits = all.flatMap(file =>
      guardrailHits(readFileSync(file, 'utf8')).map(
        hit => `${relative(ROOT, file)}:${hit.line} ${hit.form}`
      )
    )
    assert.deepEqual(hits, [])
  })

  it('no file under e2e/runner or e2e/fundPool holds a term of E2E_HYGIENE_TERMS', t => {
    const { hits, note } = checkTerms(process.env, all, ROOT)
    if (note != null) t.diagnostic(note)
    assert.deepEqual(hits, [])
  })
})

describe('the scans catch what they ban', () => {
  it("finds a Mason route or header on any line, and passes login's path", () => {
    const planted = [
      'const a = `https://x.test/api/v2/runs?limit=1`',
      "const b = '/api/v2/login/create'",
      "const c = { 'x-maestro-request-id': id }",
      '// GET /api/v2/projects lists them',
      "const d = '/api/v1/runs'"
    ].join('\n')
    assert.deepEqual(masonWireHits(planted), [1, 3, 4])
  })

  it('fails a planted fixture with one of each banned form, naming each', () => {
    const dir = mkdtempSync(join(tmpdir(), 'edge-e2e-scan-'))
    const planted = [
      `const a = { bucket: '${'real' + '-bucket'}' }`,
      `const b = "${'https://real.nyc3.' + 'digitalocean' + 'spaces.com'}"`,
      `const c = { Bucket: x,`,
      `  region: '${'nyc' + '3'}' }`,
      `const d = '${'/' + 'Users/someone'}'`,
      `const e = '${'/' + 'home/someone'}'`,
      `const f = '${'~/git-' + 'worktrees/x'}'`,
      `const g = '${'~/.' + 'cursor/keys'}'`,
      `const h = '${'edge-' + 'tester_branch'}'`,
      `const i = '${'/' + 'home/edge-e2e/ok'}' + \`${'/' + 'home'}/\${user}\``,
      `const l = '${'/api/v2/projects/edge-' + 'tester/secrets'}'`,
      `const j = { bucket: '${FIXTURE_BUCKET}', region: '${FIXTURE_REGION}' }`,
      `const k = 'https://balls.edge.app/x'`,
      `const m = '${'root' + '@203.0.113.7'}'`,
      `const n = '${'10.' + '10.8.1'}'`,
      `const o = '${
        'https://fixture-bucket.fixture-1.digitalocean' + 'spaces.com'
      }'`
    ].join('\n')
    const file = join(dir, 'planted.ts')
    writeFileSync(file, planted)
    const hits = guardrailHits(readFileSync(file, 'utf8'))
    assert.deepEqual(hits, [
      { form: 'bucket literal', line: 1 },
      { form: 'Space host', line: 2 },
      { form: 'region beside a bucket', line: 4 },
      { form: 'Users home', line: 5 },
      { form: 'home directory', line: 6 },
      { form: 'worktrees', line: 7 },
      { form: 'cursor directory', line: 8 },
      { form: 'the secrets project named', line: 9 },
      { form: 'the secrets project named', line: 11 },
      { form: 'root login', line: 14 },
      { form: 'bench address', line: 15 }
    ])
  })

  it("fails a planted line of each of a hand install's forms, and passes placeholders", () => {
    const planted = [
      `const a = '${'10.' + '1.2.3'}'`,
      `const b = '${'172.' + '31.0.9'}:8443'`,
      `host: ${'192.' + '168.0.7'}.`,
      `const d = '${'169.' + '254.1.1'}'`,
      `const e = '${'fd12' + ':3456::7'}'`,
      `curl https://${'pool-machine' + '.local'}:8443/budget`,
      '-----' + 'BEGIN PRIVATE KEY-----',
      `--pinnedpubkey sha256${'//' + 'q'.repeat(43)}=`,
      // None of these is one:
      '127.0.0.1 ::1 172.32.0.1 <host> 10.8.1 package 4.10.1.2.3',
      'sha256//<base64 of the public key> sha256//',
      'local.json, x.localName, the -----END of it'
    ].join('\n')
    assert.deepEqual(installHits(planted), [
      { form: 'private address', line: 1 },
      { form: 'private address', line: 2 },
      { form: 'private address', line: 3 },
      { form: 'private address', line: 4 },
      { form: 'private address', line: 5 },
      { form: 'local name', line: 6 },
      { form: 'PEM block', line: 7 },
      { form: 'certificate pin', line: 8 }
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
