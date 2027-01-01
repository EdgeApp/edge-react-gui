import { describe, expect, it } from '@jest/globals'

import {
  gboardNodes,
  noPicture,
  SAMSUNG_DIMMED,
  samsungImage,
  samsungNodes
} from '../test/keyboardScreens'
import type { HierarchyNode } from './device'
import type { Image } from './imageMask'
import { iconContrast, type KeyboardReading, readKeyboard } from './keyboards'
import { HarnessError } from './result'

const ALL = { microphone: true, suggestions: true }
const NONE = { microphone: false, suggestions: false }

describe('readKeyboard on Gboard', () => {
  const read = async (nodes: HierarchyNode[]): Promise<KeyboardReading> =>
    await readKeyboard({ nodes, picture: noPicture })

  it.each([
    [true, ALL],
    [false, NONE]
  ])('reads its strip with no picture, offering: %s', async (offers, all) => {
    expect(await read(gboardNodes(offers))).toEqual({
      keyboard: 'Gboard',
      ...all
    })
  })

  it('has no suggestions until a text is typed', async () => {
    const nodes = gboardNodes(true).filter(
      ({ id }) => id?.endsWith('fixed_candidates') !== true
    )
    expect(await read(nodes)).toMatchObject({
      microphone: true,
      suggestions: false
    })
  })

  it('cannot tell while the strip is turned off', async () => {
    const nodes = gboardNodes(true).filter(
      ({ type }) => type !== 'VoiceDictationButton'
    )
    await expect(read(nodes)).rejects.toThrow(
      /Cannot tell what Gboard offers: it shows no voice typing button/
    )
  })
})

describe('readKeyboard on Samsung Keyboard', () => {
  const read = async (
    image: Image,
    nodes = samsungNodes()
  ): Promise<KeyboardReading> =>
    await readKeyboard({ nodes, picture: async () => image })

  it.each([
    ['light', false],
    ['dark', true]
  ])('tells active from dimmed icons on the %s theme', async (_, dark) => {
    const keyboard = 'Samsung Keyboard'
    expect(await read(samsungImage({ dark }))).toEqual({ keyboard, ...ALL })
    expect(await read(samsungImage({ ...SAMSUNG_DIMMED, dark }))).toEqual({
      keyboard,
      ...NONE
    })
  })

  it('reads the microphone apart from the tools', async () => {
    const image = samsungImage({ tools: SAMSUNG_DIMMED.tools })
    expect(await read(image)).toMatchObject({
      microphone: true,
      suggestions: false
    })
  })

  it('cannot tell from an icon between active and dimmed', async () => {
    await expect(read(samsungImage({ microphone: 58 }))).rejects.toThrow(
      /its microphone has 0\.50 of the contrast/
    )
  })

  it('cannot tell from a picture with nothing in it', async () => {
    const image = samsungImage()
    image.data.fill(228)
    await expect(read(image)).rejects.toThrow(
      'the picture shows nothing where its Recents button should be'
    )
  })

  it('cannot tell from tools that the picture does not show', async () => {
    const image = samsungImage()
    // The rows of the toolbar:
    image.data.fill(228, 1332 * 1080 * 4, 1428 * 1080 * 4)
    await expect(read(image)).rejects.toThrow(
      'the picture shows nothing where its settings tool should be'
    )
  })

  it.each([
    [720, 2340],
    [2340, 1080],
    [1080, 1560]
  ])('cannot tell from a picture of another size: %s×%s', async (w, h) => {
    const image = {
      width: w,
      height: h,
      data: Buffer.alloc(w * h * 4, 228)
    }
    await expect(read(image)).rejects.toThrow(
      `the picture is ${w}×${h}, and the hierarchy has the keyboard end at 1080, 2340`
    )
  })

  it.each([
    ['microphone', 'remote_view', /button navigation/],
    ['Recents button', 'recent_apps', /button navigation/],
    ['emoji tool', 'bee_item_icon', /toolbar must be on.* in English/],
    ['emoji tool', 'bee_item_layout', /toolbar must be on.* in English/],
    ['settings tool', 'Settings', /toolbar must be on.* in English/]
  ])('names its %s when %s is missing', async (what, missing, needs) => {
    const nodes = samsungNodes().filter(
      ({ id, text }) => id?.endsWith(missing) !== true && text !== missing
    )
    const seen = read(samsungImage(), nodes)
    await expect(seen).rejects.toThrow(`its ${what} is not on screen`)
    await expect(seen).rejects.toThrow(needs)
  })

  it('takes no icon from outside the keyboard', async () => {
    const nodes = samsungNodes().map(node =>
      node.id?.endsWith('remote_view') === true && node.bounds != null
        ? { ...node, bounds: { ...node.bounds, y: 100 } }
        : node
    )
    await expect(read(samsungImage(), nodes)).rejects.toThrow(
      'its microphone is not on screen'
    )
  })
})

describe('readKeyboard on anything else', () => {
  const area = gboardNodes(true)[0]
  const read = async (nodes: HierarchyNode[]): Promise<KeyboardReading> =>
    await readKeyboard({ nodes, picture: noPicture })

  it('never takes an unseen keyboard for one that offers nothing', async () => {
    const unseen = read(gboardNodes(false).slice(1))
    await expect(unseen).rejects.toThrow(HarnessError)
    await expect(unseen).rejects.toThrow(/its window is not in the hierarchy/)
  })

  it('names a keyboard it does not know', async () => {
    const nodes = [
      area,
      { id: 'org.example.keys:id/board', bounds: area.bounds },
      { id: 'app.other:id/behind', bounds: { ...area.bounds!, y: 0 } }
    ]
    await expect(read(nodes)).rejects.toThrow(
      /what org\.example\.keys offers: .* has no entry/
    )
    await expect(read([area])).rejects.toThrow(
      /a keyboard that names no package/
    )
  })
})

describe('iconContrast', () => {
  it('stays inside the picture, and is nothing outside it', () => {
    const image = samsungImage()
    expect(
      iconContrast(image, { x: -9, y: 2196, width: 127, height: 900 })
    ).toBeGreaterThan(50)
    expect(iconContrast(image, { x: 2000, y: 0, width: 9, height: 9 })).toBe(0)
  })
})
