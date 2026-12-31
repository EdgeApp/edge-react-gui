/** Finds the engines that crashed, in the logs they left. */

/**
 * How `src/cli/engine/index.ts` reports an uncaught exception: on standard
 * error, over several lines, and in its log, as JSON on one line.
 */
const PRINTED_CRASH = /\[edge-engine\] uncaught exception: (.*(?:\n\s+at .*)*)/g
const LOGGED_CRASH =
  /"message":"uncaught exception","error":("(?:[^"\\]|\\.)*")/g

/** Crashes that are filed product bugs. They are reported, and fail nothing. */
const KNOWN_CRASHES = [
  {
    // Closing a WebSocket that never connected, from its own error handler:
    issueUrl: 'https://github.com/EdgeApp/edge-core-js/issues/772',
    isIt: (error: string) =>
      error.startsWith('RangeError: Maximum call stack size exceeded') &&
      /\bat WebSocket\.close\b/.test(error)
  }
]

export interface Crash {
  /** The exception's first line. */
  error: string
  /** The issue of a crash that is already filed. */
  knownBug?: string
}

/** The different crashes one engine's logs report. */
export function findCrashes(logs: string[]): Crash[] {
  const errors = logs.flatMap(log => [
    ...[...log.matchAll(PRINTED_CRASH)].map(([, error]) => error),
    ...[...log.matchAll(LOGGED_CRASH)].map(([, json]) =>
      String(JSON.parse(json))
    )
  ])
  const found = new Map<string, Crash>()
  for (const error of errors) {
    const [firstLine] = error.split('\n')
    const knownBug = KNOWN_CRASHES.find(({ isIt }) => isIt(error))?.issueUrl
    found.set(`${firstLine} ${knownBug}`, { error: firstLine, knownBug })
  }
  return [...found.values()]
}
