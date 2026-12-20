import { describe, expect, it } from '@jest/globals'

import type { EdgeE2eContext } from '../core/context'
import { makeFakeDevice } from '../test/fakeDevice'
import { renameWallet } from './walletList'

const ROW = 'walletListRow.Old Name.BTC'
const MENU = `${ROW}.send.menu`
const NAME = 'walletSettingsNameInput'

describe('renameWallet', () => {
  const rename = { from: 'Old Name', to: 'New Name', currencyCode: 'BTC' }

  it("clears the old name and types the new one, from the row's menu", async () => {
    const device = makeFakeDevice({
      screen: ['Wallet Settings'],
      elements: [
        { id: ROW, bounds: { x: 0, y: 100, width: 400, height: 80 } },
        { id: MENU },
        { id: `${NAME}.clearIcon` },
        { id: `${NAME}.textInput` },
        { id: 'walletSettingsDoneButton' }
      ]
    })
    const ctx = { device: () => device } as unknown as EdgeE2eContext
    await renameWallet(ctx, rename, 'phone')
    expect(device.steps()).toEqual([
      `assertVisible ${ROW}`,
      'hierarchy',
      'swipe',
      `tapOn ${MENU}`,
      'tapOn Wallet Settings',
      `tapOn ${NAME}.clearIcon`,
      `tapOn ${NAME}.textInput`,
      'inputText New Name',
      'pressKey Enter',
      'tapOn walletSettingsDoneButton',
      'waitForAnimationToEnd'
    ])
    expect(device.inputs).toEqual([
      { field: `${NAME}.textInput`, text: 'New Name' }
    ])
  })

  it('types nothing when the menu does not open', async () => {
    const device = makeFakeDevice({
      elements: [{ id: ROW, bounds: { x: 0, y: 100, width: 400, height: 80 } }]
    })
    const ctx = { device: () => device } as unknown as EdgeE2eContext
    await expect(renameWallet(ctx, rename)).rejects.toMatchObject({
      code: 'COMMAND_FAILED'
    })
    expect(device.inputs).toEqual([])
  })
})
