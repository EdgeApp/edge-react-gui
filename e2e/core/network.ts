import type { ControlClient, StackHandle } from './control'
import type { EdgeDevice } from './device'
import type { Platform } from './e2eSpec'
import { BlockedError, HarnessError } from './result'
import { stackRequests } from './serverChecks'

/** A shape of Mason's `setTrafficShape`, in both directions. */
export interface NetworkShape {
  latencyMs?: number
  lossPct?: number
}

/** The runner's side of `ctx.network`: it puts back whatever a scenario leaves. */
export interface PhoneNetworkMaker {
  /** Shapes a phone's traffic; `blocked` when Mason cannot. */
  shape: (
    role: string,
    device: EdgeDevice,
    shape: NetworkShape
  ) => Promise<void>
  /** Clears the shape; a harness error when Mason cannot. */
  restore: (role: string, device: EdgeDevice) => Promise<void>
  /** Notes that a phone that was cut is known to be where it was. */
  reached: (role: string) => void
}

/** What `ctx.network(role)` answers: the network of one of the phones. */
export interface ScenarioNetwork {
  /**
   * Drops everything the phone sends and receives. Answers the end of the
   * stack's web log once the cut holds. The log has a request when it ends, so
   * one already under way at the cut can come after that offset. For a strict
   * count from it, stop the app before the cut.
   */
  cut: () => Promise<number>
  /** Holds every packet back by this long, in each direction. */
  delay: (latencyMs: number) => Promise<void>
  /** Ends a cut or a delay. Safe with none. */
  restore: () => Promise<void>
  /**
   * The last step of a scenario that cut an iPhone, which gives up a Wi-Fi that
   * carries nothing, in its own time, and may join another, where a shape no
   * longer reaches it. A short second cut must silence the app that is started
   * under it, and the app must be heard again after it. Anything else is a
   * harness error, since the phone is then not where it was. The app is stopped
   * before the cut, so that no request of it is under way.
   */
  proveReached: (app: AppSwitch) => Promise<void>
}

/** How `proveReached` stops the app, and starts it again. */
export interface AppSwitch {
  stop: () => Promise<void>
  start: () => Promise<void>
}

/** How long the proof's cut listens for the app, counted from the app's start. */
export const PROOF_QUIET_MS = 5000

/**
 * The longest the proof's cut may last and still prove something. An iPhone
 * gives a silent Wi-Fi up after anything from 12 s to more than four minutes,
 * so the cut is kept as short as the app's start allows. A phone may still
 * leave in one of 12 to 30 s.
 */
export const PROOF_CUT_MS = 30000

/** How long after a cut the app has to be heard by the stack. */
export const HEARD_MS = 60000

/** The pause between two looks at the web log. */
const LOOK_MS = 1500

/** What a phone that may have changed networks makes of a run. */
const LOOK_AT_IT = 'it may be on another network, and must be looked at by hand'

export interface ScenarioNetworkParts {
  role: string
  device: EdgeDevice
  platform: Platform
  maker: PhoneNetworkMaker
  control: Pick<ControlClient, 'serverLog'>
  hosts: StackHandle['hosts']
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

export function makeScenarioNetwork(
  parts: ScenarioNetworkParts
): ScenarioNetwork {
  const {
    role,
    device,
    platform,
    maker,
    control,
    hosts,
    now = Date.now,
    sleep = async (ms: number) => {
      await new Promise(resolve => setTimeout(resolve, ms))
    }
  } = parts

  const logEnd = async (): Promise<number> =>
    (await control.serverLog('caddy', 'end')).to
  const heardSince = async (since: number): Promise<number> =>
    stackRequests(
      (await control.serverLog('caddy', since)).text,
      hosts,
      platform
    ).length

  const cut = async (): Promise<number> => {
    await maker.shape(role, device, { lossPct: 100 })
    return await logEnd()
  }
  const restore = async (): Promise<void> => {
    await maker.restore(role, device)
  }

  return {
    cut,
    delay: async latencyMs => {
      await maker.shape(role, device, { latencyMs })
    },
    restore,
    async proveReached({ stop, start }) {
      if (platform !== 'ios') {
        throw new HarnessError(
          `proveReached: ${role} is not an iPhone, and only an iPhone leaves its Wi-Fi during a cut`
        )
      }
      await stop()
      const cutAt = now()
      let failure: { error: unknown } | undefined
      try {
        const since = await cut().catch((error: unknown) => {
          // Mason shaped this phone before, so a refusal says that it moved:
          throw error instanceof BlockedError
            ? new HarnessError(`${error.message}: ${LOOK_AT_IT}`)
            : error
        })
        await start()
        const quietUntil = now() + PROOF_QUIET_MS
        for (;;) {
          const heard = await heardSince(since)
          if (heard > 0) {
            throw new HarnessError(
              `${role}'s app sent the stack ${heard} request(s) while its network was cut: ${LOOK_AT_IT}`
            )
          }
          if (now() >= quietUntil) break
          await sleep(LOOK_MS)
        }
      } catch (error) {
        failure = { error }
      }
      try {
        await restore()
      } catch (error) {
        // The runner tries again, and says so if the phone stays shaped:
        failure ??= { error }
      }
      if (failure != null) throw failure.error
      const lasted = now() - cutAt
      if (lasted > PROOF_CUT_MS) {
        throw new HarnessError(
          `The proof that ${role} is still on its network took ${Math.round(
            lasted / 1000
          )} s, long enough for the phone to leave it: ${LOOK_AT_IT}`
        )
      }
      // The app that failed to connect may wait long before it tries again:
      await stop()
      const since = await logEnd()
      await start()
      const deadline = now() + HEARD_MS
      while ((await heardSince(since)) === 0) {
        if (now() >= deadline) {
          throw new HarnessError(
            `${role}'s app sent the stack nothing in the ${
              HEARD_MS / 1000
            } s after its network was restored: ${LOOK_AT_IT}`
          )
        }
        await sleep(LOOK_MS)
      }
      maker.reached(role)
    }
  }
}
