import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { onInterrupt, SIGNAL_ECHO_MS } from './signals'
import { fakeSignals } from './test/fakeSignals'

describe('signals', () => {
  it('outlives its terminal: writes that fail before a SIGHUP end nothing, and the cleanup finishes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'edge-e2e-hup-'))
    const wrote = join(dir, 'wrote')
    const cleaned = join(dir, 'cleaned')
    const script = join(dir, 'command.js')
    // A command that writes to both streams once told they are gone, and
    // again in its cleanup, each time with a pause in which Node reports the
    // failed writes. `ready` goes to stdout alone, as its last write before
    // the test closes both:
    writeFileSync(
      script,
      `const { writeFileSync } = require('node:fs')
const { onInterrupt } = require(${JSON.stringify(join(__dirname, 'signals'))})
const write = async line => {
  for (let i = 0; i < 3; i++) {
    process.stdout.write(line + '\\n')
    process.stderr.write(line + '\\n')
    await new Promise(resolve => setTimeout(resolve, 20))
  }
}
onInterrupt({
  now: () => new Date(),
  say: line => console.log(line),
  doing: 'cleaning up',
  cleanUp: async () => {
    await write('still cleaning up')
    writeFileSync(${JSON.stringify(cleaned)}, '')
  }
})
process.stdin.once('data', () => {
  write('still working').then(() => writeFileSync(${JSON.stringify(wrote)}, ''))
})
// Holds the process open, and ends it if the signal never comes:
setTimeout(() => process.exit(3), 60000)
process.stdout.write('ready\\n')
`
    )
    const child = spawn(
      process.execPath,
      ['-r', require.resolve('sucrase/register'), script],
      { stdio: ['pipe', 'pipe', 'pipe'] }
    )
    let ended: { code: number | null; signal: string | null } | undefined
    const exited = new Promise<void>(resolve => {
      child.on('exit', (code, signal) => {
        ended = { code, signal }
        resolve()
      })
    })
    let stderr = ''
    child.stderr.on('data', data => {
      stderr += String(data)
    })
    await Promise.race([
      new Promise(resolve => child.stdout.once('data', resolve)),
      exited
    ])
    assert.equal(ended, undefined, stderr)
    child.stdout.destroy()
    child.stderr.destroy()
    child.stdin.write('go\n')
    // Until it has written, or a failed write has ended it:
    for (;;) {
      if (ended != null || existsSync(wrote)) break
      await sleep(10)
    }
    assert.equal(ended, undefined, 'a failed write ended the command')
    child.kill('SIGHUP')
    await exited
    assert.deepEqual(ended, { code: 129, signal: null })
    assert.ok(existsSync(cleaned))
  })

  it('lets a cleanup finish when the terminal closes during it', async () => {
    const signals = fakeSignals()
    let clock = 0
    let finish = (): void => {}
    const interrupt = onInterrupt({
      signals,
      now: () => new Date(clock),
      say: () => {},
      doing: 'cleaning up',
      cleanUp: async () => {
        await new Promise<void>(resolve => {
          finish = resolve
        })
      }
    })
    signals.send('SIGINT')
    clock += 5000
    signals.send('SIGHUP')
    assert.deepEqual(signals.exits, [])
    finish()
    await interrupt.exited()
    assert.deepEqual(signals.exits, [130])
  })

  it('takes one SIGTERM after a SIGINT or a SIGHUP for the same interrupt, when relayed', async () => {
    const cases: Array<
      [boolean, Array<'SIGINT' | 'SIGHUP' | 'SIGTERM'>, number[]]
    > = [
      [true, ['SIGINT', 'SIGTERM'], []],
      [true, ['SIGHUP', 'SIGTERM'], []],
      [true, ['SIGINT', 'SIGTERM', 'SIGTERM'], [143]],
      [true, ['SIGINT', 'SIGINT'], [130]],
      [true, ['SIGTERM', 'SIGTERM'], [143]],
      [false, ['SIGINT', 'SIGTERM'], [143]]
    ]
    for (const [relayed, sent, exits] of cases) {
      const signals = fakeSignals()
      let clock = 0
      let finish = (): void => {}
      const interrupt = onInterrupt({
        signals,
        now: () => new Date(clock),
        say: () => {},
        doing: 'cleaning up',
        cleanUp: async () => {
          await new Promise<void>(resolve => {
            finish = resolve
          })
        },
        relayed
      })
      for (const signal of sent) {
        signals.send(signal)
        clock += SIGNAL_ECHO_MS + 1
      }
      assert.deepEqual(signals.exits, exits, sent.join(' '))
      finish()
      await interrupt.exited()
      const code = sent[0] === 'SIGHUP' ? 129 : sent[0] === 'SIGINT' ? 130 : 143
      assert.equal(signals.exits.at(-1), code)
    }
  })

  it('heeds output errors again once it stops listening', () => {
    const count = (): number[] =>
      [process.stdout, process.stderr].map(s => s.listenerCount('error'))
    const before = count()
    const interrupt = onInterrupt({
      now: () => new Date(),
      say: () => {},
      doing: 'cleaning up',
      cleanUp: async () => {}
    })
    assert.deepEqual(
      count(),
      before.map(n => n + 1)
    )
    interrupt.off()
    assert.deepEqual(count(), before)
  })
})
