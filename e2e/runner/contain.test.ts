import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { describe, it } from 'node:test'

import {
  Containment,
  ignoreOutputErrors,
  settles,
  type StrayError
} from './contain'

const proc = (): EventEmitter & { on: any; off: any } =>
  new EventEmitter() as any

describe('contain', () => {
  it('gives a stray rejection to the scope that raised it, at once', async () => {
    const events = proc()
    const containment = new Containment({ proc: events })
    const uninstall = containment.install()
    const again = containment.install()
    assert.equal(events.listenerCount('unhandledRejection'), 1)
    let release: () => void = () => undefined
    const never = new Promise<void>(resolve => {
      release = resolve
    })
    await assert.rejects(
      containment.within('run-1', async () => {
        setImmediate(() =>
          events.emit('unhandledRejection', new Error('a background promise'))
        )
        await containment.guard(never)
      }),
      (error: StrayError) => {
        assert.equal(error.name, 'StrayError')
        assert.equal(error.event, 'unhandledRejection')
        assert.equal(
          error.message,
          'an unhandled rejection during the scenario: a background promise'
        )
        return true
      }
    )
    release()
    again()
    again()
    assert.equal(events.listenerCount('unhandledRejection'), 1)
    uninstall()
    assert.equal(events.listenerCount('unhandledRejection'), 0)
    assert.equal(events.listenerCount('uncaughtException'), 0)
  })

  it('sends an error from outside any scope to every running scope, or logs it', async () => {
    const events = proc()
    const lines: string[] = []
    const containment = new Containment({
      proc: events,
      say: line => lines.push(line)
    })
    containment.install()
    containment.stray('uncaughtException', 'a timer threw')
    assert.deepEqual(lines, [
      'an uncaught exception with no scenario running: a timer threw'
    ])
    let release: () => void = () => undefined
    const never = new Promise<void>(resolve => {
      release = resolve
    })
    const running = containment.within('run-2', async () => {
      await containment.guard(never)
    })
    await new Promise(resolve => setImmediate(resolve))
    containment.stray('uncaughtException', new Error('from a handler'))
    await assert.rejects(
      running,
      /an uncaught exception during the scenario: from a handler/
    )
    release()
  })

  it('says whether a promise settles in time', async () => {
    assert.equal(await settles(Promise.resolve(), 1000), true)
    assert.equal(await settles(Promise.reject(new Error('x')), 1000), true)
    assert.equal(await settles(new Promise(() => undefined), 5), false)
  })

  it("gives a lane's stray error to the scenario running inside it, and to the lane between two", async () => {
    const containment = new Containment({ proc: proc() })
    const never = new Promise<void>(() => undefined)
    const stray = (): void => {
      containment.stray('uncaughtException', new Error('x'))
    }
    const ends: string[] = []
    /** A scenario in the lane, ended by what `raise` does beside it. */
    const scenario = async (raise: () => void): Promise<void> => {
      const run = containment.within('scenario', async () => {
        await containment.guard(never)
      })
      raise()
      await assert.rejects(run, (error: Error) => {
        ends.push(error.message)
        return true
      })
    }
    await assert.rejects(
      containment.within(
        'lane',
        async () => {
          await containment.guard(
            (async () => {
              // Raised by the lane's own code, then outside every scope:
              await scenario(stray)
              await scenario(() => {
                ;(containment as any).storage.exit(stray)
              })
              stray()
              await never
            })()
          )
        },
        'during the lane'
      ),
      { message: 'an uncaught exception during the lane: x' }
    )
    assert.deepEqual(ends, [
      'an uncaught exception during the scenario: x',
      'an uncaught exception during the scenario: x'
    ])
  })

  it('listens for an output error once, however often it is asked to', () => {
    const listening = (): number[] =>
      [process.stdout, process.stderr].map(stream =>
        stream.listenerCount('error')
      )
    ignoreOutputErrors()
    const once = listening()
    assert.ok(once.every(count => count > 0))
    ignoreOutputErrors()
    assert.deepEqual(listening(), once)
  })

  it('ignores a stray error from a scope that has ended, and passes a settled guard through', async () => {
    const lines: string[] = []
    const containment = new Containment({
      proc: proc(),
      say: line => lines.push(line)
    })
    let late: (() => void) | undefined
    const answer = await containment.within('run-3', async () => {
      late = () => {
        containment.stray('unhandledRejection', new Error('leftover'))
      }
      return await containment.guard(Promise.resolve(7))
    })
    assert.equal(answer, 7)
    await containment.within('run-4', async () => {
      // A scope's own second fault is ignored:
      const scope = (containment as any).storage.getStore()
      scope.fault(new Error('first'))
      scope.fault(new Error('second'))
      assert.equal(scope.error.message, 'first')
    })
    // `late` runs in run-3's async context, which has ended:
    await new Promise<void>(resolve => {
      ;(containment as any).storage.run({ label: 'run-3' }, () => {
        late?.()
        resolve()
      })
    })
    assert.match(lines[0], /leftover \(from run-3, which has ended; ignored\)/)
    assert.equal(await containment.guard(Promise.resolve('outside')), 'outside')
    // The process default:
    const real = new Containment()
    real.install()()
  })
})
