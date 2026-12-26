import { Platform } from 'react-native'
import { getBrand, getDeviceId } from 'react-native-device-info'

import packageJson from '../../package.json'
import { e2eStackServers } from './e2eStack'

/**
 * THROWAWAY, for https://github.com/EdgeApp/edge-react-gui/issues/6396.
 * Records what passes through two search fields, and nothing else, and hands
 * it to the test stack's logs server once the field has been quiet.
 */
export type TextTraceField = 'walletList' | 'createList'

interface TraceEvent {
  /** One count for both fields, so a gap shows a lost event. */
  n: number
  /** Milliseconds since the epoch, with a fraction. */
  t: number
  f: TextTraceField
  k: string
  [detail: string]: unknown
}

const QUIET_MS = 3000
const BATCH_EVENTS = 1000

const session = Math.floor(Math.random() * 0xffffffff).toString(16)
const epoch = Date.now() - performance.now()
let count = 0
let batch = 0
let events: TraceEvent[] = []
let timer: ReturnType<typeof setTimeout> | undefined

export function traceText(
  field: TextTraceField | undefined,
  kind: string,
  detail: object = {}
): void {
  if (field == null) return
  events.push({
    n: ++count,
    t: epoch + performance.now(),
    f: field,
    k: kind,
    ...detail
  })
  if (timer != null) clearTimeout(timer)
  timer = setTimeout(() => {
    timer = undefined
    upload().catch(() => {})
  }, QUIET_MS)
}

async function upload(): Promise<void> {
  // Only ever to a test stack, never to the production logs server:
  const stack = e2eStackServers()
  if (stack == null || events.length === 0) return
  // Small enough for the logs server, whose payloads have a limit:
  const sent = events.slice(0, BATCH_EVENTS)
  events = events.slice(BATCH_EVENTS)
  const id = `textTrace_${session}_${++batch}`
  try {
    const response = await fetch(`${stack.logsServer}/v1/log/`, {
      method: 'PUT',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        isoDate: new Date().toISOString(),
        uniqueId: id,
        userMessage: id,
        deviceInfo: `${getBrand()} ${getDeviceId()}`,
        appVersion: packageJson.version,
        OS: `${Platform.OS} ${Platform.Version}`,
        accounts: [],
        data: JSON.stringify(sent)
      })
    })
    if (!response.ok) throw new Error(`status ${response.status}`)
    if (events.length > 0 && timer == null) await upload()
  } catch (error: unknown) {
    events = [...sent, ...events]
  }
}
