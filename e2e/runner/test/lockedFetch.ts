// A fake run for dirLock.test.ts, as its own process (a second checkout):
// it fetches one module into a shared module cache, logging when each git
// fetch starts and ends, with each fetch held open a moment so runs overlap.
//
//   node -r sucrase/register e2e/runner/test/lockedFetch.ts <cache dir> <source> <log> <run id>

import { appendFileSync } from 'node:fs'

import { fetchOrigin } from '../compositions/cache'
import { setLockRunId } from '../compositions/dirLock'
import { type Exec, execFile } from '../exec'

/** How long each logged fetch is held open before it runs (or answers). */
export const FETCH_HOLD_MS = 300

/**
 * Runs git, logging each fetch's start and end around a hold of
 * FETCH_HOLD_MS. With `fixed`, a fetch is that hold alone, answered without
 * running git, and origin's URL is answered as `fixed.remote`, so each run's
 * locked step takes a fixed time.
 */
export function loggingExec(
  logPath: string,
  label: string,
  fixed?: { remote: string }
): Exec {
  return async (file, args, options) => {
    if (fixed != null && args[0] === 'remote' && args[1] === 'get-url')
      return { code: 0, stdout: `${fixed.remote}\n`, stderr: '' }
    if (args[0] !== 'fetch') return await execFile(file, args, options)
    appendFileSync(logPath, `start ${label} ${Date.now()}\n`)
    await new Promise(resolve => setTimeout(resolve, FETCH_HOLD_MS))
    const result =
      fixed != null
        ? { code: 0, stdout: '', stderr: '' }
        : await execFile(file, args, options)
    appendFileSync(logPath, `end ${label} ${Date.now()}\n`)
    return result
  }
}

if (require.main === module) {
  const [dir, source, log, runId] = process.argv.slice(2)
  setLockRunId(runId)
  fetchOrigin(
    {
      dir,
      exec: loggingExec(log, runId),
      say: () => {},
      remoteFor: () => source,
      lock: { pollMs: 20 }
    },
    'edge-fake-module'
  ).then(
    () => process.exit(0),
    (error: unknown) => {
      console.error(String(error))
      process.exit(1)
    }
  )
}
