import type { EdgeDevice, HierarchyNode, Selector } from '../core/device'

/** One command as the fake device received it. */
export interface Recorded {
  command: string
  params?: unknown
}

export interface FakeDeviceOptions {
  /** The texts on screen; `assertVisible` and `tapOn` look here. */
  screen?: string[]
  /** Elements with ids and bounds, for the hierarchy and the tap fallback. */
  elements?: HierarchyNode[]
  /** How many times `tapOn` of a text fails before it works. */
  tapFailures?: Record<string, number>
}

export interface FakeDevice extends EdgeDevice {
  readonly log: Recorded[]
  /** The commands alone, as `name text|id|key|appId`. */
  steps: () => string[]
  screen: string[]
}

function label(
  selector: Selector & { point?: string; optional?: boolean }
): string {
  return selector.text ?? selector.id ?? selector.point ?? '?'
}

/**
 * A device that records every command and answers from a screen of texts.
 * An optional step whose element is missing succeeds, as on a real device.
 */
export function makeFakeDevice(opts: FakeDeviceOptions = {}): FakeDevice {
  const log: Recorded[] = []
  const screen = [...(opts.screen ?? [])]
  const failures = { ...(opts.tapFailures ?? {}) }

  const visible = (selector: Selector): boolean =>
    (selector.text != null && screen.includes(selector.text)) ||
    (selector.id != null &&
      (opts.elements ?? []).some(element => element.id === selector.id))

  const device: FakeDevice = {
    log,
    screen,
    steps: () =>
      log.map(({ command, params }) => {
        const p = (params ?? {}) as Record<string, unknown>
        const detail = p.text ?? p.id ?? p.key ?? p.appId ?? p.link ?? p.point
        if (detail == null) return command
        return `${command} ${
          typeof detail === 'string' ? detail : JSON.stringify(detail)
        }`
      }),

    async tapOn(params) {
      log.push({ command: 'tapOn', params })
      const name = label(params)
      if ((failures[name] ?? 0) > 0) {
        failures[name]--
        throw new Error(`tap on ${name} changed nothing`)
      }
      if (
        params.point == null &&
        !visible(params) &&
        params.optional !== true
      ) {
        throw new Error(`${name} is not visible`)
      }
    },
    async inputText(params) {
      log.push({ command: 'inputText', params })
    },
    async assertVisible(params) {
      log.push({ command: 'assertVisible', params })
      if (!visible(params) && params.optional !== true) {
        throw new Error(`${label(params)} is not visible`)
      }
    },
    async pressKey(params) {
      log.push({ command: 'pressKey', params })
    },
    async scroll(params) {
      log.push({ command: 'scroll', params })
    },
    async back() {
      log.push({ command: 'back' })
    },
    async openLink(params) {
      log.push({ command: 'openLink', params })
    },
    async launchApp(params) {
      log.push({ command: 'launchApp', params })
    },
    async killApp(params) {
      log.push({ command: 'killApp', params })
    },
    async clearState(params) {
      log.push({ command: 'clearState', params })
    },
    async screenshot() {
      log.push({ command: 'screenshot' })
      return Uint8Array.from([0x89, 0x50, 0x4e, 0x47])
    },
    async hierarchy() {
      log.push({ command: 'hierarchy' })
      return {
        children: [...screen.map(text => ({ text })), ...(opts.elements ?? [])]
      }
    },
    async setStatusBar(params) {
      log.push({ command: 'setStatusBar', params })
    }
  }
  return device
}
