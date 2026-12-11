import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Every file under `dir` whose name `keep` accepts, depth first and sorted
 * by name in each folder; none when `dir` does not exist.
 */
export function walkFiles(
  dir: string,
  keep: (name: string) => boolean
): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .sort()
    .flatMap(name => {
      const path = join(dir, name)
      if (statSync(path).isDirectory()) return walkFiles(path, keep)
      return keep(name) ? [path] : []
    })
}
