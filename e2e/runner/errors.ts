// The runner's two error kinds and its exit codes, as TeamStation's runner
// has them:
//
//   - `Blocked`: a need the run cannot meet (a missing key, setting, file or
//     free pool name). It is raised before any side effect wherever it can be.
//   - `HarnessFault`: the runner itself broke.
//   - `MasonError`: Mason refused a call, with its status and its own
//     sentence. 401, 403, 404, 409 and 422 are a need the caller's key or
//     Mason's state does not meet (blocked); any other status is a fault.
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

/** A refusal from Mason: its HTTP status and its own sentence. */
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
    const status = (error as { status?: unknown }).status
    return typeof status === 'number' && BLOCKED_MASON_STATUSES.includes(status)
      ? 'blocked'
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
