// What the runner does on Ctrl-C (SIGINT), a job's time limit (SIGTERM) or a
// closed terminal or SSH session (SIGHUP): `run` (run.ts), `stack up` and
// `stack image` (cli.ts) make things that cost money or hold a phone, so each
// cleans up first and then exits with the shell's code for the signal.

import { errorMessage } from '../../src/util/errorMessage'
import { HarnessFault } from './errors'

/** The signals a command cleans up after: a closed terminal, Ctrl-C, and a job's time limit. */
export type RunSignal = 'SIGHUP' | 'SIGINT' | 'SIGTERM'

/** The shell's exit code for a process a signal ended: 128 plus its number. */
export const SIGNAL_EXIT_CODES: Record<RunSignal, number> = {
  SIGHUP: 129,
  SIGINT: 130,
  SIGTERM: 143
}

/**
 * How long after a signal the same signal again counts as that one. A Ctrl-C
 * reaches the whole foreground process group, and `npm run` forwards the
 * SIGINT it got to the runner too, so one keypress arrives twice within
 * milliseconds.
 */
export const SIGNAL_ECHO_MS = 1000

/** Where a command listens for signals, and how it exits after one (`process`'s by default). */
export interface RunSignals {
  on: (signal: RunSignal, handler: () => void) => void
  off: (signal: RunSignal, handler: () => void) => void
  exit: (code: number) => void
  /**
   * Lets the command write to a terminal that is gone: a failed write ends
   * nothing, until the answer is called.
   */
  ignoreOutputErrors: () => () => void
}

const PROCESS_SIGNALS: RunSignals = {
  on: (signal, handler) => {
    process.on(signal, handler)
  },
  off: (signal, handler) => {
    process.off(signal, handler)
  },
  exit: code => {
    process.exit(code)
  },
  ignoreOutputErrors: () => {
    // Without a listener, Node ends the process on a stream's error:
    const ignore = (): void => {}
    const streams = [process.stdout, process.stderr]
    for (const stream of streams) stream.on('error', ignore)
    return () => {
      for (const stream of streams) stream.off('error', ignore)
    }
  }
}

export interface SignalOptions {
  signals?: RunSignals
  now: () => Date
  say: (line: string) => void
  /** What the first signal's line says is done before the exit. */
  doing: string
  /** The cleanup the first signal runs, or waits for when it is running already. */
  cleanUp: () => Promise<void>
  /** Runs last before the exit, on the first signal and on a second one. */
  beforeExit?: () => void
  /**
   * The parent process passes an interrupt on as a SIGTERM, on top of the
   * SIGINT or SIGHUP the terminal gave the whole process group. The first
   * SIGTERM after one of those is then that same interrupt, and is ignored,
   * once.
   */
  relayed?: boolean
}

/** A command's hold on the signals, until `off`. */
export interface Interrupt {
  /** Aborted by the first signal, with the fault the command ends with. */
  signal: AbortSignal
  /** Resolves once the exit a signal began has been asked for; at once with no signal. */
  exited: () => Promise<void>
  /** Stops listening. */
  off: () => void
}

/** The hold of work that listens for no signal, since what it runs on is its caller's. */
export const NEVER_INTERRUPTED: Interrupt = {
  signal: new AbortController().signal,
  exited: async () => {},
  off: () => {}
}

/**
 * Listens for every signal in SIGNAL_EXIT_CODES. The first aborts `signal`,
 * runs the cleanup and exits with the shell's code for it; a second exits at
 * once. The same signal within SIGNAL_ECHO_MS of the first is that one
 * delivered twice (by the terminal and by npm), and is ignored. So is a
 * SIGHUP during the cleanup: closing the window is no request to hurry. With
 * `relayed`, so is one SIGTERM after a SIGINT or a SIGHUP.
 */
export function onInterrupt(options: SignalOptions): Interrupt {
  const { signals = PROCESS_SIGNALS, now, say, doing, cleanUp } = options
  const abort = new AbortController()
  let first: { signal: RunSignal; at: number } | undefined
  let exiting: Promise<void> | undefined
  let relayDue = false

  // From the start, not from the signal: a terminal that closes can fail a
  // write before its SIGHUP arrives, and Node opens a stream on its first
  // use, which throws or hangs once the terminal is gone.
  const heedOutputErrors = signals.ignoreOutputErrors()

  const beforeExit = (): void => {
    try {
      options.beforeExit?.()
    } catch (error) {
      say(`the last step before the exit failed: ${errorMessage(error)}`)
    }
  }
  const onSignal = (signal: RunSignal): void => {
    const code = SIGNAL_EXIT_CODES[signal]
    const at = now().getTime()
    if (first != null) {
      if (signal === 'SIGHUP') return
      if (signal === first.signal && at - first.at < SIGNAL_ECHO_MS) return
      if (signal === 'SIGTERM' && relayDue) {
        relayDue = false
        return
      }
      say(`${signal} again: exiting without waiting for the cleanup`)
      beforeExit()
      signals.exit(code)
      return
    }
    first = { signal, at }
    relayDue = options.relayed === true && signal !== 'SIGTERM'
    abort.abort(new HarnessFault(`interrupted by ${signal}`))
    say(`${signal}: ${doing}, then exiting`)
    exiting = cleanUp()
      .catch((error: unknown) => {
        say(`the cleanup after ${signal} failed: ${errorMessage(error)}`)
      })
      .then(() => {
        beforeExit()
        signals.exit(code)
      })
  }
  const handlers = (Object.keys(SIGNAL_EXIT_CODES) as RunSignal[]).map(
    signal => ({
      signal,
      handler: () => {
        onSignal(signal)
      }
    })
  )
  for (const { signal, handler } of handlers) signals.on(signal, handler)
  return {
    signal: abort.signal,
    exited: async () => {
      await exiting
    },
    off: () => {
      for (const { signal, handler } of handlers) signals.off(signal, handler)
      heedOutputErrors()
    }
  }
}

/**
 * The work's answer, or the signal's reason as soon as it is aborted. The
 * work itself runs on, so this is for work that leaves nothing behind: a
 * listing, a pause.
 */
export async function unlessAborted<T>(
  signal: AbortSignal | undefined,
  work: () => Promise<T>
): Promise<T> {
  if (signal == null) return await work()
  signal.throwIfAborted()
  let onAbort = (): void => {}
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => {
      reject(signal.reason)
    }
    signal.addEventListener('abort', onAbort)
  })
  try {
    return await Promise.race([work(), aborted])
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}
