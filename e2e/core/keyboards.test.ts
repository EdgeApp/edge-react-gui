import { describe, expect, it } from '@jest/globals'

import {
  blankImage,
  gboardNodes,
  gboardScreen,
  SAMSUNG_DIMMED,
  samsungImage,
  samsungNodes
} from '../test/keyboardScreens'
import { iconContrast, KEYBOARDS, readKeyboard } from './keyboards'
import { HarnessError } from './result'

const ALL = { microphone: true, suggestions: true }
const NONE = { microphone: false, suggestions: false }

describe('readKeyboard on Gboard', () => {
  it.each([
    [true, ALL],
    [false, NONE]
  ])('reads its strip, offering: %s', (offers, expected) => {
    expect(readKeyboard(gboardScreen(offers))).toEqual({
      keyboard: 'Gboard',
      ...expected
    })
  })

  it('has no suggestions until a text is typed', () => {
    const nodes = gboardNodes(true).filter(
      ({ id }) => id?.endsWith('fixed_candidates') !== true
    )
    expect(readKeyboard({ nodes, image: blankImage() })).toMatchObject({
      microphone: true,
      suggestions: false
    })
  })

  it('cannot tell while the strip is turned off', () => {
    const nodes = gboardNodes(true).filter(
      ({ type }) => type !== 'VoiceDictationButton'
    )
    expect(() => readKeyboard({ nodes, image: blankImage() })).toThrow(
      /Cannot tell what Gboard offers: it shows no voice typing button/
    )
  })
})

describe('readKeyboard on Samsung Keyboard', () => {
  it.each([
    ['light', false],
    ['dark', true]
  ])('tells active from dimmed icons on the %s theme', (_, dark) => {
    const nodes = samsungNodes()
    expect(readKeyboard({ nodes, image: samsungImage({ dark }) })).toEqual({
      keyboard: 'Samsung Keyboard',
      ...ALL
    })
    expect(
      readKeyboard({ nodes, image: samsungImage({ ...SAMSUNG_DIMMED, dark }) })
    ).toEqual({ keyboard: 'Samsung Keyboard', ...NONE })
  })

  it('reads the microphone apart from the tools', () => {
    const image = samsungImage({ tools: SAMSUNG_DIMMED.tools })
    expect(readKeyboard({ nodes: samsungNodes(), image })).toMatchObject({
      microphone: true,
      suggestions: false
    })
  })

  it('cannot tell from an icon between active and dimmed', () => {
    const image = samsungImage({ microphone: 58 })
    expect(() => readKeyboard({ nodes: samsungNodes(), image })).toThrow(
      /its microphone has 0\.50 of the contrast/
    )
  })

  it('cannot tell from a picture with nothing in it', () => {
    const image = samsungImage()
    image.data.fill(228)
    expect(() => readKeyboard({ nodes: samsungNodes(), image })).toThrow(
      /its microphone has NaN of the contrast/
    )
  })

  it.each([
    ['microphone', 'remote_view'],
    ['microphone', 'recent_apps'],
    ['emoji tool', 'bee_item_icon'],
    ['emoji tool', 'bee_item_layout']
  ])('cannot tell its %s without %s', (what, missing) => {
    const nodes = samsungNodes().filter(
      ({ id }) => id?.endsWith(missing) !== true
    )
    expect(() => readKeyboard({ nodes, image: samsungImage() })).toThrow(
      `its ${what} or the icon beside it is not on screen`
    )
  })
})

describe('readKeyboard on anything else', () => {
  const area = gboardNodes(true)[0]

  it('never takes an unseen keyboard for one that offers nothing', () => {
    const nodes = gboardNodes(false).slice(1)
    const read = (): unknown => readKeyboard({ nodes, image: blankImage() })
    expect(read).toThrow(HarnessError)
    expect(read).toThrow(/its window is not in the hierarchy/)
  })

  it('names a keyboard it does not know', () => {
    const nodes = [
      area,
      { id: 'org.example.keys:id/board', bounds: area.bounds },
      { id: 'app.other:id/behind', bounds: { ...area.bounds!, y: 0 } }
    ]
    expect(() => readKeyboard({ nodes, image: blankImage() })).toThrow(
      /what org\.example\.keys offers: .* has no entry/
    )
    expect(() => readKeyboard({ nodes: [area], image: blankImage() })).toThrow(
      /a keyboard that names no package/
    )
  })

  it('records the version each keyboard was measured with', () => {
    for (const { measured } of Object.values(KEYBOARDS)) {
      expect(measured).toMatch(/^\d+\.\d+/)
    }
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
