import { describe, expect, it } from '@jest/globals'
import fs from 'fs'
import path from 'path'

import { findCrashes } from '../../../../scripts/cliStack/crashes'

const ISSUE = 'https://github.com/EdgeApp/edge-core-js/issues/772'
const OVERFLOW = 'RangeError: Maximum call stack size exceeded'
const SOCKET_STACK = [
  OVERFLOW,
  '    at WebSocket.dispatchEvent (node:internal/event_target:762:26)',
  '    at WebSocket.close (node:internal/deps/undici/undici:12650:9)'
].join('\n')

const asStderr = (error: string): string =>
  `started\n[edge-engine] uncaught exception: ${error}\n[edge-engine] bye\n`
const asJsonLog = (error: string): string =>
  [
    { level: 'info', message: 'started' },
    { level: 'error', message: 'uncaught exception', error },
    { level: 'info', message: 'Engine shutdown complete' }
  ]
    .map(line => JSON.stringify(line))
    .join('\n')

/** A file of the engine, where a run of spaces or lines is one space. */
const engineSource = (file: string): string =>
  fs
    .readFileSync(path.resolve(__dirname, '../../../cli/engine', file), 'utf8')
    .replace(/\s+/g, ' ')

describe('findCrashes', () => {
  it('looks for what the engine writes', () => {
    // The cases below write both reports by hand, as these lines do:
    const engine = engineSource('index.ts')
    expect(engine).toContain("onFatal('uncaught exception')")
    expect(engine).toMatch(
      /onFatal = \(what: string\) => .{0,80}console\.error\(`\[edge-engine\] \$\{what\}: \$\{message\}`\) try \{ logger\.error\(what, \{ error: message \}\)/
    )
    expect(engineSource('logger.ts')).toContain('level, message, ...extra })')
  })

  it('finds none in the logs of an engine that did not crash', () => {
    expect(
      findCrashes([
        '',
        '[edge-engine] unhandled rejection: Error: no\n    at x',
        '{"level":"error","message":"unhandled rejection","error":"no"}'
      ])
    ).toEqual([])
  })

  it('reports a crash once, though both logs have it', () => {
    const error = 'TypeError: x is not a function\n    at y (z.js:1:2)'
    for (const logs of [
      [asStderr(error)],
      [asJsonLog(error)],
      [asStderr(error), asJsonLog(error)]
    ]) {
      expect(findCrashes(logs)).toEqual([
        { error: 'TypeError: x is not a function' }
      ])
    }
  })

  it('gives a message with quotes whole, and once', () => {
    for (const message of [
      'Error: Unexpected token "x" in JSON',
      'Error: got {"a":"b","c":"d"} here',
      'Error: no file C:\\new\\"x"'
    ]) {
      const error = `${message}\n    at y (z.js:1:2)`
      expect(findCrashes([asStderr(error), asJsonLog(error)])).toEqual([
        { error: message }
      ])
    }
  })

  it('knows the filed crash of a lost change server', () => {
    for (const log of [asStderr(SOCKET_STACK), asJsonLog(SOCKET_STACK)]) {
      expect(findCrashes([log])).toEqual([{ error: OVERFLOW, knownBug: ISSUE }])
    }
  })

  it('takes no other crash for it', () => {
    const elsewhere = `${OVERFLOW}\n    at parse (x.js:1:2)`
    const closed = 'Error: closed\n    at WebSocket.close (x)'
    expect(
      findCrashes([
        asStderr(elsewhere),
        asJsonLog(closed),
        asStderr(SOCKET_STACK)
      ])
    ).toEqual([
      { error: OVERFLOW },
      { error: 'Error: closed' },
      { error: OVERFLOW, knownBug: ISSUE }
    ])
  })
})
