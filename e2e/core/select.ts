import { isAbsolute, normalize, relative, resolve, sep } from 'node:path'

import type { EdgeE2eSpec } from './e2eSpec'

/** A glob of `*` (within a path segment), `**` (any segments) and `?`, as a RegExp. */
export function globToRegExp(glob: string): RegExp {
  let out = ''
  for (let i = 0; i < glob.length; ++i) {
    const c = glob[i]
    if (c === '*' && glob[i + 1] === '*') {
      // `**/` matches no segments too:
      const slash = glob[i + 2] === '/'
      out += slash ? '(?:.*/)?' : '.*'
      i += slash ? 2 : 1
    } else if (c === '*') {
      out += '[^/]*'
    } else if (c === '?') {
      out += '[^/]'
    } else {
      out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    }
  }
  return new RegExp(`^${out}$`)
}

/**
 * A changed file as the repository names it: from the repository root, with
 * `/`, whether it came absolute, with `./` or `../`, or relative to `cwd`.
 */
export function repoRelative(
  file: string,
  repoRoot: string,
  cwd: string = repoRoot
): string {
  const absolute = isAbsolute(file) ? file : resolve(cwd, normalize(file))
  return relative(repoRoot, absolute).split(sep).join('/')
}

/**
 * The scenarios a change touches, as `<spec id>#<scenario>`: each spec one of
 * whose `covers` globs matches a changed file, or whose own file changed.
 * Paths are relative to the repository root, with `/`.
 */
export function selectScenarios(
  specs: Array<{ file: string; spec: EdgeE2eSpec }>,
  changed: string[],
  repoRoot: string,
  cwd: string = repoRoot
): string[] {
  // `./src/a.ts`, an absolute path and `src/a.ts` name one file:
  const files = changed.map(file => repoRelative(file, repoRoot, cwd))
  return specs.flatMap(({ file, spec }) => {
    const own = relative(repoRoot, file).split(sep).join('/')
    const globs = spec.covers.map(globToRegExp)
    const hit = files.some(
      path => path === own || globs.some(glob => glob.test(path))
    )
    return hit
      ? Object.keys(spec.scenarios).map(scenario => `${spec.id}#${scenario}`)
      : []
  })
}
