/** How a group says what must hold. The first check that fails ends it. */
import { asMaybe } from 'cleaners'
import { isDeepStrictEqual } from 'util'

import type { CliResult } from '../../e2e/core/cliCalls'
import { CheckpointFailure } from '../../e2e/core/result'
import {
  cliErrorCode,
  cliSaid,
  PEER_POLL_MS,
  PEER_SYNC_MS
} from '../../e2e/rigs/edgeCli'
import { pollUntil } from '../../e2e/rigs/pollUntil'
import { asErrorBody } from '../../src/cli/engine/errors'
import { errorMessage } from '../../src/util/errorMessage'
import { parseLeadingJson } from '../util/cliHarness'

/** How long a change made on one device may take to reach another. */
export const SYNC_MS = PEER_SYNC_MS

/** An answer, and the command it came from. */
export interface CliAnswer extends CliResult {
  command: string
  seconds: number
  /** What ended the client, when it did not exit by itself. */
  signal?: NodeJS.Signals
}

/** Its message says it all, where any other error needs its stack too. */
export class CheckFailure extends CheckpointFailure {
  constructor(label: string, expected: string, actual: string) {
    super(`${label}\n  expected: ${expected}\n  the CLI answered: ${actual}`)
  }
}

export interface PollOptions {
  /** `SYNC_MS` by default. */
  timeoutMs?: number
  /**
   * How many times to look, instead of for how long, so that a busy computer
   * gets as many looks as a quick one.
   */
  looks?: number
  intervalMs?: number
}

export interface Checks {
  /** Something that must be true; `actual` is what to show when it is not. */
  check: (label: string, ok: boolean, actual?: unknown) => void
  /** Two values that must be deeply equal. */
  equal: (label: string, actual: unknown, expected: unknown) => void
  /** A command that must have succeeded. */
  succeeded: (label: string, answer: CliAnswer) => void
  /**
   * A refusal, by both its error code and its exit code. Give the text its
   * message must have too when the code is `INTERNAL_ERROR`, which any fault
   * in the engine answers.
   */
  refused: (
    label: string,
    answer: CliAnswer,
    code: string,
    exit: number,
    message?: string
  ) => void
  /** Looks until `find` picks something out, and answers it. */
  poll: <L, T>(
    label: string,
    look: () => Promise<L>,
    find: (seen: L) => T | undefined,
    opts?: PollOptions
  ) => Promise<T>
  /**
   * Holds checks that a filed product bug makes fail. Passes only while they
   * fail with `symptom` in the message, and fails once they pass, so the
   * wrapper goes when the bug does.
   */
  knownBug: (
    issueUrl: string,
    symptom: string,
    checks: () => Promise<void>
  ) => Promise<void>
}

/** What an answer was, in one line. */
export function describeAnswer(answer: CliAnswer): string {
  if (answer.killed === true) {
    return `nothing in ${answer.seconds} s, when the suite ended the call`
  }
  return `${answer.signal ?? `exit ${answer.code}`}, ${cliSaid(answer)}`
}

/** The `details` of a refusal: none when the answer is no refusal. */
export function refusalDetails(answer: CliAnswer): Record<string, unknown> {
  const body = asMaybe(asErrorBody)(parseLeadingJson(answer.stderr))
  return body?.error.details ?? {}
}

/** What went wrong, with the stack of an error no check or command gave. */
export function describeError(error: unknown): string {
  const isPlain =
    error instanceof CheckpointFailure || !(error instanceof Error)
  return isPlain ? errorMessage(error) : error.stack ?? error.message
}

function show(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value) ?? 'nothing'
}

export function makeChecks(opts: {
  /** Told each check that held. */
  passed: (label: string) => void
  /** Told each command that was refused as a check said. */
  refusedCommand: (command: string) => void
  sleep: (ms: number) => Promise<void>
}): Checks {
  const { passed, refusedCommand, sleep } = opts

  return {
    check(label, ok, actual = 'otherwise') {
      if (!ok) throw new CheckFailure(label, 'that it holds', show(actual))
      passed(label)
    },

    equal(label, actual, expected) {
      if (!isDeepStrictEqual(actual, expected)) {
        throw new CheckFailure(label, show(expected), show(actual))
      }
      passed(label)
    },

    succeeded(label, answer) {
      if (answer.code !== 0 || answer.killed === true) {
        throw new CheckFailure(
          label,
          `${answer.command} to succeed`,
          describeAnswer(answer)
        )
      }
      passed(label)
    },

    refused(label, answer, code, exit, message = '') {
      if (
        answer.killed === true ||
        answer.code !== exit ||
        cliErrorCode(answer) !== code ||
        !cliSaid(answer).includes(message)
      ) {
        throw new CheckFailure(
          label,
          `${code}, exit ${exit}${message === '' ? '' : `, ${message}`}`,
          describeAnswer(answer)
        )
      }
      refusedCommand(answer.command)
      passed(label)
    },

    async poll(label, look, find, opts = {}) {
      const { timeoutMs = SYNC_MS, intervalMs = PEER_POLL_MS, looks } = opts
      let looked = 0
      const counted = async (): ReturnType<typeof look> => {
        looked++
        return await look()
      }
      const found = await pollUntil(counted, find, {
        timeoutMs: looks ?? timeoutMs,
        intervalMs,
        // With `looks`, the clock counts them:
        clock: looks == null ? { sleep } : { sleep, now: () => looked },
        failure: last =>
          new CheckFailure(
            label,
            looks == null
              ? `it within ${timeoutMs / 1000} s`
              : `it within ${looks} looks`,
            show(last)
          ).message
      })
      passed(label)
      return found
    },

    async knownBug(issueUrl, symptom, checks) {
      try {
        await checks()
      } catch (error) {
        if (!errorMessage(error).includes(symptom)) throw error
        passed(`known bug, still there: ${issueUrl}`)
        return
      }
      throw new CheckpointFailure(
        `${issueUrl} looks fixed: its checks pass. Remove their knownBug wrapper.`
      )
    }
  }
}
