import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { EdgeE2eContext } from './context'
import type { EdgeDevice } from './device'
import { HarnessError, type MediaRecord } from './result'

/** Mason's codes for a device that has no screen capture to give. */
const CAPTURE_REFUSED = ['CAPTURE_UNAVAILABLE', 'UNSUPPORTED']

function refusedCapture(error: unknown): string | undefined {
  const { name, code, message } = (error ?? {}) as {
    name?: unknown
    code?: unknown
    message?: unknown
  }
  if (
    name === 'DeviceError' &&
    typeof code === 'string' &&
    CAPTURE_REFUSED.includes(code)
  ) {
    return typeof message === 'string' ? message : code
  }
}

/** `startRecording` failing as a step: the device could not start a capture. */
function failedStart(error: unknown): string | undefined {
  const { name, code, message } = (error ?? {}) as {
    name?: unknown
    code?: unknown
    message?: unknown
  }
  if (name === 'DeviceError' && code === 'COMMAND_FAILED') {
    return typeof message === 'string' ? message : String(code)
  }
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

function save(runDir: string, file: string, bytes: Uint8Array): void {
  try {
    mkdirSync(runDir, { recursive: true })
    writeFileSync(join(runDir, file), bytes)
  } catch (error: unknown) {
    throw new HarnessError(`Saving ${file}: ${String(error)}`)
  }
}

/**
 * Makes `ctx.recordScreen`: Mason's `startRecording`, then `fn`, then
 * `stopRecording` even when `fn` throws, and the device's recording fetched
 * into `<runDir>/<name>.mp4`. A device that refuses to record runs `fn`
 * all the same, and the file is recorded as not available.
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
      // Mason refuses a recording it cannot make as a failed step, too:
      const reason = refusedCapture(error) ?? failedStart(error)
      if (reason == null) throw error
      Object.assign(record, { verdict: 'not-available', reason })
      await fn()
      return
    }
    try {
      await fn()
    } finally {
      const stopped = await device.stopRecording({ path: name })
      const path =
        typeof stopped.data === 'string'
          ? stopped.data
          : `recordings/${name}.mp4`
      save(deps.runDir, file, await device.media.artifact(path))
      Object.assign(record, { verdict: 'saved', file })
    }
  }
}

/**
 * Makes `ctx.streamScreen`: starts reading the device's live screen, runs
 * `fn` while it reads, and resolves once both are done; the stream stops
 * after `seconds` and is written to `<runDir>/<name>.mp4`.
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
    const [streamed, ran] = await Promise.allSettled([reading, fn()])
    if (streamed.status === 'fulfilled') {
      save(deps.runDir, file, streamed.value)
      Object.assign(record, { verdict: 'saved', file })
    } else {
      const reason = refusedCapture(streamed.reason)
      if (reason == null) {
        if (ran.status === 'rejected') throw ran.reason
        throw streamed.reason
      }
      Object.assign(record, { verdict: 'not-available', reason })
    }
    if (ran.status === 'rejected') throw ran.reason
  }
}
