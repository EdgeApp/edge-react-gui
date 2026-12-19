// The runner's two error kinds and its exit codes:
//
//   - `Blocked`: a need the run cannot meet (a missing key, setting, file or
//     free pool name). It is raised before any side effect wherever it can be.
//   - `HarnessFault`: the runner itself broke.
//   - `MasonError`: Mason refused or failed a call. Two classes have the
//     name: the one here, a master's refusal with its status and its own
//     sentence, and the `@edge.app/mason` library's, a test device's failure
//     with its code. `wireStatusOf` reads the HTTP status of either. 401,
//     403, 404, 409 and 422 are a need the caller's key or Mason's state
//     does not meet (blocked); any other status is a fault. A failure with
//     no status of its own is the engine's: `COMMAND_FAILED` is a command
//     that ran and failed, and any other code is a fault.
//
// Any other error is a plain failure. Each kind is recognised by `name` as
// well as `instanceof`, so a duplicated module still maps them.

export class Blocked extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'Blocked'
  }
}

export class HarnessFault extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'HarnessFault'
  }
}

/** A refusal from Mason's master: its HTTP status and its own sentence. */
export class MasonError extends Error {
  status: number
  sentence: string
  constructor(status: number, sentence: string) {
    super(`Mason answered ${status}: ${sentence}`)
    this.name = 'MasonError'
    this.status = status
    this.sentence = sentence
  }
}

/** The statuses a MasonError is blocked on: the key or Mason's state does not allow the call. */
export const BLOCKED_MASON_STATUSES = [401, 403, 404, 409, 422]

/**
 * The HTTP status Mason answered, when the error is an answer that names no
 * engine code: the error's own `status`, else the one in the library's
 * `HTTP <status>: <body>` reason, which it gives an answer with no code in
 * its body. Undefined for an engine's error, whose `httpStatus` the library
 * derives from its code.
 *
 * A reason with no body behind it (`HTTP 409: HTTP 409`) is a refused `HEAD`,
 * whose code came in a header, so a 4xx there is the engine's too. No engine
 * code is a 401: that one is always the key's.
 */
export function wireStatusOf(error: unknown): number | undefined {
  const { status, reason } = (error ?? {}) as {
    status?: unknown
    reason?: unknown
  }
  if (typeof status === 'number') return status
  const prefix =
    typeof reason === 'string' ? /^HTTP (\d{3}): /.exec(reason) : null
  if (prefix == null) return undefined
  const answered = Number(prefix[1])
  const bodyless = reason === `HTTP ${answered}: HTTP ${answered}`
  return bodyless && answered >= 400 && answered < 500 && answered !== 401
    ? undefined
    : answered
}

/**
 * Mason's own sentence in an error: a master's, or the library's `reason`.
 * After the `HTTP <status>: ` prefix of an answer that names no engine code
 * it is the body's `error`, else the body as it came. The library cuts that
 * body at 200 characters and adds `…`, so a longer one no longer parses and
 * is answered as raw text.
 */
export function sentenceOf(error: unknown): string {
  const { sentence, reason, message } = (error ?? {}) as {
    sentence?: unknown
    reason?: unknown
    message?: unknown
  }
  if (typeof sentence === 'string') return sentence
  if (typeof reason !== 'string')
    return typeof message === 'string' ? message : String(error)
  const prefix = /^HTTP \d{3}: /.exec(reason)
  if (prefix == null) return reason
  const body = reason.slice(prefix[0].length)
  try {
    const { error: said } = JSON.parse(body) ?? {}
    if (typeof said === 'string') return said
  } catch (notJson) {
    // Raw text: a gateway's page, or a body the library cut.
  }
  return body
}

export type RunStatus =
  | 'passed'
  | 'failed'
  | 'blocked'
  | 'harness-error'
  | 'unbaselined'
  | 'needs-review'

/**
 * A run's exit code by its status. `unbaselined` (a golden checkpoint with
 * no pinned image) and `needs-review` (an AI check that was unsure) are 4:
 * nothing failed, and a person must look.
 */
export const EXIT_CODES: Record<RunStatus, number> = {
  passed: 0,
  failed: 1,
  blocked: 2,
  'harness-error': 3,
  unbaselined: 4,
  'needs-review': 4
}

/** Whether a string is a run status, as a harness's result.json may name one. */
export const isRunStatus = (value: unknown): value is RunStatus =>
  typeof value === 'string' && Object.keys(EXIT_CODES).includes(value)

/** Answers the status an error stands for. */
export function statusOf(error: unknown): RunStatus {
  const name = error instanceof Error ? error.name : undefined
  if (error instanceof Blocked || name === 'Blocked') return 'blocked'
  if (error instanceof HarnessFault || name === 'HarnessFault') {
    return 'harness-error'
  }
  if (error instanceof MasonError || name === 'MasonError') {
    const status = wireStatusOf(error)
    if (status != null) {
      return BLOCKED_MASON_STATUSES.includes(status)
        ? 'blocked'
        : 'harness-error'
    }
    return (error as { code?: unknown }).code === 'COMMAND_FAILED'
      ? 'failed'
      : 'harness-error'
  }
  return 'failed'
}

/** Answers the line a CLI prints for an error, prefixed by its status. */
export function errorLine(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  const status = statusOf(error)
  return status === 'failed' ? message : `${status}: ${message}`
}
