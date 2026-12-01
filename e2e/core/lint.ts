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
/** How a module is named: `from`, a bare `import`, `require(` or `import(`, across lines too. */
const IMPORT = String.raw`(?:\bfrom|\bimport|\brequire\s*\(|\bimport\s*\()\s*['"]`

const imports = (target: string): RegExp => new RegExp(IMPORT + target + `['"]`)

/** A string that is a host or URL, not text that happens to mention one. */
const HOST_STRING = String.raw`['"\x60](?:[a-z][a-z0-9+.-]*:\/\/)?`
const HOST_END = String.raw`(?=['"\x60\/:])`

const RULES: Rule[] = [
  {
    rule: 'node-import',
    pattern: imports(
      String.raw`(?:node:)?(?:child_process|net|https?|http2|tls|dns|dgram|worker_threads|os|fs|process)(?:\/[\w/]+)?`
    )
  },
  {
    rule: 'edge-core-js',
    pattern: imports(String.raw`edge-core-js(?:\/[^'"]*)?`)
  },
  {
    rule: 'stack-import',
    pattern: imports(String.raw`[^'"]*\/stack(?:\/[^'"]*)?`)
  },
  {
    // These load edge-core-js, its plugins and Node's resolver hook:
    rule: 'node-tooling-import',
    pattern: imports(
      String.raw`[^'"]*\/(?:core\/(?:worlds|edgeNode)|cli)(?:\.[cm]?[jt]s)?`
    )
  },
  {
    // process.env, process?.env, process['env'], and env destructured out of process:
    rule: 'process-env',
    pattern:
      /\bprocess\s*(?:\??\.\s*env\b|(?:\?\.)?\[\s*['"`]env['"`]\s*\])|\{[^}]*\benv\b[^}]*\}\s*=\s*process\b/
  },
  {
    // `process` handed on or aliased, which would reach env another way:
    rule: 'process-alias',
    pattern: /(?:[=(,:]|\breturn\b)\s*process\b(?!\s*(?:\??\.|\[))/
  },
  {
    rule: 'app-id',
    pattern: /['"`](?:com|co|org|io|app|net)\.[a-z0-9-]+(?:\.[a-z0-9-]+)+['"`]/i
  },
  {
    // A URL anywhere, or a string that is a host; `ctx.app` and selector text
    // that mentions a domain are neither:
    rule: 'hostname',
    pattern: new RegExp(
      String.raw`\b[a-z][a-z0-9+.-]*:\/\/[^\s'"\x60]+|` +
        HOST_STRING +
        String.raw`(?:localhost|[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|app|co|net|org|io|dev|local|test))` +
        HOST_END,
      'i'
    )
  },
  {
    // A string that is an IP; a version such as 4.21.0.1 inside text is not:
    rule: 'ip',
    pattern: new RegExp(
      HOST_STRING + String.raw`(?:\d{1,3}\.){3}\d{1,3}` + HOST_END
    )
  },
  {
    rule: 'port',
    pattern:
      /\bport\s*[:=]\s*\d{2,5}\b|\b(?:localhost|[\w-]+(?:\.[\w-]+)+):\d{2,5}\b|['"`][a-z][\w.-]*:\d{2,5}(?=['"`/])/i
  },
  {
    rule: 'device-id',
    pattern:
      /\b(?:[0-9A-F]{8}-[0-9A-F]{16}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}|[0-9a-f]{40}|(?=[0-9A-Z]*\d)(?=[0-9A-Z]*[A-Z])[0-9A-Z]{10,16})\b/
  },
  { rule: 'home-path', pattern: /(?:\/Users\/|\/home\/|['"`]~\/)/ }
]

/** Checks one file's text against every rule, across line breaks, reporting each match's line. */
export function lintText(file: string, text: string): LintViolation[] {
  const out: LintViolation[] = []
  for (const { rule, pattern } of RULES) {
    const global = new RegExp(
      pattern.source,
      pattern.flags.replace('g', '') + 'g'
    )
    for (const match of text.matchAll(global)) {
      const line = text.slice(0, match.index).split('\n').length
      out.push({ file, line, rule, text: match[0] })
    }
  }
  return out.sort((a, b) => a.line - b.line)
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
    return /\.[cm]?[jt]sx?$/.test(name) ? [path] : []
  })
}

/** Lints every file under `e2e/tests` and `e2e/rigs` of an `e2e` directory. */
export function lintTree(e2eDir: string): LintViolation[] {
  const files = ['tests', 'rigs'].flatMap(sub => listFiles(join(e2eDir, sub)))
  return files.flatMap(path =>
    lintText(relative(e2eDir, path), readFileSync(path, 'utf8'))
  )
}
