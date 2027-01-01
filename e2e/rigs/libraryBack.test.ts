import { describe, expect, it } from '@jest/globals'

import { contextOf } from '../test/fakeContext'
import { makeFakeDevice } from '../test/fakeDevice'
import { backInLogin } from './libraryBack'

describe('backInLogin', () => {
  const TITLE = { x: 16, y: 120, width: 300, height: 30 }

  it('taps the button by its id when the phone lists it', async () => {
    const device = makeFakeDevice({
      screen: ['^Set PIN$'],
      elements: [{ id: 'headerLeftButton' }]
    })
    await backInLogin(contextOf(device), 'Set PIN', 'phone')
    expect(device.steps()).toContain('tapOn headerLeftButton')
  })

  it("else taps one row above the title, at the title's left edge", async () => {
    const device = makeFakeDevice({
      screen: ['^Set PIN$'],
      elements: [{ text: 'Set PIN', bounds: TITLE }]
    })
    await backInLogin(contextOf(device), 'Set PIN', 'phone')
    expect(device.steps()).toContain('tapOn 31, 105')
  })

  it('on a scene with no title, mirrors the place of Help', async () => {
    const help = { x: 330, y: 60, width: 44, height: 20 }
    const device = makeFakeDevice({
      bounds: { x: 0, y: 0, width: 390, height: 844 },
      screen: ['^Help$'],
      elements: [{ text: 'Help', bounds: help }]
    })
    await backInLogin(contextOf(device), undefined, 'phone')
    expect(device.steps()).toContain('tapOn 26, 70')
  })

  it('guesses no place on a screen whose size is unknown', async () => {
    const device = makeFakeDevice({
      screen: ['^Help$'],
      elements: [
        { text: 'Help', bounds: { x: 330, y: 60, width: 44, height: 20 } }
      ]
    })
    await expect(
      backInLogin(contextOf(device), undefined, 'phone')
    ).rejects.toThrow('no bounds')
  })

  it('tells a title that left from one without bounds', async () => {
    const device = makeFakeDevice({ screen: ['^Set PIN$'] })
    device.hierarchy = async () => ({ children: [] })
    await expect(
      backInLogin(contextOf(device), 'Set PIN', 'phone')
    ).rejects.toThrow('The hierarchy has no "Set PIN"')
  })

  it('guesses no place for a title without bounds', async () => {
    const device = makeFakeDevice({
      screen: ['^Set PIN$'],
      elements: [{ text: 'Set PIN' }]
    })
    await expect(
      backInLogin(contextOf(device), 'Set PIN', 'phone')
    ).rejects.toThrow('no bounds')
  })
})
