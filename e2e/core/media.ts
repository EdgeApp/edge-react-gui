import type { EdgeE2eContext } from './context'
import { type EdgeDevice, isStepFailure } from './device'
import { HarnessError, type MediaRecord, saveRunFile } from './result'

/** Mason's codes for a device that has no screen capture to give. */
const CAPTURE_REFUSED = ['CAPTURE_UNAVAILABLE', 'UNSUPPORTED']

function messageOf(error: unknown): string {
  const { message } = (error ?? {}) as { message?: unknown }
  return typeof message === 'string' ? message : String(error)
}

/** Why Mason refused a capture it cannot make, or undefined for any other error. */
function refusedCapture(error: unknown): string | undefined {
  const { name, code } = (error ?? {}) as { name?: unknown; code?: unknown }
  if (
    name === 'DeviceError' &&
    typeof code === 'string' &&
    CAPTURE_REFUSED.includes(code)
  ) {
    return messageOf(error)
  }
}

/**
 * Why a recording could not be made, or undefined for a fault: Mason refuses
 * a recording it cannot make as a failed step, too.
 */
function unrecorded(error: unknown): string | undefined {
  return (
    refusedCapture(error) ??
    (isStepFailure(error) ? messageOf(error) : undefined)
  )
}

export interface MediaDeps {
  device: (role: string) => EdgeDevice
  runDir: string
  records: MediaRecord[]
}

function checkName(name: string, records: MediaRecord[]): string {
  if (!/^[\w-]+$/.test(name)) {
    throw new HarnessError(
      `Media name ${JSON.stringify(name)} must be letters, digits, _ or -`
    )
  }
  if (records.some(record => record.name === name)) {
    throw new HarnessError(`Media ${name} is used twice in this scenario`)
  }
  return `${name}.mp4`
}

/**
 * Makes `ctx.recordScreen`: Mason's `startRecording`, then `fn`, then
 * `stopRecording` even when `fn` throws, and the device's recording fetched
 * into `<runDir>/<name>.mp4`. A device that refuses to record runs `fn` all
 * the same, and the file is recorded as not available. When `fn` threw, a
 * stop or fetch that fails too is recorded, and `fn`'s error is the one
 * thrown.
 */
export function makeRecordScreen(
  deps: MediaDeps
): EdgeE2eContext['recordScreen'] {
  return async (role, name, fn) => {
    const file = checkName(name, deps.records)
    const device = deps.device(role)
    const record: MediaRecord = {
      name,
      role,
      kind: 'recording',
      verdict: 'not-available'
    }
    deps.records.push(record)

    try {
      await device.startRecording({ path: name })
    } catch (error: unknown) {
      const reason = unrecorded(error)
      if (reason == null) throw error
      Object.assign(record, { verdict: 'not-available', reason })
      await fn()
      return
    }

    let failed: { error: unknown } | undefined
    try {
      await fn()
    } catch (error: unknown) {
      failed = { error }
    }
    try {
      const stopped = await device.stopRecording({ path: name })
      const path =
        typeof stopped.data === 'string'
          ? stopped.data
          : `recordings/${name}.mp4`
      saveRunFile(deps.runDir, file, await device.media.artifact(path))
      Object.assign(record, { verdict: 'saved', file })
    } catch (error: unknown) {
      // After a good `fn`, only a refused capture fails nothing:
      const reason = failed == null ? unrecorded(error) : messageOf(error)
      if (reason == null) throw error
      Object.assign(record, { verdict: 'not-available', reason })
    }
    if (failed != null) throw failed.error
  }
}

/**
 * Makes `ctx.streamScreen`: starts reading the device's live screen, runs
 * `fn` while it reads, and resolves once both are done; the stream stops
 * after `seconds` and is written to `<runDir>/<name>.mp4`. When `fn` threw,
 * a stream or save that fails too is recorded, and `fn`'s error is the one
 * thrown.
 */
export function makeStreamScreen(
  deps: MediaDeps
): EdgeE2eContext['streamScreen'] {
  return async (role, name, opts, fn) => {
    const file = checkName(name, deps.records)
    if (!(opts.seconds > 0)) {
      throw new HarnessError(`Stream ${name} needs a positive seconds`)
    }
    const device = deps.device(role)
    const record: MediaRecord = {
      name,
      role,
      kind: 'stream',
      verdict: 'not-available'
    }
    deps.records.push(record)

    const reading = device.media.stream(opts)
    // Through the chain, so a `fn` that throws before it returns a promise
    // still lets the stream be awaited:
    const [streamed, ran] = await Promise.allSettled([
      reading,
      Promise.resolve().then(fn)
    ])
    if (streamed.status === 'fulfilled') {
      try {
        saveRunFile(deps.runDir, file, streamed.value)
        Object.assign(record, { verdict: 'saved', file })
      } catch (error: unknown) {
        // When `fn` failed first, its error is the one thrown:
        if (ran.status !== 'rejected') throw error
        Object.assign(record, {
          verdict: 'not-available',
          reason: messageOf(error)
        })
      }
    } else {
      const reason = refusedCapture(streamed.reason)
      Object.assign(record, {
        verdict: 'not-available',
        reason: reason ?? messageOf(streamed.reason)
      })
      // A stream that broke, not refused, is a harness error unless `fn`
      // already failed; its reason stays on the record either way:
      if (reason == null && ran.status !== 'rejected') throw streamed.reason
    }
    if (ran.status === 'rejected') throw ran.reason
  }
}
