import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

/** One banned shape in one file. */
export interface LintViolation {
  file: string
  line: number
  rule: string
  text: string
}

interface Rule {
  rule: string
  pattern: RegExp
}

/**
 * What a test or rig may never hold. Tests and rigs describe navigation and
 * expectations only: everything about machines, networks and devices comes
 * from the runner through the context.
 */
const RULES: Rule[] = [
  {
    rule: 'node-import',
    pattern:
      /(?:from\s+|import\s+|require\(\s*|import\(\s*)['"](?:node:)?(?:child_process|net|https?|http2|tls|dns|dgram|worker_threads|os|fs|process)(?:\/[\w/]+)?['"]/
  },
  {
    rule: 'edge-core-js',
    pattern:
      /(?:from\s+|import\s+|require\(\s*|import\(\s*)['"]edge-core-js(?:\/[^'"]*)?['"]/
  },
  {
    rule: 'stack-import',
    pattern:
      /(?:from\s+|import\s+|require\(\s*|import\(\s*)['"][^'"]*\/stack(?:\/[^'"]*)?['"]/
  },
  {
    // These load edge-core-js, its plugins and Node's resolver hook:
    rule: 'node-tooling-import',
    pattern:
      /(?:from\s+|import\s+|require\(\s*|import\(\s*)['"][^'"]*\/(?:core\/(?:worlds|edgeNode)|cli)(?:\.[jt]s)?['"]/
  },
  {
    // process.env, process['env'], and destructuring env out of process:
    rule: 'process-env',
    pattern:
      /\bprocess\s*(?:\.\s*env\b|\[\s*['"`]env['"`]\s*\])|\{[^}]*\benv\b[^}]*\}\s*=\s*process\b/
  },
  {
    rule: 'app-id',
    pattern: /['"`](?:com|co|org|io|app|net)\.[a-z0-9-]+(?:\.[a-z0-9-]+)+['"`]/i
  },
  {
    // Inside a string only, so property access such as `ctx.app` is no host:
    rule: 'hostname',
    pattern:
      /['"`][^'"`]*\b(?:localhost|[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|app|co|net|org|io|dev|local|test))\b/i
  },
  { rule: 'ip', pattern: /\b(?:\d{1,3}\.){3}\d{1,3}\b/ },
  {
    rule: 'port',
    pattern:
      /\bport\s*[:=]\s*\d{2,5}\b|\b(?:localhost|[\w-]+(?:\.[\w-]+)+):\d{2,5}\b/i
  },
  {
    rule: 'device-id',
    pattern:
      /\b(?:[0-9A-F]{8}-[0-9A-F]{16}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}|[0-9a-f]{40}|(?=[0-9A-Z]*\d)(?=[0-9A-Z]*[A-Z])[0-9A-Z]{10,16})\b/
  },
  { rule: 'home-path', pattern: /(?:\/Users\/|\/home\/|['"`]~\/)/ }
]

/** Checks one file's text against every rule, line by line. */
export function lintText(file: string, text: string): LintViolation[] {
  const out: LintViolation[] = []
  text.split('\n').forEach((line, i) => {
    for (const { rule, pattern } of RULES) {
      const match = pattern.exec(line)
      if (match != null) {
        out.push({ file, line: i + 1, rule, text: match[0] })
      }
    }
  })
  return out
}

function listFiles(dir: string): string[] {
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return []
  }
  return entries.flatMap(name => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return listFiles(path)
    return /\.(?:ts|tsx|js)$/.test(name) ? [path] : []
  })
}

/** Lints every file under `e2e/tests` and `e2e/rigs` of an `e2e` directory. */
export function lintTree(e2eDir: string): LintViolation[] {
  const files = ['tests', 'rigs'].flatMap(sub => listFiles(join(e2eDir, sub)))
  return files.flatMap(path =>
    lintText(relative(e2eDir, path), readFileSync(path, 'utf8'))
  )
}
