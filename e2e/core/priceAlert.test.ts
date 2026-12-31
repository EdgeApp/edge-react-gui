import { describe, expect, it } from '@jest/globals'

import {
  checkDelivered,
  priceAlertHistory,
  priceAlertRate,
  priceChangeReport,
  priceModalButtons,
  publishFailures,
  publishReport,
  type PushUnit,
  sendFailures,
  waitForSend
} from './priceAlert'
import { rateHistoryDocs } from './rateHistory'
import { CheckpointFailure, HarnessError } from './result'

// As the publish daemon's catch logs it: the queued message as text, with
// the device id inside, then the error:
const failedLine = (deviceId: string): string =>
  JSON.stringify({
    level: 40,
    msg: 'Failed to handle message',
    body: JSON.stringify({ deviceId, message: { title: 'BTC' } }),
    error: { message: 'Connection refused' }
  })
const SENT = '{"level":30,"msg":"Send to device: mine"}'
const UNKNOWN = '{"level":30,"deviceId":"mine","msg":"Unknown error"}'
const CAPTURED = '{"level":30,"captureId":"c1","msg":"Captured push"}'

const NOW = Date.UTC(2026, 11, 13, 20, 7, 30)
const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE

describe('priceAlertHistory', () => {
  it('stores the price around an hour and a day before now, and not now', () => {
    const history = priceAlertHistory(NOW, 'bitcoin', 10000)
    expect(history).toEqual([
      {
        from: new Date(NOW - 3 * HOUR).toISOString(),
        to: new Date(NOW - 30 * MINUTE).toISOString(),
        crypto: { bitcoin: 10000 }
      },
      {
        from: new Date(NOW - 26 * HOUR).toISOString(),
        to: new Date(NOW - 23.5 * HOUR).toISOString(),
        crypto: { bitcoin: 10000 }
      }
    ])

    // The daemon asks for the rate an hour and a day back, floored to five
    // minutes; each of those slots is a stored row, and now's slot is not:
    const slot = (time: number): string =>
      new Date(Math.floor(time / (5 * MINUTE)) * 5 * MINUTE).toISOString()
    const ids = rateHistoryDocs(history).map(doc => doc._id)
    for (const lag of [0, 10 * MINUTE, 25 * MINUTE]) {
      expect(ids).toContain(slot(NOW + lag - HOUR))
      expect(ids).toContain(slot(NOW + lag - 24 * HOUR))
      expect(ids).not.toContain(slot(NOW + lag))
    }
  })
})

describe('priceAlertRate', () => {
  it('moves the price twice the threshold up', () => {
    expect(priceAlertRate(10000, 3)).toBeCloseTo(10600)
    expect(priceAlertRate(2500, 0.5)).toBeCloseTo(2525)
  })

  it('moves a low price by the same share, unrounded', () => {
    expect(priceAlertRate(10, 3)).toBeCloseTo(10.6)
    expect(priceAlertRate(0.4, 3)).toBeCloseTo(0.424)
  })

  it('refuses a missing or empty threshold', () => {
    expect(() => priceAlertRate(10000, undefined)).toThrow(
      'the alert has no hourlyChange'
    )
    expect(() => priceAlertRate(10000, NaN)).toThrow(
      "the alert's hourlyChange must be positive, not NaN"
    )
    expect(() => priceAlertRate(10000, 0)).toThrow('not 0')
  })
})

describe('publishFailures', () => {
  it('finds nothing in a send that logged no outcome', () => {
    expect(publishFailures(`${SENT}\n`, 'mine')).toEqual([])
  })

  it("finds any capture, and the device's own send errors", () => {
    const disabled = '{"level":30,"msg":"Disabling device: mine"}'
    const other = '{"level":30,"deviceId":"stale","msg":"Unknown error"}'
    expect(
      publishFailures(
        [SENT, CAPTURED, UNKNOWN, disabled, other].join('\n'),
        'mine'
      )
    ).toEqual([CAPTURED, UNKNOWN, disabled])
  })

  it("finds the device's message the daemon failed to handle, not another's", () => {
    const failed = failedLine('mine')
    expect(
      publishFailures([SENT, failed, failedLine('stale')].join('\n'), 'mine')
    ).toEqual([failed])
  })
})

describe('sendFailures', () => {
  it('finds captures and send errors, not a message the daemon requeued', () => {
    const disabled = '{"level":30,"msg":"Disabling device: mine"}'
    expect(
      sendFailures(
        [failedLine('mine'), SENT, CAPTURED, UNKNOWN, disabled].join('\n'),
        'mine'
      )
    ).toEqual([CAPTURED, UNKNOWN, disabled])
  })
})

describe('waitForSend', () => {
  const quick = { tries: 3, sleep: async () => {} }
  const logsOf =
    (logs: Partial<Record<PushUnit, string | Error>>) =>
    async (unit: PushUnit): Promise<string> => {
      const log = logs[unit] ?? ''
      if (log instanceof Error) throw log
      return log
    }

  it('returns once the publish daemon takes the message', async () => {
    const lines: string[] = []
    let reads = 0
    await waitForSend(
      'mine',
      async () => (++reads === 2 ? SENT : ''),
      line => lines.push(line),
      quick
    )
    expect(reads).toBe(2)
    expect(lines).toEqual([])
  })

  it("blames the stack, quoting the price-change daemon's decision and the publish log", async () => {
    const decided = '{"level":30,"msg":"Sending price change"}'
    const other = '{"level":30,"msg":"Send to device: stale"}'
    const lines: string[] = []
    const error = await waitForSend(
      'mine',
      logsOf({
        'push-price-change': `started\n${decided}\n`,
        'push-publish': `${other}\n`
      }),
      line => lines.push(line),
      quick
    ).catch((error: unknown) => error)
    expect(error).toBeInstanceOf(HarnessError)
    expect((error as Error).message).toBe(
      [
        "No push sent to the device by the publish daemon within 4 s: the stack's rates server, price-change daemon (unit push-price-change), RabbitMQ or publish daemon (unit push-publish) sent nothing",
        'push-price-change logged:',
        decided,
        'push-publish logged:',
        other
      ].join('\n')
    )
    expect(lines).toEqual([
      `push-price-change log:\nstarted\n${decided}\n`,
      `push-publish log:\n${other}\n`
    ])
  })

  it('says when the price-change daemon decided nothing, and notes a log it cannot read', async () => {
    const error = await waitForSend(
      'mine',
      async unit => {
        if (unit === 'push-publish') return ''
        throw new Error('control down')
      },
      () => {},
      quick
    ).catch((error: unknown) => error)
    expect((error as Error).message).toMatch(
      /sent nothing\nthe push-price-change log could not be read: control down\npush-publish logged nothing$/
    )

    const quiet = await waitForSend(
      'mine',
      logsOf({ 'push-price-change': 'started\n' }),
      () => {},
      quick
    ).catch((error: unknown) => error)
    expect((quiet as Error).message).toContain(
      'push-price-change logged neither "Sending price change" nor "Failed event"'
    )
  })

  it('rethrows a failed read as it is', async () => {
    const readError = new Error('control down')
    await expect(
      waitForSend(
        'mine',
        async () => {
          throw readError
        },
        () => {},
        quick
      )
    ).rejects.toBe(readError)
  })
})

describe('priceChangeReport', () => {
  it('quotes a failed event', () => {
    const failed = '{"level":40,"msg":"Failed event","id":"e1"}'
    expect(priceChangeReport(`started\n${failed}`)).toBe(
      `push-price-change logged:\n${failed}`
    )
  })
})

describe('publishReport', () => {
  it('quotes only the last lines of a long log', () => {
    const lines = Array.from({ length: 12 }, (_, i) => `line ${i}`)
    expect(publishReport(lines.join('\n'))).toBe(
      `push-publish logged (last 10 lines):\n${lines.slice(2).join('\n')}`
    )
  })
})

describe('checkDelivered', () => {
  const failing = (error: Error) => async () => {
    throw error
  }

  it('passes a shown notification whose message was requeued, then sent', async () => {
    const log = [SENT, failedLine('mine'), SENT].join('\n')
    await expect(
      checkDelivered(
        async () => {},
        async () => log,
        'mine'
      )
    ).resolves.toBeUndefined()
  })

  it('blames the stack for a shown notification after a capture or a send error', async () => {
    const error = await checkDelivered(
      async () => {},
      async () => [SENT, UNKNOWN].join('\n'),
      'mine'
    ).catch((error: unknown) => error)
    expect(error).toBeInstanceOf(HarnessError)
    expect((error as Error).message).toBe(
      `The push server did not deliver the push:\n${UNKNOWN}`
    )
  })

  it("rethrows the check's own failure when the log shows nothing wrong", async () => {
    const failure = new CheckpointFailure('Checkpoint push-real-shade: no')
    await expect(
      checkDelivered(failing(failure), async () => SENT, 'mine')
    ).rejects.toBe(failure)
    expect(failure.message).toBe('Checkpoint push-real-shade: no')
  })

  it('blames the stack, with both texts and the cause, when the log says why', async () => {
    const failure = new CheckpointFailure('Checkpoint push-real-shade: no')
    const failed = failedLine('mine')
    const error = await checkDelivered(
      failing(failure),
      async () => [SENT, failed].join('\n'),
      'mine'
    ).catch((error: unknown) => error)
    expect(error).toBeInstanceOf(HarnessError)
    expect((error as Error).message).toBe(
      `Checkpoint push-real-shade: no\nThe push server did not deliver the push:\n${failed}`
    )
    expect((error as { cause?: unknown }).cause).toBe(failure)
  })

  it("notes a log it cannot read on the check's own failure", async () => {
    const failure = new CheckpointFailure('Checkpoint push-real-shade: no')
    await expect(
      checkDelivered(
        failing(failure),
        async () => {
          throw new Error('control down')
        },
        'mine'
      )
    ).rejects.toBe(failure)
    expect(failure.message).toBe(
      'Checkpoint push-real-shade: no\nthe publish log could not be read: control down'
    )
  })
})

describe('priceModalButtons', () => {
  const TABS = ['Home', 'Assets', 'Buy', 'Sell', 'Exchange']
  const MESSAGE =
    'Bitcoin (BTC) is up +6% to $10,600 in the last hour. Would you like to buy, sell, or exchange BTC?'

  it('finds the three buttons after the message', () => {
    expect(
      priceModalButtons([
        ...TABS,
        'Price Notification',
        MESSAGE,
        'Buy',
        'Sell',
        'Exchange'
      ])
    ).toEqual(['Buy', 'Sell', 'Exchange'])
  })

  it('ignores the tab bar before the message', () => {
    expect(priceModalButtons([...TABS, MESSAGE])).toEqual([])
  })

  it('leaves out a missing button, and a longer label that holds its name', () => {
    expect(
      priceModalButtons([...TABS, MESSAGE, 'Buy', 'Sell Crypto', 'Exchange'])
    ).toEqual(['Buy', 'Exchange'])
  })

  it('answers none without the message', () => {
    expect(priceModalButtons(TABS)).toEqual([])
  })

  it('reads a label listed twice once', () => {
    // As Android lists a button and the text inside it:
    expect(
      priceModalButtons([MESSAGE, 'Buy', 'Buy', 'Sell', 'Exchange', 'Exchange'])
    ).toEqual(['Buy', 'Sell', 'Exchange'])
  })
})
