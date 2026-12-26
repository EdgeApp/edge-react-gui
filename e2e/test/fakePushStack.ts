import type { ControlClient, FixedRates } from '../core/control'
import type { PushUnit } from '../core/priceAlert'
import type { CouchDoc } from '../stack/couch'
import { matchSelector } from './fakeCouch'
import type { FakeDevice } from './fakeDevice'

/** The account the fake stack's push devices hold, as `ctx.account` has it. */
export const PUSH_ACCOUNT = {
  username: 'hello',
  password: 'password',
  loginId: 'bG9naW4='
}

export interface FakePushStackOptions {
  /** The Bitcoin alert's threshold, in percent; 3 by default. */
  hourlyChange?: unknown
  /** What each unit logs once the price moves; by default, that it sent. */
  logs?: Partial<Record<PushUnit, string>>
}

export interface FakePushStack {
  control: Pick<
    ControlClient,
    'find' | 'serverLog' | 'putDocs' | 'removeDocs' | 'setFixedRates'
  >
  /**
   * Each change to the stack, in order: `{ rates }`, `{ put: db, ids }` or
   * `{ remove: db, ids }`.
   */
  calls: unknown[]
  /** The phone's steps up to the moment Bitcoin's price moved. */
  stepsAtMove: string[]
}

/** What an earlier run left in each unit's log. */
const EARLIER_LOGS: Record<PushUnit, string> = {
  'push-price-change': 'Sending price change\n',
  'push-publish': 'Send to device: earlier\n'
}

/** The login another account's push device holds. */
export const OTHER_LOGIN_ID = 'b3RoZXI='

/** A push device that holds one login, with any more of its fields. */
export const pushDevice = (
  _id: string,
  loginId: string,
  fields: Partial<CouchDoc> = {}
): CouchDoc => ({
  _id,
  loginIds: [loginId],
  deviceToken: `${_id}-token`,
  ...fields
})

const isBitcoin = (override: FixedRates['overrides'][number]): boolean =>
  'pluginId' in override && override.pluginId === 'bitcoin'

/** One of a device's price alerts; `trigger` adds to every trigger. */
const alertOf =
  (deviceId: string, trigger: object) =>
  (
    name: string,
    type: string,
    pluginId: string,
    hourlyChange: unknown,
    state = 'waiting'
  ): CouchDoc => ({
    _id: `${deviceId}-${name}`,
    deviceId,
    state,
    trigger: { type, pluginId, hourlyChange, ...trigger }
  })

/**
 * The alerts of a device that are nearly its waiting hourly Bitcoin one, each
 * wrong in one way and with a threshold of its own: one sent, one of a price
 * level, one of Ethereum. `trigger` adds to every trigger, such as its
 * `currencyPair`.
 */
export const nearMissesOf = (
  deviceId: string,
  trigger: object = {}
): CouchDoc[] => {
  const alert = alertOf(deviceId, trigger)
  return [
    alert('sent', 'price-change', 'bitcoin', 7, 'complete'),
    alert('level', 'price-level', 'bitcoin', 8),
    alert('ethereum', 'price-change', 'ethereum', 5)
  ]
}

/** A device's alerts: the hourly Bitcoin one is last, behind its near misses. */
export const alertsOf = (
  deviceId: string,
  bitcoinChange: unknown,
  trigger: object = {}
): CouchDoc[] => [
  ...nearMissesOf(deviceId, trigger),
  alertOf(deviceId, trigger)(
    'bitcoin',
    'price-change',
    'bitcoin',
    bitcoinChange
  )
]

/**
 * A delivering stack that an earlier run used: its device `earlier` still
 * holds the login, and its lines are still in the push server's logs. Once
 * `device` launches the app, this launch's device `mine` registers, beside
 * `other`, which holds another login. Each device has its own alerts, and
 * Bitcoin's threshold is `hourlyChange`.
 *
 * `find` honours its selector and `serverLog` its offset, so a caller that
 * asks for too much gets the wrong document or an earlier run's lines.
 */
export function makeFakePushStack(
  device: FakeDevice,
  opts: FakePushStackOptions = {}
): FakePushStack {
  const logs: Record<PushUnit, string> = {
    'push-price-change': 'Sending price change\n',
    'push-publish': 'Send to device: mine\n',
    ...opts.logs
  }
  const { hourlyChange = 3 } = opts
  const calls: unknown[] = []
  const stepsAtMove: string[] = []
  let moved = false

  const docsIn = (db: string): CouchDoc[] => {
    const launched = device.log.some(({ command }) => command === 'launchApp')
    const devices = [
      pushDevice('earlier', PUSH_ACCOUNT.loginId),
      ...(launched
        ? [
            pushDevice('other', OTHER_LOGIN_ID),
            pushDevice('mine', PUSH_ACCOUNT.loginId)
          ]
        : [])
    ]
    if (db === 'push-devices') return devices
    if (db === 'push-events') {
      return devices.flatMap(doc => alertsOf(doc._id, hourlyChange))
    }
    throw new Error(`fake push stack: no database ${db}`)
  }

  return {
    calls,
    stepsAtMove,
    control: {
      find: async (db, selector) =>
        docsIn(db).filter(doc => matchSelector(doc, selector)),
      serverLog: async (unit, since = 0) => {
        if (unit !== 'push-price-change' && unit !== 'push-publish') {
          throw new Error(`fake push stack: no unit ${unit}`)
        }
        const text = EARLIER_LOGS[unit] + (moved ? logs[unit] : '')
        const from = since === 'end' ? text.length : since
        return { unit, from, to: text.length, text: text.slice(from) }
      },
      putDocs: async (db, docs) => {
        calls.push({ put: db, ids: docs.map(doc => doc._id) })
      },
      removeDocs: async (db, ids) => {
        calls.push({ remove: db, ids })
      },
      setFixedRates: async rates => {
        calls.push({ rates })
        const overrides = rates?.overrides ?? []
        if (!moved && overrides.some(isBitcoin)) {
          moved = true
          stepsAtMove.push(...device.steps())
        }
      }
    }
  }
}
