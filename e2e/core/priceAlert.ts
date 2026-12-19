import type { RateHistoryEntry } from './rateHistory'
import { HarnessError } from './result'
import { poll, type PollOptions } from './serverChecks'

// Setting off a price alert on a stack. The push server's price-change
// daemon compares the price now with the price an hour and a day earlier,
// read from the rates server for those dates (rounded down to five
// minutes). A fixed-mode rates server answers a past date with no stored
// row from the current fixed rate, so a scenario stores the asset's earlier
// price first, then moves the fixed rate past the alert's threshold.

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE

/**
 * The asset's price as stored rows around an hour and a day before `now`
 * (ms). Each window is wide enough for the daemon's lookups across a slow
 * run, and ends well before `now`, so the price now still comes from the
 * fixed rate.
 */
export function priceAlertHistory(
  now: number,
  pluginId: string,
  price: number
): RateHistoryEntry[] {
  const window = (back: number): RateHistoryEntry => ({
    from: new Date(now - back - 2 * HOUR).toISOString(),
    to: new Date(now - back + 30 * MINUTE).toISOString(),
    crypto: { [pluginId]: price }
  })
  return [window(HOUR), window(24 * HOUR)]
}

/**
 * The price that crosses an hourly threshold (percent) from `price`: twice
 * the threshold up, unrounded, so a low price moves by the same share as a
 * high one and is never 0.
 */
export function priceAlertRate(
  price: number,
  hourlyChange: number | undefined
): number {
  if (hourlyChange == null) throw new Error('the alert has no hourlyChange')
  if (!(hourlyChange > 0)) {
    throw new Error(
      `the alert's hourlyChange must be positive, not ${hourlyChange}`
    )
  }
  return price * (1 + (2 * hourlyChange) / 100)
}

/** The push server's units whose logs say what became of a price alert. */
export type PushUnit = 'push-price-change' | 'push-publish'

/**
 * Reads a unit's log from the offset taken before the price moved. A caller
 * that logs what it read does so itself.
 */
export type PushLogReader = (unit: PushUnit) => Promise<string>

/** The most publish-log lines a failed wait quotes; the run log has all. */
const QUOTED_PUBLISH_LINES = 10

/**
 * Waits for the publish daemon to take the device's message (`Send to
 * device: <id>`, logged before it calls Firebase). By then the app has
 * registered its device and alert, so what is left is the stack's: the
 * rates server's restart, the price-change daemon, RabbitMQ and the
 * publish daemon. A wait that runs out is a `HarnessError` that quotes the
 * price-change daemon's decision and the publish log's last lines, each
 * also written in full to `log`, since the run takes its stack down with
 * those logs.
 */
export async function waitForSend(
  deviceId: string,
  readLog: PushLogReader,
  log: (line: string) => void,
  opts: Pick<PollOptions, 'tries' | 'intervalMs' | 'sleep'> = {}
): Promise<void> {
  try {
    await poll(
      'push sent to the device by the publish daemon',
      async () =>
        (await readLog('push-publish')).includes(`Send to device: ${deviceId}`)
          ? true
          : undefined,
      {
        ...opts,
        waitsOn: 'stack',
        why: () =>
          "the stack's rates server, price-change daemon (unit push-price-change), RabbitMQ or publish daemon (unit push-publish) sent nothing"
      }
    )
  } catch (error: unknown) {
    // Only the wait running out is explained; a failed read is its own:
    if (!(error instanceof HarnessError)) throw error
    error.message += `\n${await noSendReport(readLog, log)}`
    throw error
  }
}

/**
 * What the push server's logs say about a push that never reached the
 * publish daemon. A log that cannot be read is noted, not thrown, so the
 * wait's own error still reaches the run.
 */
async function noSendReport(
  readLog: PushLogReader,
  log: (line: string) => void
): Promise<string> {
  const parts: string[] = []
  for (const unit of ['push-price-change', 'push-publish'] as const) {
    let text: string
    try {
      text = await readLog(unit)
    } catch (readError: unknown) {
      parts.push(`the ${unit} log could not be read: ${messageOf(readError)}`)
      continue
    }
    log(`${unit} log:\n${text}`)
    parts.push(
      unit === 'push-price-change'
        ? priceChangeReport(text)
        : publishReport(text)
    )
  }
  return parts.join('\n')
}

/**
 * The price-change daemon's decision since the price moved. It logs
 * `Sending price change` once it queues a push and `Failed event` when a
 * rate lookup or the queueing throws, and nothing when it finds no rate or
 * a change under the alert's threshold.
 */
export function priceChangeReport(log: string): string {
  const lines = log
    .split('\n')
    .filter(
      line =>
        line.includes('Sending price change') || line.includes('Failed event')
    )
  return lines.length === 0
    ? 'push-price-change logged neither "Sending price change" nor "Failed event": the daemon found no rate, or no change past the threshold'
    : `push-price-change logged:\n${lines.join('\n')}`
}

/** The publish log's last lines since the price moved. */
export function publishReport(log: string): string {
  const lines = log.split('\n').filter(line => line.trim() !== '')
  if (lines.length === 0) return 'push-publish logged nothing'
  const quoted = lines.slice(-QUOTED_PUBLISH_LINES)
  return `push-publish logged${
    quoted.length < lines.length ? ` (last ${quoted.length} lines)` : ''
  }:\n${quoted.join('\n')}`
}

/**
 * The lines of the push server's publish log, read from before the price
 * moved, that show a send went wrong for good: any capture (a delivering
 * stack never captures), and for the device a send error (`Unknown error`,
 * which includes Firebase refusing the message) or a token Firebase called
 * unregistered (`Disabling device`). The publish daemon acks the message
 * after either, so no later send follows them. A successful send logs
 * nothing, and so does a dropped one, so only the phone shows that a push
 * was delivered.
 */
export function sendFailures(log: string, deviceId: string): string[] {
  return log
    .split('\n')
    .filter(
      line => line.includes('Captured push') || sendFailed(line, deviceId)
    )
}

/**
 * `sendFailures`, plus the device's failures before the send (`Failed to
 * handle message`, whose `body` names the device: its sender could not be
 * built, or a CouchDB read failed). The publish daemon nacks that message
 * with requeue, so a later delivery may still succeed: such a line explains
 * a notification that never came, and says nothing once one has. The
 * daemon logs `Send to device: <id>` before any of these, so a caller reads
 * the log again once the send has settled.
 */
export function publishFailures(log: string, deviceId: string): string[] {
  return log
    .split('\n')
    .filter(
      line =>
        line.includes('Captured push') ||
        sendFailed(line, deviceId) ||
        (line.includes(deviceId) && line.includes('Failed to handle message'))
    )
}

function sendFailed(line: string, deviceId: string): boolean {
  return (
    line.includes(deviceId) &&
    (line.includes('Unknown error') || line.includes('Disabling device'))
  )
}

/**
 * Runs the check that the notification is on the phone, then judges the
 * publish log (`readPublish`, read again once the send has settled):
 * - The check passes: the run fails only on a capture or a send error for
 *   the device (`sendFailures`), the outcomes no redelivery follows.
 * - The check fails, and the log shows why (`publishFailures`): the push
 *   server failed to send, which is the stack's fault, not the app's, so a
 *   `HarnessError` carries both texts, with the check's error as `cause`.
 * - The check fails, and the log shows nothing: the check's own error.
 * - The check fails, and the log cannot be read: the check's own error,
 *   with a note.
 */
export async function checkDelivered(
  check: () => Promise<void>,
  readPublish: () => Promise<string>,
  deviceId: string
): Promise<void> {
  try {
    await check()
  } catch (error: unknown) {
    let log: string
    try {
      log = await readPublish()
    } catch (readError: unknown) {
      if (error instanceof Error) {
        error.message += `\nthe publish log could not be read: ${messageOf(
          readError
        )}`
      }
      throw error
    }
    const failures = publishFailures(log, deviceId)
    if (failures.length === 0) throw error
    // This lib has no Error options, so the cause is set by hand:
    throw Object.assign(
      new HarnessError(`${messageOf(error)}\n${notDelivered(failures)}`),
      { cause: error }
    )
  }
  const failures = sendFailures(await readPublish(), deviceId)
  if (failures.length > 0) throw new HarnessError(notDelivered(failures))
}

function notDelivered(failures: string[]): string {
  return `The push server did not deliver the push:\n${failures.join('\n')}`
}

/** The Price Notification modal's buttons, as it lists them. */
export const PRICE_MODAL_BUTTONS = ['Buy', 'Sell', 'Exchange'] as const

/** What the modal asks, after the push's own text. */
export const PRICE_QUESTION = 'Would you like to buy, sell, or exchange'

/**
 * Which of the Price Notification modal's buttons the screen shows, from
 * its texts in the hierarchy's order. The tab bar behind the modal says Buy,
 * Sell and Exchange too, and comes before the modal, so only a label after
 * the modal's message counts. With no message there is no modal.
 */
export function priceModalButtons(texts: string[]): string[] {
  const message = texts.findIndex(text => text.includes(PRICE_QUESTION))
  if (message < 0) return []
  const after = texts.slice(message + 1)
  return PRICE_MODAL_BUTTONS.filter(label => after.includes(label))
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
