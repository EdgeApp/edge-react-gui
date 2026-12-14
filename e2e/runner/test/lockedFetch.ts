// A fake run for cloneLock.test.ts, as its own process (a second checkout):
// it fetches one module into a shared module cache, logging when each git
// fetch starts and ends, with each fetch held open a moment so runs overlap.
//
//   node -r sucrase/register e2e/runner/test/lockedFetch.ts <cache dir> <source> <log> <run id>

import { appendFileSync } from 'node:fs'

import { fetchOrigin } from '../compositions/cache'
import { setLockRunId } from '../compositions/cloneLock'
import { type Exec, execFile } from '../exec'

/** Runs git, logging each fetch's start and end around a short hold. */
export function loggingExec(logPath: string, label: string): Exec {
  return async (file, args, options) => {
    if (args[0] !== 'fetch') return await execFile(file, args, options)
    appendFileSync(logPath, `start ${label} ${Date.now()}\n`)
    await new Promise(resolve => setTimeout(resolve, 300))
    const result = await execFile(file, args, options)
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
