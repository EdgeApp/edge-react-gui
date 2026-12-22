import type { RunSignal, RunSignals } from '../signals'

export interface FakeSignals extends RunSignals {
  handlers: Map<string, Set<() => void>>
  send: (signal: RunSignal) => void
  exits: number[]
  exited: Promise<number>
}

/** Signals a test sends by hand, and the exits a command asks for. */
export function fakeSignals(): FakeSignals {
  const handlers = new Map<string, Set<() => void>>()
  const exits: number[] = []
  let resolveExit = (_code: number): void => {}
  const exited = new Promise<number>(resolve => {
    resolveExit = resolve
  })
  return {
    handlers,
    exits,
    exited,
    on: (signal, handler) => {
      handlers.set(signal, handlers.get(signal) ?? new Set())
      handlers.get(signal)?.add(handler)
    },
    off: (signal, handler) => {
      handlers.get(signal)?.delete(handler)
    },
    send: signal => {
      for (const handler of handlers.get(signal) ?? []) handler()
    },
    exit: code => {
      exits.push(code)
      resolveExit(code)
    },
    ignoreOutputErrors: () => () => {}
  }
}
