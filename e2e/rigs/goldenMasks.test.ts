import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'

import type { HierarchyNode } from '../core/device'
import type { Box } from '../core/imageMask'
import { CheckpointFailure, HarnessError } from '../core/result'
import {
  galaxyS23,
  iPhone15,
  iPhone15Plus,
  pixel6Pro
} from '../test/barScreens'
import { makeDeviceContext } from '../test/deviceContext'
import { makeFakeDevice } from '../test/fakeDevice'
import { settle } from '../test/settle'
import {
  NAVIGATION_BAR,
  navigationBarRegions,
  syncLineRegions
} from './goldenMasks'

describe('navigationBarRegions', () => {
  it("is the window of a Galaxy S23's three buttons", async () => {
    const device = makeFakeDevice({ elements: galaxyS23 })
    expect(await navigationBarRegions(makeDeviceContext(device))).toEqual([
      { exclude: { x: 0, y: 2196, width: 1080, height: 144 } }
    ])
  })

  it.each<[string, HierarchyNode[]]>([
    ["a Pixel's gesture bar, which it does not list", pixel6Pro],
    ['a bar with no box', [{ id: NAVIGATION_BAR }]],
    [
      'a bar with an empty box',
      [
        {
          id: NAVIGATION_BAR,
          bounds: { x: 0, y: 2340, width: 1080, height: 0 }
        }
      ]
    ]
  ])('masks nothing for %s, and says so', async (_, elements) => {
    const logs: string[] = []
    const context = makeDeviceContext(
      makeFakeDevice({ elements }),
      'android',
      logs
    )
    expect(await navigationBarRegions(context, 'phone')).toEqual([])
    expect(logs).toEqual([
      'the phone lists no navigation bar, so the golden masks none'
    ])
  })

  it('is nothing on an iPhone, whose screen it does not read', async () => {
    const device = makeFakeDevice({ elements: galaxyS23 })
    expect(
      await navigationBarRegions(makeDeviceContext(device, 'ios'))
    ).toEqual([])
    expect(device.steps()).toEqual([])
  })
})

describe('syncLineRegions', () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })
  afterEach(() => {
    jest.useRealTimers()
  })

  const regions = async (
    elements: HierarchyNode[],
    bounds?: Box
  ): ReturnType<typeof syncLineRegions> =>
    await settle(
      syncLineRegions(
        makeDeviceContext(makeFakeDevice({ elements, bounds }), 'ios'),
        'phone'
      )
    )

  // The iPhone 15's screenshot of the same moment has the line there, at
  // rows 294 to 302 of 3 pixels to a point:
  it.each<[string, HierarchyNode[], Box, number]>([
    ['an iPhone 15', iPhone15, { x: 0, y: 0, width: 393, height: 852 }, 98],
    [
      'an iPhone 15 Plus',
      iPhone15Plus,
      { x: 0, y: 0, width: 430, height: 932 },
      103
    ]
  ])(
    'is the strip under the header of %s, as wide as the screen',
    async (_, elements, screen, y) => {
      expect(await regions(elements, screen)).toEqual([
        { exclude: { x: 0, y, width: screen.width, height: 3 } }
      ])
    }
  )

  it('goes by the nearest box as wide as the screen, not one around it', async () => {
    const screen = { x: 0, y: 0, width: 393, height: 852 }
    const around = [{ bounds: screen, children: iPhone15 }]
    expect(await regions(around, screen)).toEqual([
      { exclude: { x: 0, y: 98, width: 393, height: 3 } }
    ])
  })

  it("is the app's failure on a screen without the header", async () => {
    const screen = { x: 0, y: 0, width: 430, height: 932 }
    await expect(regions([{ text: 'Welcome' }], screen)).rejects.toEqual(
      new CheckpointFailure('The header has no side menu button')
    )
  })

  const screen = { x: 0, y: 0, width: 430, height: 932 }
  const button = { id: 'sideMenuButton' }
  it.each<[string, HierarchyNode[], Box | undefined]>([
    ['the screen has no bounds', iPhone15Plus, undefined],
    ['no box around the button is as wide as the screen', [button], screen],
    [
      'only the whole screen is around it',
      [{ bounds: screen, children: [button] }],
      screen
    ]
  ])('is a harness error when %s', async (_, elements, bounds) => {
    await expect(regions(elements, bounds)).rejects.toEqual(
      new HarnessError(
        "The hierarchy gives no bounds for the wallet list's header"
      )
    )
  })

  it('is refused on an Android phone, whose bounds are pixels', async () => {
    const context = makeDeviceContext(makeFakeDevice({ elements: iPhone15 }))
    await expect(syncLineRegions(context)).rejects.toBeInstanceOf(HarnessError)
  })
})
