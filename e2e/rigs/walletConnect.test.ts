import { beforeEach, describe, expect, it, jest } from '@jest/globals'

import { walletConnectLinkOf } from '../core/appLinks'
import type { EdgeE2eContext } from '../core/context'
import { ControlError } from '../core/control'
import type { HierarchyNode } from '../core/device'
import { CheckpointFailure, HarnessError } from '../core/result'
import { makeFakeClock } from '../test/fakeClock'
import { LOG_HOSTS } from '../test/fakeWebLog'
import { newPairingLink } from './dapp'
import { launchCleared } from './launch'
import { outlast } from './outlast'
import {
  confirmMessage,
  disconnectDapp,
  launchOnServedKeys,
  pairFirstTime,
  pairWithRetry,
  PICKER_TITLE,
  pickWallet,
  PROJECT_ID_SECRET,
  withProjectId
} from './walletConnect'

jest.mock('./dapp')
jest.mock('./launch', () => ({ launchCleared: jest.fn(), WELCOME_TEXT: 'Hi' }))

const WALLET = 'Dapp Wallet'
const BAR = { x: 0, y: 0, width: 400, height: 800 }
const THUMB = { x: 320, y: 700, width: 60, height: 40 }

const screen = (...children: HierarchyNode[]): HierarchyNode => ({
  bounds: BAR,
  children
})
const text = (label: string): HierarchyNode => ({ text: label, bounds: BAR })
const PICKER = screen({ id: `walletPickerRow.${WALLET}.ETH`, bounds: BAR })
const TIMED_OUT = screen({
  bounds: BAR,
  children: [
    text('Alert! Timeout of 20000ms exceeded'),
    { id: 'alertDropdownClose', bounds: THUMB }
  ]
})
const SHEET = screen(text('Smart Contract Call'), {
  id: 'confirmSliderThumb',
  bounds: THUMB
})

interface Bench {
  ctx: EdgeE2eContext
  calls: string[]
  logs: string[]
  /** The screens the phone shows, one for each look; the last one stays. */
  screens: HierarchyNode[]
  docs: { current: any[] }
  webLog: string[]
  clock: ReturnType<typeof makeFakeClock>['clock']
}

function bench(...screens: HierarchyNode[]): Bench {
  const calls: string[] = []
  const logs: string[] = []
  const webLog: string[] = []
  const docs: Bench['docs'] = {
    current: [
      { _id: 'other', layers: [] },
      { _id: 'edge', _rev: '1', layers: [{ keys: { OTHER: 1 } }, {}] }
    ]
  }
  const { clock } = makeFakeClock()
  const device = {
    hierarchy: async () => {
      await clock.sleep(1000)
      return screens.length > 1 ? screens.shift() : screens[0]
    },
    screenSize: async () => ({ width: 400, height: 800 }),
    openLink: async ({ link }: { link: string }) => {
      calls.push(`open ${link}`)
    },
    tapOn: async ({ id, text }: { id?: string; text?: string }) => {
      calls.push(`tap ${id ?? text}`)
    },
    swipe: async ({ start, end }: { start: string; end: string }) => {
      calls.push(`swipe ${start} to ${end}`)
    },
    assertVisible: async ({ text }: { text?: string }) => {
      calls.push(`see ${text}`)
      await clock.sleep(1000)
    },
    waitForAnimationToEnd: async () => {}
  }
  const ctx = {
    device: () => device,
    platform: () => 'ios',
    log: (line: string) => logs.push(line),
    secret: () => 'the-id',
    stack: {
      hosts: LOG_HOSTS,
      control: {
        find: async () => docs.current,
        putDocs: async (_db: string, changed: any[]) => {
          docs.current = docs.current.map(
            doc => changed.find(({ _id }) => _id === doc._id) ?? doc
          )
        },
        serverLog: async (_unit: string, since: number | 'end') => ({
          to: webLog.length,
          text: webLog.slice(since === 'end' ? 0 : since).join('\n')
        })
      }
    }
  } as unknown as EdgeE2eContext
  return { ctx, calls, logs, screens, docs, webLog, clock }
}

const links = jest.mocked(newPairingLink)
const launches = jest.mocked(launchCleared)

beforeEach(() => {
  let made = 0
  links.mockReset().mockImplementation(async () => `wc:${++made}@2`)
  launches.mockReset().mockResolvedValue(undefined as any)
})

describe('withProjectId', () => {
  const keysOf = (b: Bench): unknown[] =>
    b.docs.current[1].layers.map(({ keys }: any) => keys)

  it("adds the id to the app's keys, and takes it out of a fresh read, leaving the rest", async () => {
    const b = bench(screen())
    await withProjectId(b.ctx, async () => {
      expect(keysOf(b)).toEqual([
        { OTHER: 1, [PROJECT_ID_SECRET]: 'the-id' },
        { [PROJECT_ID_SECRET]: 'the-id' }
      ])
      // Another change meanwhile stays:
      b.docs.current[1] = { ...b.docs.current[1], _rev: '7' }
    })
    expect(keysOf(b)).toEqual([{ OTHER: 1 }, {}])
    expect(b.docs.current[1]._rev).toBe('7')
    expect(b.docs.current[0]).toEqual({ _id: 'other', layers: [] })
  })

  it('takes it out when the scenario fails', async () => {
    const b = bench(screen())
    const failed = withProjectId(b.ctx, async () => {
      throw new Error('no picker')
    })
    await expect(failed).rejects.toThrow('no picker')
    expect(JSON.stringify(b.docs.current)).not.toContain('the-id')
  })

  /** A bench whose control server cannot be reached from `lost` on, for a while. */
  const outage = (
    failures: number
  ): { b: Bench; lose: () => void; tries: () => number } => {
    const b = bench(screen())
    const { control } = b.ctx.stack
    const { find } = control
    let isLost = false
    let tries = 0
    control.find = async (db, selector) => {
      if (isLost && ++tries <= failures)
        throw new ControlError('Control POST /couch/find: fetch failed')
      return await find(db, selector)
    }
    return {
      b,
      lose: () => {
        isLost = true
      },
      tries: () => tries
    }
  }

  it('tries again to take it out while the stack cannot be reached', async () => {
    const { b, lose, tries } = outage(20)
    const failed = withProjectId(
      b.ctx,
      async () => {
        lose()
        throw new CheckpointFailure('no picker')
      },
      b.clock
    )
    // How the scenario ended stays:
    await expect(failed).rejects.toThrow(new CheckpointFailure('no picker'))
    expect(tries()).toBe(21)
    expect(JSON.stringify(b.docs.current)).not.toContain('the-id')
    expect(b.logs).toEqual([
      `could not take ${PROJECT_ID_SECRET} out of the stack's keys, trying again: Control POST /couch/find: fetch failed`,
      `took ${PROJECT_ID_SECRET} out of the stack's keys`
    ])
  })

  it('says that it is still there when the stack never answers', async () => {
    for (const failsWith of [undefined, 'no picker']) {
      const { b, lose } = outage(Infinity)
      const began = b.clock.now()
      const error: unknown = await withProjectId(
        b.ctx,
        async () => {
          lose()
          if (failsWith != null) throw new CheckpointFailure(failsWith)
        },
        b.clock
      ).catch((e: unknown) => e)
      expect(error).toEqual(
        new HarnessError(
          `${PROJECT_ID_SECRET} is still in the stack's info_keys, and must be taken out by hand: Control POST /couch/find: fetch failed${
            failsWith == null ? '' : '. The scenario had failed: no picker'
          }`
        )
      )
      expect(error).toBeInstanceOf(HarnessError)
      expect(String(error) + b.logs.join()).not.toContain('the-id')
      expect(b.clock.now() - began).toBe(180000)
    }
  })

  it('takes it out when the answer to putting it in is lost', async () => {
    const b = bench(screen())
    const { control } = b.ctx.stack
    const { putDocs } = control
    let isFirst = true
    control.putDocs = async (db, docs) => {
      await putDocs(db, docs)
      if (!isFirst) return
      isFirst = false
      throw new ControlError('Control POST /couch/docs: fetch failed')
    }
    const fn = jest.fn(async () => {})
    await expect(withProjectId(b.ctx, fn, b.clock)).rejects.toThrow(
      ControlError
    )
    expect(fn).not.toHaveBeenCalled()
    expect(JSON.stringify(b.docs.current)).not.toContain('the-id')
  })

  it('is a harness error on a stack without the keys', async () => {
    const b = bench(screen())
    b.docs.current = []
    await expect(withProjectId(b.ctx, async () => {})).rejects.toThrow(
      new HarnessError('The stack has no info_keys for the app')
    )
  })
})

describe('launchOnServedKeys', () => {
  const asked = (userAgent: string): string =>
    JSON.stringify({
      request: {
        host: new URL(LOG_HOSTS.info).hostname,
        method: 'GET',
        uri: '/v1/infoRollup/edge?os=ios',
        headers: { 'User-Agent': [userAgent] }
      }
    })

  it('launches again once the app has its keys, and not on an earlier request', async () => {
    const b = bench(screen())
    b.webLog.push(asked('CFNetwork/1'))
    launches.mockImplementationOnce(async () => {
      b.webLog.push(asked('CFNetwork/1'))
    })
    await launchOnServedKeys(b.ctx, 'phone', b.clock)
    expect(launches).toHaveBeenCalledTimes(2)
    expect(b.calls.every(call => call === 'see Hi')).toBe(true)
    expect(b.calls.length).toBeGreaterThanOrEqual(5)
  })

  it('fails when the app never asks', async () => {
    const b = bench(screen())
    b.webLog.push(asked('CFNetwork/1'))
    await expect(launchOnServedKeys(b.ctx, 'phone', b.clock)).rejects.toThrow(
      /did not ask the stack for its keys within 30 s/
    )
    expect(launches).toHaveBeenCalledTimes(1)
  })
})

describe('outlast', () => {
  it('looks until the time is up', async () => {
    const b = bench(screen())
    await outlast(b.ctx, { text: WALLET }, 3000, 'phone', b.clock.now)
    expect(b.calls).toEqual(Array(3).fill(`see ${WALLET}`))
  })
})

describe('pairing', () => {
  const opened = (n: number): string =>
    `open ${walletConnectLinkOf(`wc:${n}@2`)}`

  /** The scene the strict spec opens its link from, which lists the wallet. */
  const ASSETS = screen(text('Assets'), text(`${WALLET}, 0 ETH`))

  it('is done once the picker shows, by its row or by its title', async () => {
    for (const shown of [PICKER, screen(text(PICKER_TITLE))]) {
      links.mockResolvedValue('wc:1@2')
      const b = bench(screen(), shown)
      await pairFirstTime(b.ctx, WALLET, 'phone', b.clock)
      expect(b.calls).toEqual([opened(1)])
      const again = bench(screen(), shown)
      await pairWithRetry(again.ctx, WALLET, 'phone', again.clock)
      expect(again.calls).toEqual([opened(1)])
      expect(again.logs).toEqual([])
    }
  })

  it('fails strictly on the first link, naming the issue', async () => {
    for (const [shown, platform] of [
      [TIMED_OUT, 'ios'],
      [screen(), 'ios'],
      [ASSETS, 'ios'],
      [ASSETS, 'android']
    ] as const) {
      const b = bench(shown)
      b.ctx.platform = () => platform
      const error: unknown = await pairFirstTime(
        b.ctx,
        WALLET,
        'phone',
        b.clock
      ).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(CheckpointFailure)
      expect(String(error)).toContain('edge-react-gui issue 6422')
      expect(links).toHaveBeenCalledTimes(1)
      links.mockClear()
    }
  })

  it('takes a second link, says so, and closes the first error', async () => {
    const b = bench(TIMED_OUT, TIMED_OUT, screen(), PICKER)
    await pairWithRetry(b.ctx, WALLET, 'phone', b.clock)
    expect(b.calls).toEqual([opened(1), 'tap alertDropdownClose', opened(2)])
    expect(b.logs).toEqual([
      'the first pairing failed (edge-react-gui issue 6422); a second link'
    ])
  })

  it('fails when the second link brings nothing either', async () => {
    const b = bench(TIMED_OUT, TIMED_OUT, screen())
    await expect(
      pairWithRetry(b.ctx, WALLET, 'phone', b.clock)
    ).rejects.toThrow(/second WalletConnect pairing/)
  })
})

describe('pickWallet', () => {
  it("taps the picker's row", async () => {
    const b = bench(PICKER)
    await pickWallet(b.ctx, WALLET, 'phone')
    expect(b.calls).toEqual([`tap walletPickerRow.${WALLET}.ETH`])
  })
})

describe('confirmMessage', () => {
  it('slides the thumb across', async () => {
    const b = bench(SHEET)
    await confirmMessage(b.ctx, 'phone')
    expect(b.calls).toEqual([
      'see Smart Contract Call',
      'swipe 88%, 90% to 2%, 90%'
    ])
  })

  it('never confirms a request that would move money', async () => {
    // An iPhone joins a row's texts:
    for (const row of ['Amount', 'Network Fee, 0.1 ETH', 'Max Total']) {
      const b = bench(screen(...(SHEET.children ?? []), text(row)))
      await expect(confirmMessage(b.ctx, 'phone')).rejects.toThrow(
        /asks for more than a signed message/
      )
      expect(b.calls).toEqual(['see Smart Contract Call'])
    }
  })

  it('is a harness error without the slider, or its place', async () => {
    await expect(confirmMessage(bench(screen()).ctx, 'phone')).rejects.toThrow(
      /no confirming slider/
    )
    await expect(
      confirmMessage(bench(screen({ id: 'confirmSliderThumb' })).ctx, 'phone')
    ).rejects.toThrow(/no bounds for the slider/)
  })
})

describe('disconnectDapp', () => {
  it("opens the dapp's session and ends it", async () => {
    const b = bench(screen())
    await disconnectDapp(b.ctx, 'thirdweb', 'phone')
    expect(b.calls).toEqual([
      'tap thirdweb',
      'see Connected Wallet',
      'tap ^Disconnect$'
    ])
  })
})
