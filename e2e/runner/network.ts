// The networks of a scenario's phones, for `ctx.network`. A Mason conditioner
// on the gateway shapes a phone's traffic by its Wi-Fi address, so nothing on
// the phone itself is changed. The phones are shared, so whatever a scenario
// leaves is put back here:
//
//   - `prove` sets a shape of 1 ms on each phone and clears it, before the
//     scenario starts. Mason's listing says `trafficShaping` for any phone
//     with a Wi-Fi address; only the conditioner knows whether that address is
//     on a network it shapes, and its refusal blocks the run.
//   - `end` clears what a scenario that threw or was interrupted left. It
//     never rejects, since its callers release the phones after it.
//   - A call that Mason refuses is never the app's failure: a shape that
//     cannot be set blocks the run, and one that cannot be cleared is a
//     harness error.
//   - An iPhone gives up a Wi-Fi that carries nothing, in its own time, and may
//     join another. A scenario that cut one proves where it is as its last step
//     (`proveReached`, core/network.ts); `unchecked` names one that did not.

import { type EdgeDevice, isCommandFailure } from '../core/device'
import type { Platform } from '../core/e2eSpec'
import type { NetworkShape, PhoneNetworkMaker } from '../core/network'
import { BlockedError, HarnessError } from '../core/result'
import type { DevicesClient } from './devices'
import { Blocked } from './errors'
import type { Timers } from './mesh'
import { hide } from './redact'

/**
 * The longest each of the two tries to clear a phone's shape takes at the end.
 * `INTERRUPTED_WAIT_MS` (lanes.ts) holds it twice: raise it with this.
 */
export const RESTORE_MS = 20_000

/** The shape that proves a phone can be shaped: too little to notice. */
const PROOF: NetworkShape = { latencyMs: 1 }

export interface NetworkPhone {
  id: string
  platform: Platform
  appId: string
}

export interface PhoneNetworkDeps {
  /** Role → its phone. */
  phones: Record<string, NetworkPhone>
  /** The scenario's phones are attached with Mason's captures off. */
  noCaptures: boolean
  /** Ends the scenario's own device calls; answers the client underneath. */
  takeOver: () => { client: DevicesClient; idle: Promise<void> }
  say: (line: string) => void
  timers?: Timers
}

export interface PhoneNetwork extends PhoneNetworkMaker {
  /** Blocks unless the conditioner shapes every phone now. */
  prove: (devices: Pick<DevicesClient, 'attach'>) => Promise<void>
  /** Clears every shape the scenario left. Runs once, and never rejects. */
  end: () => Promise<void>
  /** Whether `end` has a shape to clear, for a lane that is ending. */
  isEnding: () => boolean
  /** Why a phone may still be shaped, if one may. */
  fault: () => string | undefined
  /** What is not known of an iPhone that was cut, if anything. */
  unchecked: () => string | undefined
}

const saidOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

export function makePhoneNetwork(deps: PhoneNetworkDeps): PhoneNetwork {
  const { phones, noCaptures, takeOver } = deps
  const timers: Timers = deps.timers ?? { setTimeout, clearTimeout }
  /** The roles whose phones may be shaped. */
  const shaped = new Set<string>()
  /** The iPhones that were cut, until one is known to be where it was. */
  const cut = new Set<string>()
  /** The scenario no longer has the phones. */
  let isOver = false
  let ending: Promise<void> | undefined

  const say = (line: string): void => {
    deps.say(hide(`network: ${line}`))
  }

  const phoneOf = (role: string): NetworkPhone => {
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
            say(`${what}: ${saidOf(error)}`)
            return false
          }
        ),
        late
      ])
    } finally {
      timers.clearTimeout(timer)
    }
  }

  const clear = async (client: DevicesClient, role: string): Promise<void> => {
    const { id, platform, appId } = phones[role]
    const reset = async (): Promise<void> => {
      const handle = await client.attachDevice({
        device: id,
        platform,
        appId,
        noAppInstall: true,
        ...client.attachOptionsOf(id, platform, { noCaptures })
      })
      await client.edgeDevice(handle).resetTrafficShape()
    }
    const isClear =
      (await within(RESTORE_MS, `clearing ${id}`, reset())) ||
      // Mason clears a phone's shape when its session ends:
      (await within(RESTORE_MS, `detaching ${id}`, client.detach(id)))
    if (!isClear) return
    shaped.delete(role)
    say(`${id}: the shape the scenario left is cleared`)
  }

  return {
    async shape(role, device, shape) {
      const { platform } = phoneOf(role)
      // Noted first: an answer that is lost may still have shaped the phone.
      shaped.add(role)
      if (platform === 'ios' && shape.lossPct === 100) cut.add(role)
      try {
        await device.setTrafficShape(shape)
      } catch (error) {
        if (!isCommandFailure(error)) throw error
        throw new BlockedError(
          `Mason cannot shape ${role}'s network: ${saidOf(error)}`
        )
      }
    },
    async restore(role, device) {
      phoneOf(role)
      try {
        await device.resetTrafficShape()
      } catch (error) {
        if (!isCommandFailure(error)) throw error
        throw new HarnessError(
          `Mason could not restore ${role}'s network: ${saidOf(error)}`
        )
      }
      shaped.delete(role)
    },
    reached(role) {
      cut.delete(role)
    },
    async prove(devices) {
      for (const [role, { id, platform, appId }] of Object.entries(phones)) {
        const device: EdgeDevice = await devices.attach(id, {
          platform,
          appId,
          noCaptures
        })
        try {
          await device.setTrafficShape(PROOF)
          await device.resetTrafficShape()
        } catch (error) {
          if (!isCommandFailure(error)) throw error
          throw new Blocked(
            `Mason cannot shape the network of ${role}, ${id}: ${saidOf(error)}`
          )
        }
      }
    },
    async end() {
      // Before the first call, which an ending lane lets through by it:
      isOver = true
      ending ??= (async () => {
        if (shaped.size === 0) return
        const { client } = takeOver()
        await Promise.all(
          [...shaped].map(async role => {
            await clear(client, role)
          })
        )
      })().catch((error: unknown) => {
        say(`the clean-up broke: ${saidOf(error)}`)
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
