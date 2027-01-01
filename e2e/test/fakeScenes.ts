import { jest } from '@jest/globals'

import type { CheckpointOptions, EdgeE2eContext } from '../core/context'
import type { ElementSelector, HierarchyNode } from '../core/device'
import { PATTERN_CHARS } from '../rigs/tap'
import { makeDeviceContext } from './deviceContext'
import { commandFailure, type FakeDevice, makeFakeDevice } from './fakeDevice'
import { FRESH_ACCOUNT } from './fakePeer'
import { settle } from './settle'

/** One element of a fake scene: its text, its id, or both, from the top down. */
export interface SceneElement {
  text?: string
  id?: string
  /** A switch beside the text, and whether it is on. */
  on?: boolean
  /** A text beside the text, as a settings row's value. */
  value?: string
  tap?: () => void
}

/**
 * Has a fake phone's asserts look where its taps do: `find` answers the element
 * a selector finds on the scene, or undefined.
 */
export function assertWith(
  device: FakeDevice,
  find: (selector: ElementSelector) => unknown
): void {
  const ok = device.waitForAnimationToEnd.bind(device)
  const nameOf = ({ text, id }: ElementSelector): string =>
    text ?? id ?? 'element'
  device.assertVisible = async (...args) => {
    const selector = args[0] as ElementSelector
    if (find(selector) == null) throw commandFailure(`no ${nameOf(selector)}`)
    return await ok({})
  }
  device.assertNotVisible = async (...args) => {
    const selector = args[0] as ElementSelector
    if (find(selector) != null) {
      throw commandFailure(`still ${nameOf(selector)}`)
    }
    return await ok({})
  }
}

const ROW = 40
const SCREEN = { width: 400, height: 900 }

/**
 * A phone that shows what `draw` answers at each look, one element under the
 * other, and whose taps, asserts and reads all look there. A text matches as
 * on a phone: a whole label first, then as a pattern for a part of one.
 */
export function makeScenePhone(draw: () => SceneElement[]): FakeDevice {
  const device = makeFakeDevice()
  const at = (i: number): NonNullable<HierarchyNode['bounds']> => ({
    x: 20,
    // The first is the header's, clear above the rows:
    y: i === 0 ? 40 : 120 + i * ROW,
    width: 200,
    height: 20
  })
  const find = ({
    text,
    id,
    below
  }: ElementSelector): SceneElement | undefined => {
    const all = draw()
    const from =
      below == null
        ? 0
        : all.findIndex(element => element.text === below.text) + 1
    if (below != null && from === 0) return undefined
    const left = all.slice(from)
    if (id != null) return left.find(element => element.id === id)
    if (text == null) return undefined
    // Mason takes a text with pattern characters for a pattern, brackets too:
    const pattern = new RegExp(text)
    return (
      left.find(
        element => element.text === text && !PATTERN_CHARS.test(text)
      ) ?? left.find(({ text: shown = '' }) => pattern.test(shown))
    )
  }
  const tapOn = device.tapOn.bind(device)
  const ok = async (): ReturnType<typeof tapOn> =>
    await tapOn({ point: '0, 0' })
  const missing = ({ text, id }: ElementSelector): Error =>
    commandFailure(`no ${text ?? id ?? 'element'}`)

  assertWith(device, find)
  device.tapOn = async (...args) => {
    const params = args[0] as ElementSelector & { point?: string }
    const element =
      params.point == null
        ? find(params)
        : draw().find((_, i) => {
            const y = Number(params.point?.split(',')[1])
            return at(i).y <= y && y <= at(i).y + at(i).height
          })
    if (element == null) {
      if (params.optional === true) return await ok()
      throw missing(params)
    }
    element.tap?.()
    return await ok()
  }
  device.scrollUntilVisible = async (...args) => {
    const { element } = args[0] as { element: ElementSelector }
    if (find(element) == null) throw missing(element)
    return await ok()
  }
  device.screenSize = async () => SCREEN
  device.hierarchy = async () => {
    await new Promise(resolve => setTimeout(resolve, 500))
    return {
      children: draw().flatMap(({ text, id, on, value }, i) => {
        const bounds = at(i)
        return [
          { text, id, bounds },
          ...(on == null
            ? []
            : [{ type: 'Switch', checked: on, bounds: { ...bounds, x: 300 } }]),
          ...(value == null
            ? []
            : [{ text: value, bounds: { ...bounds, x: 300 } }])
        ] as HierarchyNode[]
      })
    }
  }
  return device
}

/** Runs a scenario on such a phone, its checkpoints looking at the scene. */
export async function runOnScenes(
  scenario: (ctx: EdgeE2eContext) => Promise<void>,
  device: FakeDevice,
  over: object = {}
): Promise<{ error: unknown; reached: string[] }> {
  const reached: string[] = []
  const ctx = {
    ...makeDeviceContext(device),
    freshAccount: async () => FRESH_ACCOUNT,
    checkpoint: async (name: string, opts: CheckpointOptions) => {
      reached.push(name)
      for (const { absent, ...selector } of opts.expect ?? []) {
        if (absent === true) await device.assertNotVisible(selector)
        else await device.assertVisible(selector)
      }
    },
    ...over
  } as unknown as EdgeE2eContext
  jest.useFakeTimers()
  try {
    const error = await settle(
      scenario(ctx).then(
        () => undefined,
        (error: unknown) => error
      )
    )
    return { error, reached }
  } finally {
    jest.useRealTimers()
  }
}
