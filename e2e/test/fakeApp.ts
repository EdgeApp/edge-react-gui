import { DEVELOP_APP_ID } from '../core/appName'
import { callCli, type CliOptions, type CliResult } from '../core/cliCalls'
import type {
  CheckpointOptions,
  Credentials,
  EdgeE2eContext
} from '../core/context'
import type { ElementSelector, HierarchyNode } from '../core/device'
import { PATTERN_CHARS } from '../rigs/tap'
import {
  commandFailure,
  type FakeDevice,
  makeFakeDevice,
  phoneSelector
} from './fakeDevice'
import { cliAnswer, FRESH_ACCOUNT } from './fakePeer'

/** One element of a fake app's screen. */
export interface FakeNode {
  text?: string
  id?: string
  /** Something lies over it: a phone still lists it, and a tap does not reach it. */
  covered?: boolean
}

/**
 * An app a spec's unit test acts out: what it shows, and what each input
 * does to it. `nodes` lists the screen from top to bottom.
 */
export interface FakeApp {
  nodes: () => FakeNode[]
  /** A tap that lands on an element, which is the nth with its id. */
  tap?: (node: FakeNode, nth: number) => void
  type?: (text: string) => void
  key?: (key: string) => void
  back?: () => void
  swipe?: () => void
  /** The app's data is erased. */
  clear?: () => void
  /** A link opens the app. */
  link?: (link: string) => void
  cli?: (args: string[], env: Record<string, string>) => CliResult
}

/** What a step may say of an element here; `found` refuses any other field. */
const KNOWN_FIELDS = [
  'text',
  'id',
  'below',
  'index',
  'optional',
  'platform',
  'timeout'
]

/** How high each element of a fake screen is, one under the other. */
const ROW_HEIGHT = 40
const ROW_WIDTH = 300

const boundsOf = (index: number): NonNullable<HierarchyNode['bounds']> => ({
  x: 0,
  y: index * ROW_HEIGHT,
  width: ROW_WIDTH,
  height: ROW_HEIGHT
})

/**
 * Whether a phone finds this text by that selector: a pattern or a part,
 * whatever the capitals.
 */
const holds = (text: string, wanted: string): boolean =>
  PATTERN_CHARS.test(wanted)
    ? new RegExp(wanted, 'i').test(text)
    : text.toLowerCase().includes(wanted.toLowerCase())

/**
 * A phone on a fake app. It finds elements as a phone does, by a pattern or a
 * part of a text and by place (`below`, `index`), so a step that would hit
 * another element there does so here.
 */
function makeAppDevice(app: FakeApp): FakeDevice {
  const device = makeFakeDevice()

  function found(selector: ElementSelector): number[] {
    for (const [field, value] of Object.entries(selector)) {
      if (value != null && !KNOWN_FIELDS.includes(field)) {
        throw new Error(`The fake app does not act on the selector's ${field}`)
      }
    }
    const nodes = app.nodes()
    const { text, id, below, index } = selector
    const from = below == null ? -1 : found(below as ElementSelector)[0]
    if (from == null) return []
    const all = nodes.flatMap((node, i) =>
      i > from &&
      (text == null || (node.text != null && holds(node.text, text))) &&
      (id == null || node.id === id)
        ? [i]
        : []
    )
    return index == null ? all : all.slice(Number(index), Number(index) + 1)
  }

  const nameOf = ({ text, id }: ElementSelector): string => text ?? id ?? '?'

  const press = (i: number): void => {
    const nodes = app.nodes()
    const node = nodes[i]
    if (node.covered === true) return
    const nth = nodes.slice(0, i).filter(({ id }) => id === node.id).length
    app.tap?.(node, nth)
  }

  const { tapOn, inputText, pressKey, back, swipe, clearState, openLink } = {
    tapOn: device.tapOn.bind(device),
    inputText: device.inputText.bind(device),
    pressKey: device.pressKey.bind(device),
    back: device.back.bind(device),
    swipe: device.swipe.bind(device),
    clearState: device.clearState.bind(device),
    openLink: device.openLink.bind(device)
  }
  device.tapOn = async params => {
    // The base fake records the step; this one's screen answers it:
    const done = await tapOn({ ...(params as object), optional: true })
    const selector = params as ElementSelector & { point?: string }
    if (selector.point != null) {
      const y = Number(selector.point.split(', ')[1])
      const i = Math.floor(y / ROW_HEIGHT)
      if (app.nodes()[i] != null) press(i)
      return done
    }
    const [i] = found(selector)
    if (i != null) press(i)
    else if (selector.optional !== true) {
      throw commandFailure(`${nameOf(selector)} is not visible`)
    }
    return done
  }
  device.assertVisible = async params => {
    const selector = params as ElementSelector
    phoneSelector('assertVisible', selector)
    device.log.push({ command: 'assertVisible', params })
    if (found(selector).length === 0) {
      throw commandFailure(`${nameOf(selector)} is not visible`)
    }
    return await device.waitForAnimationToEnd({})
  }
  device.assertNotVisible = async params => {
    const selector = params as ElementSelector
    phoneSelector('assertNotVisible', selector)
    device.log.push({ command: 'assertNotVisible', params })
    if (found(selector).length > 0) {
      throw commandFailure(`${nameOf(selector)} is visible`)
    }
    return await device.waitForAnimationToEnd({})
  }
  device.scrollUntilVisible = async params => {
    const { element } = params as { element: ElementSelector }
    phoneSelector('scrollUntilVisible', element)
    device.log.push({ command: 'scrollUntilVisible', params })
    if (found(element).length === 0) {
      throw commandFailure(`${nameOf(element)} never came into view`)
    }
    return await device.waitForAnimationToEnd({})
  }
  device.inputText = async params => {
    const done = await inputText(params)
    app.type?.((params as { text: string }).text)
    return done
  }
  device.pressKey = async params => {
    const done = await pressKey(params)
    app.key?.((params as { key: string }).key)
    return done
  }
  device.back = async (...args) => {
    const done = await back(...args)
    app.back?.()
    return done
  }
  device.clearState = async params => {
    const done = await clearState(params)
    app.clear?.()
    return done
  }
  device.openLink = async params => {
    const done = await openLink(params)
    app.link?.((params as { link: string }).link)
    return done
  }
  device.swipe = async params => {
    const done = await swipe(params)
    app.swipe?.()
    return done
  }
  device.hierarchy = async () => {
    device.log.push({ command: 'hierarchy' })
    return {
      children: app.nodes().map((node, i) => ({ ...node, bounds: boundsOf(i) }))
    }
  }
  device.screenSize = async () => ({
    width: ROW_WIDTH,
    height: app.nodes().length * ROW_HEIGHT
  })
  return device
}

export interface AppRun {
  ctx: EdgeE2eContext
  device: FakeDevice
  /** Each checkpoint that passed, with what it was asked. */
  checkpoints: Array<{ id: string; opts: CheckpointOptions }>
  logs: string[]
}

/** What the fake runner draws for an account the app makes itself. */
export const NEW_CREDENTIALS: Credentials = {
  username: 'e2e-new-user',
  password: 'NewPassword12345678',
  pin: '2580'
}

/** A scenario's context over a fake app, whose checkpoints check `expect`. */
export function runApp(
  app: FakeApp,
  platform: 'android' | 'ios' = 'android'
): AppRun {
  const device = makeAppDevice(app)
  const checkpoints: AppRun['checkpoints'] = []
  const logs: string[] = []
  const ctx = {
    device: () => device,
    platform: () => platform,
    app: () => DEVELOP_APP_ID,
    stack: { name: 'p99' },
    freshAccount: async () => FRESH_ACCOUNT,
    newCredentials: () => NEW_CREDENTIALS,
    log: (line: string) => logs.push(line),
    cli: async (args: string[], opts: CliOptions = {}) =>
      await callCli(
        {
          run: async (args, env) => app.cli?.(args, env) ?? cliAnswer({})
        },
        args,
        opts,
        () => {}
      ),
    checkpoint: async (id: string, opts: CheckpointOptions = {}) => {
      for (const { absent, ...selector } of opts.expect ?? []) {
        if (absent === true) await device.assertNotVisible(selector)
        else await device.assertVisible(selector)
      }
      checkpoints.push({ id, opts })
    }
  } as unknown as EdgeE2eContext
  return { ctx, device, checkpoints, logs }
}
