import { beforeEach, describe, expect, it, jest } from '@jest/globals'

import type { HierarchyNode } from '../../../core/device'
import { HarnessError } from '../../../core/result'
import { makeFakeControl } from '../../../test/fakeControl'
import {
  makeScenePhone,
  runOnScenes,
  type SceneElement
} from '../../../test/fakeScenes'
import type * as Mocks from '../../../test/walletSpecMocks'
import spec from './promotion.e2e'

const PROMOTED =
  'When multiple exchanges can fill an order, the current promotion always prefers:'

const mockApp = {
  scene: 'settings' as 'settings' | 'promotions' | 'exchange',
  modal: false,
  code: '',
  promoted: false,
  /** Promotion Settings has the code's own row. */
  listed: false,
  fault: undefined as string | undefined
}

jest.mock('../../../rigs/launch', () =>
  jest.requireActual<typeof Mocks>('../../../test/walletSpecMocks').launch()
)
jest.mock('../../../rigs/login', () =>
  jest.requireActual<typeof Mocks>('../../../test/walletSpecMocks').login()
)
jest.mock('../../../rigs/modals', () =>
  jest.requireActual<typeof Mocks>('../../../test/walletSpecMocks').modals()
)
jest.mock('../../../rigs/sideMenu', () =>
  jest.requireActual<typeof Mocks>('../../../test/walletSpecMocks').sideMenu()
)
jest.mock('../../../rigs/navigation', () => ({
  goBack: async () => {
    mockApp.scene = 'settings'
  }
}))

const link = (text: string, scene: typeof mockApp.scene): SceneElement => ({
  text,
  tap: () => {
    mockApp.scene = scene
  }
})

function draw(): SceneElement[] {
  const { scene, modal, promoted, fault } = mockApp
  if (scene === 'settings') {
    return [
      { id: 'chevronBack' },
      link('Exchange Settings', 'exchange'),
      link('Promotion Settings', 'promotions')
    ]
  }
  if (scene === 'promotions') {
    return [
      {
        text: 'Add promotion code',
        tap: () => {
          mockApp.modal = true
        }
      },
      ...(modal ? [{ id: 'textInputModal.textInput' }] : []),
      ...(mockApp.listed ? [{ text: mockApp.code }] : [])
    ]
  }
  return [
    { id: 'chevronBack' },
    ...(promoted && fault !== 'hides the promotion'
      ? [
          { text: PROMOTED },
          {
            // An iPhone's row, with its icons around its label:
            text:
              fault === 'names another exchange'
                ? ', ChangeNOW, \uE001'
                : ', Thorchain, \uE001',
            tap: () => {
              if (fault !== 'keeps the promotion') mockApp.promoted = false
            }
          }
        ]
      : [{ text: 'Pick best price' }]),
    { text: 'Preferred Exchange' },
    ...(fault === 'is built without the exchange'
      ? []
      : [{ text: 'Thorchain', on: true }])
  ]
}

async function run(): Promise<
  Awaited<ReturnType<typeof runOnScenes>> & { left: string[] }
> {
  const docs = new Map<string, any>()
  const device = makeScenePhone(draw)
  const read = device.hierarchy.bind(device)
  device.hierarchy = async () => {
    const { children = [] } = await read()
    const words = children.find(({ text }) => text === PROMOTED)?.bounds
    if (words == null) return { children }
    // A row further down comes first in the tree, and an iPhone lists the closed
    // side menu off the screen, with an item between the words and their row:
    const isLater = ({ text }: HierarchyNode): boolean =>
      text === 'Preferred Exchange'
    return {
      children: [
        ...children.filter(isLater),
        { text: 'Markets', bounds: { ...words, x: 420, y: words.y + 25 } },
        ...children.filter(child => !isLater(child))
      ]
    }
  }
  const inputText = device.inputText.bind(device)
  device.inputText = async (...args) => {
    mockApp.code = (args[0] as { text: string }).text
    return await inputText(...args)
  }
  const pressKey = device.pressKey.bind(device)
  device.pressKey = async (...args) => {
    const promo = docs.get(docs.get(mockApp.code)?.promotion)
    if (mockApp.fault === 'never answers') return await pressKey(...args)
    // The modal closes on a refusal too:
    mockApp.modal = false
    if (mockApp.fault !== 'refuses the code' && promo != null) {
      mockApp.listed = true
      const [plugin] = promo.plugins
      mockApp.promoted =
        plugin.preferredSwap === true && plugin.pluginId === 'thorchain'
    }
    return await pressKey(...args)
  }
  const control = makeFakeControl({
    putDocs: async (_, added) => {
      for (const doc of added) docs.set(doc._id, doc)
    },
    removeDocs: async (_, ids) => {
      for (const id of ids) docs.delete(id)
    }
  })
  const ended = await runOnScenes(spec.scenarios.chosenExchange, device, {
    stack: { control }
  })
  return { ...ended, left: [...docs.keys()] }
}

describe('the promoted exchange spec', () => {
  beforeEach(() => {
    Object.assign(mockApp, {
      scene: 'settings',
      modal: false,
      code: '',
      promoted: false,
      listed: false,
      fault: undefined
    })
  })

  it('passes when the promotion is named and can be removed', async () => {
    const { error, reached, left } = await run()
    expect(error).toBeUndefined()
    expect(reached).toEqual(['promoted-exchange', 'default-again'])
    expect(left).toEqual([])
  })

  it.each([
    ['never answers', "did not take the promotion's code"],
    ['refuses the code', 'once its modal has closed'],
    ['hides the promotion', `no ${PROMOTED}`],
    ['names another exchange', 'says "ChangeNOW", not "Thorchain"'],
    ['keeps the promotion', 'does not show "Pick best price" once']
  ])('fails when the app %s, and cleans up', async (fault, message) => {
    mockApp.fault = fault
    const { error, left } = await run()
    expect(String(error)).toContain(message)
    expect(left).toEqual([])
  })

  it('blames the setup for a build without the exchange', async () => {
    mockApp.fault = 'is built without the exchange'
    const { error, reached } = await run()
    expect(error).toBeInstanceOf(HarnessError)
    expect(reached).toEqual([])
  })
})
