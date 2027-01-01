import { beforeEach, describe, expect, it, jest } from '@jest/globals'

import en from '../../src/locales/en_US'
import { FIRST_PAIRING_ISSUE, walletConnectLinkOf } from '../core/appLinks'
import type { EdgeE2eContext } from '../core/context'
import type { HierarchyNode } from '../core/device'
import { BlockedError, CheckpointFailure } from '../core/result'
import { makeFakeClock } from '../test/fakeClock'
import { commandFailure } from '../test/fakeDevice'
import { messageToSign, newPairingLink } from './dapp'
import { outlast } from './outlast'
import {
  awaitSignRequest,
  confirmMessage,
  disconnectDapp,
  MONEY_ROWS,
  NO_CLIENT,
  pairFirstTime,
  pairWithRetry,
  PICKER_TITLE,
  pickWallet,
  REQUEST_SHEET
} from './walletConnect'

jest.mock('./dapp')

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
  /** The id no tap finds. */
  missing: { id?: string }
  clock: ReturnType<typeof makeFakeClock>['clock']
}

function bench(...screens: HierarchyNode[]): Bench {
  const calls: string[] = []
  const logs: string[] = []
  const { clock } = makeFakeClock()
  const missing: Bench['missing'] = {}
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
      if (id != null && id === missing.id) throw commandFailure('not found')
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
    log: (line: string) => logs.push(line)
  } as unknown as EdgeE2eContext
  return { ctx, calls, logs, screens, missing, clock }
}

const links = jest.mocked(newPairingLink)

beforeEach(() => {
  let made = 0
  links.mockReset().mockImplementation(async () => `wc:${++made}@2`)
})

describe('outlast', () => {
  it('looks until the time is up, with a pause between two looks', async () => {
    const b = bench(screen())
    const began = b.clock.now()
    await outlast(b.ctx, { text: WALLET }, 5000, 'phone', b.clock)
    expect(b.calls).toEqual(Array(3).fill(`see ${WALLET}`))
    expect(b.clock.now() - began).toBe(5000)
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

  /** What the strict pairing says of a phone that shows this. */
  const failureOf = async (
    shown: HierarchyNode,
    platform: 'android' | 'ios' = 'ios'
  ): Promise<string> => {
    const b = bench(shown)
    b.ctx.platform = () => platform
    links.mockClear()
    const error: unknown = await pairFirstTime(
      b.ctx,
      WALLET,
      'phone',
      b.clock
    ).catch((error: unknown) => error)
    expect(error).toBeInstanceOf(CheckpointFailure)
    expect(links).toHaveBeenCalledTimes(1)
    return String(error)
  }

  it("fails strictly on the first link, naming the issue for the app's own timeout", async () => {
    expect(await failureOf(TIMED_OUT)).toContain(FIRST_PAIRING_ISSUE)
  })

  it('names no issue for anything else, and says what shows', async () => {
    const other = await failureOf(screen(text('Alert! No relay')))
    expect(other).toMatch(/no wallet picker: the app shows Alert! No relay$/)
    for (const platform of ['ios', 'android'] as const) {
      for (const shown of [screen(), ASSETS]) {
        expect(await failureOf(shown, platform)).toMatch(
          /no wallet picker: the app shows no error$/
        )
      }
    }
  })

  /** The app's WalletConnect scene without a client, and what else shows. */
  const noClient = (...others: HierarchyNode[]): HierarchyNode =>
    screen(text('WalletConnect'), text(NO_CLIENT), ...others)

  it("knows an app without a client by the app's own words", () => {
    expect(NO_CLIENT).toBe(
      en.wc_dapp_disconnected.replace('%s', en.wc_walletconnect_title)
    )
  })

  it('fails an app that has no client, which never says an error, with that reason', async () => {
    for (const pair of [pairFirstTime, pairWithRetry]) {
      links.mockClear()
      const b = bench(noClient())
      const began = b.clock.now()
      const error: unknown = await pair(b.ctx, WALLET, 'phone', b.clock).catch(
        (error: unknown) => error
      )
      expect(error).toBeInstanceOf(CheckpointFailure)
      expect(String(error)).toMatch(/no WalletConnect client: .* project id/)
      expect(String(error)).not.toContain(FIRST_PAIRING_ISSUE)
      // Not before a late error had its time too:
      expect(b.clock.now() - began).toBeGreaterThanOrEqual(35000)
      expect(links).toHaveBeenCalledTimes(1)
    }
  })

  it("judges an error as the app's failure, though the scene still says it has no client", async () => {
    const timedOut = text('Alert! Timeout of 20000ms exceeded')
    expect(await failureOf(noClient(timedOut))).toContain(FIRST_PAIRING_ISSUE)
    for (const said of ['Alert! No relay', 'Oops! No relay']) {
      expect(await failureOf(noClient(text(said)))).toContain(said)
    }
  })

  it('goes by what shows after the late wait, not before', async () => {
    const logs: string[] = []
    const after = async (
      shown: HierarchyNode,
      before = noClient()
    ): Promise<unknown> => {
      const b = bench()
      b.ctx.log = line => {
        logs.push(line)
      }
      const began = b.clock.now()
      b.ctx.device().hierarchy = async () => {
        await b.clock.sleep(1000)
        return b.clock.now() - began > 30000 ? shown : before
      }
      return await pairFirstTime(b.ctx, WALLET, 'phone', b.clock).catch(
        (error: unknown) => error
      )
    }
    expect(await after(PICKER)).toBeUndefined()
    // Another error text ends no wait, as no dropdown would be there to close:
    expect(await after(PICKER, screen(text('Oops! No relay')))).toBeUndefined()
    expect(logs).toEqual([
      'the wallet picker came later than 25 s',
      'the wallet picker came later than 25 s'
    ])
    for (const shown of [noClient(...(TIMED_OUT.children ?? [])), screen()])
      expect(await after(shown)).toBeInstanceOf(CheckpointFailure)
  })

  it('looks once more when a read that began in time ends after it', async () => {
    const b = bench()
    const device = b.ctx.device()
    let looks = 0
    device.hierarchy = async () => {
      // One read can stall an iPhone for a minute:
      if (++looks === 1) await b.clock.sleep(60000)
      return looks === 1 ? screen() : PICKER
    }
    await pairFirstTime(b.ctx, WALLET, 'phone', b.clock)
    expect(looks).toBe(2)
  })

  it('quotes no link that the phone did not open', async () => {
    const b = bench(screen())
    b.ctx.device().openLink = async params => {
      throw commandFailure(`Failed to open link: ${JSON.stringify(params)}`)
    }
    const failed = pairFirstTime(b.ctx, WALLET, 'phone', b.clock)
    await expect(failed).rejects.toThrow(
      new CheckpointFailure('The phone did not open the pairing link')
    )
  })

  it('takes a second link, says so, and closes the first error', async () => {
    const b = bench(TIMED_OUT, TIMED_OUT, screen(), PICKER)
    await pairWithRetry(b.ctx, WALLET, 'phone', b.clock)
    expect(b.calls).toEqual([opened(1), 'tap alertDropdownClose', opened(2)])
    expect(b.logs).toEqual([
      `the first pairing failed: the app gave up with "Timeout of 20000ms exceeded" (${FIRST_PAIRING_ISSUE}); a second link`
    ])
  })

  it("waits for the first link's late error, which would end the second's wait", async () => {
    const b = bench()
    const device = b.ctx.device()
    const began = b.clock.now()
    let isClosed = false
    device.hierarchy = async () => {
      await b.clock.sleep(1000)
      if (isClosed) return b.calls.includes(opened(2)) ? PICKER : screen()
      return b.clock.now() - began > 30000 ? TIMED_OUT : screen()
    }
    const { tapOn } = device
    device.tapOn = async params => {
      isClosed = true
      return await tapOn(params)
    }
    await pairWithRetry(b.ctx, WALLET, 'phone', b.clock)
    expect(b.calls).toEqual([opened(1), 'tap alertDropdownClose', opened(2)])
  })

  it('fails on another error of the first link, with no second one', async () => {
    const other = screen(text('Alert! No relay'), {
      id: 'alertDropdownClose',
      bounds: THUMB
    })
    const b = bench(other)
    await expect(
      pairWithRetry(b.ctx, WALLET, 'phone', b.clock)
    ).rejects.toThrow(/does not say "Timeout of 20000ms exceeded": .*No relay/)
    expect(b.calls).toEqual([opened(1)])
  })

  it('fails when the second link brings nothing either', async () => {
    const b = bench(TIMED_OUT, TIMED_OUT, screen())
    await expect(
      pairWithRetry(b.ctx, WALLET, 'phone', b.clock)
    ).rejects.toThrow(
      /second WalletConnect pairing .* either: the app shows no error/
    )
  })
})

describe('pickWallet', () => {
  it("taps the picker's row", async () => {
    const b = bench(PICKER)
    await pickWallet(b.ctx, WALLET, 'phone')
    expect(b.calls).toEqual([`tap walletPickerRow.${WALLET}.ETH`])
  })

  it('finds the wallet by its name below the search when its row has no id', async () => {
    const b = bench(screen())
    b.missing.id = `walletPickerRow.${WALLET}.ETH`
    await pickWallet(b.ctx, WALLET, 'phone')
    expect(b.calls.at(-1)).toBe(`tap ${WALLET}`)
  })
})

describe('awaitSignRequest', () => {
  it('says how long the sheet took', async () => {
    const b = bench()
    await awaitSignRequest(b.ctx, 'phone', b.clock)
    expect(b.calls).toEqual([`see ${REQUEST_SHEET}`])
    expect(b.logs).toEqual(['the request to sign came in 1 s'])
    expect(REQUEST_SHEET).toBe(en.wc_smartcontract_title)
  })

  /** What becomes of a wait for a sheet that never shows. */
  const missed = async (look: () => Promise<unknown>): Promise<unknown[]> => {
    const b = bench()
    jest.mocked(messageToSign).mockImplementation(look)
    b.ctx.device().assertVisible = async () => {
      throw commandFailure('not visible')
    }
    const error = await awaitSignRequest(b.ctx, 'phone', b.clock).catch(
      (error: unknown) => error
    )
    return [error, ...b.logs]
  }

  it("blocks when the dapp's server gave no message", async () => {
    for (const message of ['server error', 'unanswered'])
      expect(await missed(async () => message)).toEqual([
        new BlockedError("The dapp's server gave no message to sign")
      ])
  })

  it('leaves any other missing sheet to the checkpoint, and says what it knows', async () => {
    expect(await missed(async () => 'answered')).toEqual([
      undefined,
      'no request to sign within 60 s; the dapp had its message'
    ])
    const unknown = [
      undefined,
      'no request to sign within 60 s; whether the dapp had its message is not known'
    ]
    expect(await missed(async () => 'not sent')).toEqual(unknown)
    const away = async (): Promise<never> => {
      throw new BlockedError('The browser could not look')
    }
    expect(await missed(away)).toEqual(unknown)
  })

  it('passes on any other error', async () => {
    const b = bench()
    b.ctx.device().assertVisible = async () => {
      throw new Error('the scenario has ended')
    }
    await expect(awaitSignRequest(b.ctx, 'phone', b.clock)).rejects.toThrow(
      'the scenario has ended'
    )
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

  it("knows a transaction by the app's own labels", () => {
    expect(MONEY_ROWS).toEqual([
      en.string_amount,
      en.wc_smartcontract_network_fee,
      en.wc_smartcontract_max_total
    ])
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
