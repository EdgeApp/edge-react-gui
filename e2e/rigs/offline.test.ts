import { describe, expect, it } from '@jest/globals'

import type { EdgeE2eContext } from '../core/context'
import type { HierarchyNode } from '../core/device'
import { expectedErrorProblems } from '../core/invariants'
import { CheckpointFailure, HarnessError } from '../core/result'
import { makeFakeClock } from '../test/fakeClock'
import { fakeServerLog } from '../test/fakeControl'
import { IPHONE_AGENT, LOG_HOSTS, logLine } from '../test/fakeWebLog'
import {
  closeNoInternet,
  NO_INTERNET,
  PIN_NEEDS_NETWORK,
  requireSilence,
  restoreAndHear,
  waitForPinRefusal,
  whileCut
} from './offline'

const BANNER = `Alert! ${NO_INTERNET}`
const PINK = { x: 0, y: 0, width: 393, height: 165 }

const at = (
  text: string,
  y: number,
  over: Partial<HierarchyNode> = {}
): HierarchyNode => ({
  text,
  bounds: { x: 150, y, width: 120, height: 34 },
  ...over
})

/** A screen of 393 by 852 with these on it. */
const screen = (...children: HierarchyNode[]): HierarchyNode => ({
  bounds: { x: 0, y: 0, width: 393, height: 852 },
  children
})
const close: HierarchyNode = {
  id: 'alertDropdownClose',
  bounds: { x: 360, y: 80, width: 20, height: 20 }
}
const dropdown = (message = BANNER): HierarchyNode => ({
  bounds: PINK,
  children: [at(message, 80), close, at('Report Error', 110)]
})

interface Bench {
  ctx: EdgeE2eContext
  log: string[]
  /** The screens the phone shows, one for each look; the last one stays. */
  screens: HierarchyNode[]
  taps: string[]
  logs: string[]
  clock: ReturnType<typeof makeFakeClock>['clock']
}

function bench(platform: 'android' | 'ios' = 'ios'): Bench {
  const log: string[] = []
  const screens: HierarchyNode[] = [screen()]
  const taps: string[] = []
  const logs: string[] = []
  const { clock } = makeFakeClock()
  const device = {
    hierarchy: async () => (screens.length > 1 ? screens.shift() : screens[0]),
    tapOn: async ({ id, text }: { id?: string; text?: string }) => {
      taps.push(String(id ?? text))
    },
    waitForAnimationToEnd: async () => {}
  }
  const ctx = {
    device: () => device,
    platform: () => platform,
    log: (line: string) => logs.push(line),
    network: () => ({
      restore: async () => {
        taps.push('restore')
      }
    }),
    stack: {
      name: 'p07',
      hosts: LOG_HOSTS,
      control: { serverLog: fakeServerLog(() => log.join('\n')) }
    }
  } as unknown as EdgeE2eContext
  return { ctx, log, screens, taps, logs, clock }
}

describe('expectedErrorProblems', () => {
  it('accepts the one dropdown that says it', () => {
    expect(expectedErrorProblems(screen(dropdown()), NO_INTERNET)).toEqual([])
  })

  it("accepts Android's button, listed on its row and its label", () => {
    const tree = screen(
      at(BANNER, 80),
      at('Report Error', 110, {
        children: [
          at('Report Error', 114, {
            bounds: { x: 160, y: 114, width: 100, height: 26 }
          })
        ]
      })
    )
    expect(expectedErrorProblems(tree, NO_INTERNET)).toEqual([])
  })

  it("reads an iPhone's joined label", () => {
    const tree = screen(dropdown(`, ${BANNER}`))
    expect(expectedErrorProblems(tree, NO_INTERNET)).toEqual([])
  })

  it('names what is missing, another message and any other error', () => {
    expect(expectedErrorProblems(screen(), NO_INTERNET)).toEqual([
      `no error dropdown says "${NO_INTERNET}"`
    ])
    expect(
      expectedErrorProblems(screen(dropdown('Alert! Timed out')), NO_INTERNET)
    ).toEqual([
      `no error dropdown says "${NO_INTERNET}"`,
      'another error dropdown: "Alert! Timed out"'
    ])
    expect(
      expectedErrorProblems(
        screen(dropdown(), at('Error: no route', 400)),
        NO_INTERNET
      )
    ).toEqual(['error text on screen: "Error: no route"'])
  })

  it('names another message of several lines', () => {
    const tree = screen(dropdown(), dropdown('Alert! Failed\nstatus 500'))
    expect(expectedErrorProblems(tree, NO_INTERNET)).toEqual([
      'another error dropdown: "Alert! Failed\\nstatus 500"'
    ])
  })

  it('refuses a second button elsewhere on the screen', () => {
    expect(
      expectedErrorProblems(
        screen(dropdown(), at('Report Error', 600)),
        NO_INTERNET
      )
    ).toEqual(['2 "Report Error" buttons on screen'])
  })
})

describe('closeNoInternet', () => {
  const up = screen(dropdown())

  it('does nothing when none shows', async () => {
    const b = bench()
    await closeNoInternet(b.ctx, 'phone')
    expect(b.taps).toEqual([])
  })

  it('closes one, and two that lie on each other', async () => {
    const one = bench()
    one.screens.splice(0, 1, up, screen())
    await closeNoInternet(one.ctx, 'phone')
    expect(one.taps).toEqual(['alertDropdownClose'])

    const two = bench()
    two.screens.splice(0, 1, up, up, screen())
    await closeNoInternet(two.ctx, 'phone')
    expect(two.taps).toEqual(['alertDropdownClose', 'alertDropdownClose'])
  })

  it('fails on any other error, and closes nothing', async () => {
    const b = bench()
    b.screens.splice(0, 1, screen(dropdown('Alert! Timed out')))
    await expect(closeNoInternet(b.ctx, 'phone')).rejects.toThrow(
      `An error dropdown is up that does not say "${NO_INTERNET}": Alert! Timed out`
    )
    expect(b.taps).toEqual([])
  })

  it('closes two that one look lists, and neither when one says something else', async () => {
    const both = bench()
    both.screens.splice(0, 1, screen(dropdown(), dropdown()), up, screen())
    await closeNoInternet(both.ctx, 'phone')
    expect(both.taps).toEqual(['alertDropdownClose', 'alertDropdownClose'])

    for (const message of ['Alert! Timed out', 'Alert! Failed\nstatus 500']) {
      const other = bench()
      other.screens.splice(
        0,
        1,
        screen(dropdown(), dropdown(message)),
        screen(dropdown(message))
      )
      await expect(closeNoInternet(other.ctx, 'phone')).rejects.toThrow(
        /does not say "No Internet connection"/
      )
      expect(other.taps).toEqual([])
    }
  })

  it('fails on a dropdown whose message it cannot read, tapping nothing', async () => {
    const b = bench()
    b.screens.splice(0, 1, screen(close))
    await expect(closeNoInternet(b.ctx, 'phone')).rejects.toThrow(
      /does not say "No Internet connection": no message found/
    )
    expect(b.taps).toEqual([])
  })

  it('leaves an Android phone to the checkpoint', async () => {
    const b = bench('android')
    b.screens.splice(0, 1, up)
    await closeNoInternet(b.ctx, 'phone')
    expect(b.taps).toEqual([])
  })
})

describe('requireSilence', () => {
  it("passes over the change server's late line, Node, scanners and other phones", async () => {
    const b = bench()
    b.log.push(
      logLine('change', IPHONE_AGENT, 101),
      logLine('login', 'node-fetch'),
      logLine('sync', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'),
      logLine('sync', 'okhttp/4.12.0')
    )
    await requireSilence(b.ctx, 0, 'phone')
  })

  it('is a harness error when the app was heard since the offset', async () => {
    const b = bench()
    b.log.push(logLine('sync'), logLine('login'))
    await expect(requireSilence(b.ctx, 0, 'phone')).rejects.toThrow(
      HarnessError
    )
    // Before the offset it does not count:
    await requireSilence(b.ctx, b.log.join('\n').length, 'phone')
  })
})

describe('waitForPinRefusal', () => {
  it('answers the log’s end at the refusal, past a late request', async () => {
    const b = bench()
    b.log.push(logLine('login'))
    b.screens.push(screen(at(PIN_NEEDS_NETWORK, 300)))
    const since = await waitForPinRefusal(b.ctx, 'phone', b.clock)
    expect(since).toBe(b.log[0].length)
    await requireSilence(b.ctx, since, 'phone')
  })

  it("is the app's failure when it says nothing", async () => {
    const b = bench()
    await expect(
      waitForPinRefusal(b.ctx, 'phone', b.clock)
    ).rejects.toBeInstanceOf(CheckpointFailure)
  })
})

describe('whileCut', () => {
  const failed = new CheckpointFailure('no refusal')
  const failing = async (): Promise<void> => {
    throw failed
  }

  it('answers what its steps answer', async () => {
    const b = bench()
    b.log.push(logLine('login'))
    expect(await whileCut(b.ctx, 0, async () => 7, 'phone')).toBe(7)
  })

  it('is a harness error when a step failed on a phone that was heard', async () => {
    const b = bench()
    b.log.push(logLine('login'))
    await expect(whileCut(b.ctx, 0, failing, 'phone')).rejects.toBeInstanceOf(
      HarnessError
    )
    // What the phone showed is still told:
    expect(b.logs).toEqual(['a step failed during the cut: no refusal'])
  })

  it('names the step and the log that could not be read', async () => {
    const b = bench()
    b.ctx.stack.control.serverLog = async () => {
      throw new Error('fetch failed')
    }
    const error: unknown = await whileCut(b.ctx, 0, failing, 'phone').catch(
      (error: unknown) => error
    )
    expect(error).toBeInstanceOf(HarnessError)
    expect(String(error)).toMatch(/could not be read \(fetch failed\)/)
    expect(String(error)).toMatch(/a step failed during the cut: no refusal$/)
    expect(b.logs).toEqual(['a step failed during the cut: no refusal'])
  })

  it("leaves the app's failure when nothing was heard since the cut", async () => {
    const b = bench()
    b.log.push(logLine('login'))
    const cutAt = b.log[0].length
    b.log.push(logLine('change', IPHONE_AGENT, 101))
    await expect(whileCut(b.ctx, cutAt, failing, 'phone')).rejects.toBe(failed)
  })
})

describe('restoreAndHear', () => {
  it('restores, then waits for the app itself', async () => {
    const b = bench()
    b.log.push(logLine('login'))
    const { sleep } = b.clock
    b.clock.sleep = async ms => {
      await sleep(ms)
      b.log.push(logLine('change', IPHONE_AGENT, 101), logLine('sync'))
    }
    await restoreAndHear(b.ctx, 'phone', b.clock)
    expect(b.taps).toEqual(['restore'])
  })

  it("is an Android app's failure when it stays silent", async () => {
    const b = bench('android')
    b.log.push(logLine('login', 'okhttp/4.12.0'))
    await expect(
      restoreAndHear(b.ctx, 'phone', b.clock)
    ).rejects.toBeInstanceOf(CheckpointFailure)
  })

  it('is a harness error on an iPhone, which may not be back on its Wi-Fi', async () => {
    const b = bench()
    b.log.push(logLine('login'))
    const error: unknown = await restoreAndHear(b.ctx, 'phone', b.clock).catch(
      (error: unknown) => error
    )
    expect(error).toBeInstanceOf(HarnessError)
    expect(String(error)).toMatch(
      /within 60 s .*may not be back on its network/
    )
  })

  it('passes on a log that cannot be read', async () => {
    const b = bench()
    const lost = new Error('fetch failed')
    b.ctx.stack.control.serverLog = async () => {
      throw lost
    }
    await expect(restoreAndHear(b.ctx, 'phone', b.clock)).rejects.toBe(lost)
  })
})
