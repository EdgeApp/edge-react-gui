// The networks of a scenario's phones, for `ctx.network`. A Mason conditioner
// on the gateway shapes a phone's traffic by its Wi-Fi address, so nothing on
// the phone itself is changed. The phones are shared, so whatever a scenario
// leaves is put back here:
//
//   - `prove` sets a shape of 1 ms on each phone and clears it, before the
//     scenario starts. Mason's listing says `trafficShaping` for any phone
//     with a Wi-Fi address; only the conditioner knows whether that address is
//     on a network it shapes, and its refusal blocks the run.
//   - `end` clears what a scenario that threw or was interrupted left. Only a
//     reset that Mason answered counts: Mason resets a phone whose session ends
//     too, but answers the detach all the same when that reset fails. It never
//     rejects, since its callers release the phones after it.
//   - A call that Mason refuses is never the app's failure: a shape that
//     cannot be set blocks the run, and one that cannot be cleared is a
//     harness error.
//   - An iPhone gives up a Wi-Fi that carries nothing, in its own time, and may
//     join another. A scenario that cut one proves where it is as its last step
//     (`proveReached`, core/network.ts); `unchecked` names one that did not.

import { errorMessage } from '../../src/util/errorMessage'
import { type EdgeDevice, engineCodeOf } from '../core/device'
import type { NetworkShape, PhoneNetworkMaker } from '../core/network'
import { BlockedError, HarnessError } from '../core/result'
import type { DevicesClient } from './devices'
import { Blocked } from './errors'
import type { Timers } from './mesh'
import { type ScenarioPhone, TAKE_OVER_MS } from './photos'
import { hide } from './redact'

/**
 * The longest each of the two tries to clear a phone's shape takes at the end,
 * after up to TAKE_OVER_MS (photos.ts) for the calls in flight.
 * `INTERRUPTED_WAIT_MS` (lanes.ts) holds that and this twice: raise it with
 * this.
 */
export const RESTORE_MS = 20_000

/** The shape that proves a phone can be shaped: too little to notice. */
const PROOF: NetworkShape = { latencyMs: 1 }

export interface PhoneNetworkDeps {
  /** Role → its phone. */
  phones: Record<string, ScenarioPhone>
  /** The scenario's phones are attached with Mason's captures off. */
  noCaptures: boolean
  /** Ends the scenario's own device calls; answers the client underneath. */
  takeOver: () => { client: DevicesClient; idle: Promise<void> }
  say: (line: string) => void
  timers?: Timers
}

export interface PhoneNetwork extends PhoneNetworkMaker {
  /** Blocks unless the conditioner shapes the role's phone now. */
  prove: (devices: Pick<DevicesClient, 'attach'>, role: string) => Promise<void>
  /** Clears every shape that is left. Runs once, and never rejects. */
  end: () => Promise<void>
  /** Whether `end` has a shape to clear, for a lane that is ending. */
  isEnding: () => boolean
  /** Why a phone may still be shaped, if one may. */
  fault: () => string | undefined
  /** What is not known of an iPhone that was cut, if anything. */
  unchecked: () => string | undefined
}

/**
 * Whether Mason said no to a shape or its reset: the command failed, or the
 * phone's host has no conditioner for it.
 */
const isRefusal = (error: unknown): boolean =>
  ['COMMAND_FAILED', 'UNSUPPORTED'].includes(engineCodeOf(error) ?? '')

export function makePhoneNetwork(deps: PhoneNetworkDeps): PhoneNetwork {
  const { phones, noCaptures, takeOver } = deps
  const timers: Timers = deps.timers ?? { setTimeout, clearTimeout }
  /** The roles whose phones may be shaped. */
  const shaped = new Set<string>()
  /** The iPhones that were cut, until one is known to be where it was. */
  const cut = new Set<string>()
  /** The shapes on their way to Mason, which a reset may overtake. */
  const sending = new Set<{ role: string; sent: Promise<unknown> }>()
  /** The scenario no longer has the phones. */
  let isOver = false
  let ending: Promise<void> | undefined

  const say = (line: string): void => {
    deps.say(hide(`network: ${line}`))
  }

  const phoneOf = (role: string): ScenarioPhone => {
    const phone = phones[role]
    if (phone == null) throw new HarnessError(`Network: no role ${role}`)
    if (isOver) throw new HarnessError('Network: the scenario has ended')
    return phone
  }

  /** Whether the work ended well within `ms`. It never rejects. */
  const within = async (
    ms: number,
    what: string,
    work: Promise<unknown>
  ): Promise<boolean> => {
    let timer: unknown
    const late = new Promise<boolean>(resolve => {
      timer = timers.setTimeout(() => {
        say(`${what}: no answer within ${ms / 1000} s`)
        resolve(false)
      }, ms)
    })
    try {
      return await Promise.race([
        work.then(
          () => true,
          (error: unknown) => {
            say(`${what}: ${errorMessage(error)}`)
            return false
          }
        ),
        late
      ])
    } finally {
      timers.clearTimeout(timer)
    }
  }

  /**
   * Shapes a role's phone, noted before Mason is asked: an answer that is lost
   * may still have shaped it. So may a command that failed: Mason gives up on a
   * conditioner after 10 s, and its relay refuses a shape that was applied with
   * a warning. Only `UNSUPPORTED` says that nothing was sent, so it alone leaves
   * the notes as they were.
   */
  const set = async (
    role: string,
    device: EdgeDevice,
    shape: NetworkShape
  ): Promise<void> => {
    const isCut = phones[role].platform === 'ios' && shape.lossPct === 100
    const added = [shaped, ...(isCut ? [cut] : [])].filter(
      roles => !roles.has(role)
    )
    for (const roles of added) roles.add(role)
    const call = { role, sent: device.setTrafficShape(shape) }
    sending.add(call)
    try {
      await call.sent
    } catch (error) {
      if (engineCodeOf(error) === 'UNSUPPORTED')
        for (const roles of added) roles.delete(role)
      throw error
    } finally {
      sending.delete(call)
    }
  }

  /** Notes an answered reset, which says nothing of a shape still being sent. */
  const wasReset = (role: string): void => {
    if (![...sending].some(call => call.role === role)) shaped.delete(role)
  }

  /**
   * Resets a phone's shape on a fresh attach, and answers whether Mason did.
   * One that is late sends nothing more: its attach would meet the session of
   * the try after it.
   */
  const reset = async (
    client: DevicesClient,
    { id, platform, appId }: ScenarioPhone,
    detaches: boolean
  ): Promise<boolean> => {
    let isLate = false
    const goOn = (): void => {
      if (isLate) throw new HarnessError('out of time')
    }
    const work = async (): Promise<void> => {
      if (detaches) {
        // With no session left there is nothing to end, so the attach decides:
        await client.detach(id).catch((error: unknown) => {
          say(`detaching ${id}: ${errorMessage(error)}`)
        })
        goOn()
      }
      const handle = await client.attachDevice({
        device: id,
        platform,
        appId,
        noAppInstall: true,
        ...client.attachOptionsOf(id, platform, { noCaptures })
      })
      goOn()
      await client.edgeDevice(handle).resetTrafficShape()
    }
    const isReset = await within(RESTORE_MS, `clearing ${id}`, work())
    isLate = !isReset
    return isReset
  }

  const clear = async (client: DevicesClient, role: string): Promise<void> => {
    const phone = phones[role]
    const isClear =
      (await reset(client, phone, false)) || (await reset(client, phone, true))
    if (!isClear) return
    wasReset(role)
    if (!shaped.has(role))
      say(`${phone.id}: the shape it was left with is cleared`)
  }

  return {
    async shape(role, device, shape) {
      phoneOf(role)
      try {
        await set(role, device, shape)
      } catch (error) {
        if (!isRefusal(error)) throw error
        throw new BlockedError(
          `Mason cannot shape ${role}'s network: ${errorMessage(error)}`
        )
      }
    },
    async restore(role, device) {
      phoneOf(role)
      try {
        await device.resetTrafficShape()
      } catch (error) {
        if (!isRefusal(error)) throw error
        throw new HarnessError(
          `Mason could not restore ${role}'s network: ${errorMessage(error)}`
        )
      }
      wasReset(role)
    },
    reached(role) {
      cut.delete(role)
    },
    async prove(devices, role) {
      const { id, platform, appId } = phoneOf(role)
      const device: EdgeDevice = await devices.attach(id, {
        platform,
        appId,
        noCaptures
      })
      // The end may have come meanwhile, and it runs once:
      phoneOf(role)
      const ask = async (
        what: string,
        send: () => Promise<unknown>
      ): Promise<void> => {
        try {
          await send()
        } catch (error) {
          if (!isRefusal(error)) throw error
          throw new Blocked(
            `Mason cannot ${what} the network of ${role}, ${id}: ${errorMessage(
              error
            )}`
          )
        }
      }
      await ask('shape', async () => {
        await set(role, device, PROOF)
      })
      // One that is refused leaves the shape to `end`:
      await ask('restore', async () => await device.resetTrafficShape())
      wasReset(role)
    },
    async end() {
      // Before the first call, which an ending lane lets through by it:
      isOver = true
      ending ??= (async () => {
        if (shaped.size === 0) return
        const { client, idle } = takeOver()
        // A shape still on its way to Mason would land after the reset. The
        // proof's is none of the scenario's calls, which `idle` waits for:
        await within(
          TAKE_OVER_MS,
          'the calls in flight',
          Promise.allSettled([
            idle,
            ...[...sending].map(async ({ sent }) => await sent)
          ])
        )
        await Promise.all(
          [...shaped].map(async role => {
            await clear(client, role)
          })
        )
      })().catch((error: unknown) => {
        say(`the clean-up broke: ${errorMessage(error)}`)
      })
      await ending
    },
    isEnding: () => isOver && shaped.size > 0,
    fault: () =>
      shaped.size === 0
        ? undefined
        : `the network of ${[...shaped].join(', ')} may still be shaped`,
    unchecked: () =>
      cut.size === 0
        ? undefined
        : `the network of ${[...cut].join(
            ', '
          )} was cut, and where the phone is was not checked afterwards`
  }
}
