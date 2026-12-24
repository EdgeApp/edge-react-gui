import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import Clipboard from '@react-native-clipboard/clipboard'
import {
  act,
  fireEvent,
  render,
  type RenderAPI
} from '@testing-library/react-native'
import type { EdgeDisplayKeyPart } from 'edge-core-js'
import * as React from 'react'
import { Linking } from 'react-native'

import { ModalButtons } from '../../components/buttons/ModalButtons'
import { KeyPartsModal } from '../../components/modals/KeyPartsModal'
import { showError, showToast } from '../../components/services/AirshipInstance'
import { lstrings } from '../../locales/strings'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { FakeProviders } from '../../util/fake/FakeProviders'
import { copySensitiveText } from '../../util/sensitiveClipboard'

jest.mock('../../components/services/AirshipInstance', () => ({
  Airship: { show: jest.fn() },
  showError: jest.fn(),
  showToast: jest.fn()
}))
jest.mock('../../util/sensitiveClipboard', () => ({
  copySensitiveText: jest.fn()
}))

const mockClipboard = jest.mocked(Clipboard)
const mockCopySensitiveText = jest.mocked(copySensitiveText)

// The value is several lines long, as the core's fallback part can be:
const SEED: EdgeDisplayKeyPart = {
  name: 'mnemonic',
  value: 'abandon ability able\nabout above absent',
  secret: true
}
const FORMAT: EdgeDisplayKeyPart = {
  name: 'format',
  value: 'bip49',
  secret: false
}

const resolve = jest.fn()
const handleCopyPart = jest.fn<(part: EdgeDisplayKeyPart) => void>()

function renderModal(
  parts: EdgeDisplayKeyPart[],
  opts: Partial<React.ComponentProps<typeof KeyPartsModal>> = {}
): RenderAPI {
  return render(
    <FakeProviders>
      <KeyPartsModal
        bridge={{ ...fakeAirshipBridge, resolve }}
        title="Get Seed"
        parts={parts}
        {...opts}
      />
    </FakeProviders>
  )
}

async function pressText(rendered: RenderAPI, text: string): Promise<void> {
  await act(async () => {
    fireEvent.press(rendered.getByText(text))
  })
}

async function press(rendered: RenderAPI, testID: string): Promise<void> {
  await act(async () => {
    fireEvent.press(rendered.getByTestId(testID))
  })
}

describe('KeyPartsModal', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockCopySensitiveText.mockResolvedValue(undefined)
  })

  it('shows the label and the full value of each part', () => {
    const rendered = renderModal([SEED, FORMAT])

    expect(rendered.getByText('Seed Phrase')).toBeTruthy()
    expect(rendered.getByText(SEED.value).props.numberOfLines).toBe(0)
    expect(rendered.getByText('Key Format')).toBeTruthy()
    expect(rendered.getByText(FORMAT.value).props.numberOfLines).toBe(0)
    rendered.unmount()
  })

  it('copies only the value of a secret part, with an expiry', async () => {
    const rendered = renderModal([SEED, FORMAT], { onCopyPart: handleCopyPart })
    await press(rendered, 'keyPart.mnemonic')

    expect(mockCopySensitiveText.mock.calls).toEqual([[SEED.value]])
    expect(mockClipboard.setString.mock.calls).toEqual([])
    expect(jest.mocked(showToast).mock.calls).toEqual([
      [lstrings.fragment_copied_clears]
    ])
    expect(handleCopyPart.mock.calls).toEqual([[SEED]])
    expect(resolve).not.toHaveBeenCalled()
    rendered.unmount()
  })

  it('copies only the value of a public part, with no expiry', async () => {
    const rendered = renderModal([SEED, FORMAT])
    await press(rendered, 'keyPart.format')

    expect(mockClipboard.setString.mock.calls).toEqual([[FORMAT.value]])
    expect(mockCopySensitiveText).not.toHaveBeenCalled()
    expect(jest.mocked(showToast).mock.calls).toEqual([
      [lstrings.fragment_copied]
    ])
    expect(resolve).not.toHaveBeenCalled()
    rendered.unmount()
  })

  it('reports a failed copy instead of claiming it worked', async () => {
    const error = new Error('No clipboard')
    mockCopySensitiveText.mockRejectedValue(error)
    const rendered = renderModal([SEED], { onCopyPart: handleCopyPart })
    await press(rendered, 'keyPart.mnemonic')

    expect(jest.mocked(showError).mock.calls).toEqual([[error]])
    expect(showToast).not.toHaveBeenCalled()
    expect(handleCopyPart).not.toHaveBeenCalled()
    rendered.unmount()
  })

  it('closes from OK', async () => {
    const rendered = renderModal([SEED], { showOk: true })
    await pressText(rendered, lstrings.string_ok_cap)

    expect(resolve).toHaveBeenCalledTimes(1)
    rendered.unmount()
  })

  it('has no buttons unless asked, and closes from the close button', async () => {
    const rendered = renderModal([SEED])
    expect(rendered.UNSAFE_queryByType(ModalButtons)).toBeNull()
    await press(rendered, 'modal-close-button')

    expect(resolve).toHaveBeenCalledTimes(1)
    rendered.unmount()
  })

  it('copies all the keys with an expiry, and stays open', async () => {
    const rendered = renderModal([SEED, FORMAT], { copyAllText: 'zpub\nypub' })
    await pressText(rendered, lstrings.key_parts_copy_all)

    expect(mockCopySensitiveText.mock.calls).toEqual([['zpub\nypub']])
    expect(mockClipboard.setString.mock.calls).toEqual([])
    expect(jest.mocked(showToast).mock.calls).toEqual([
      [lstrings.fragment_copied_clears]
    ])
    expect(resolve).not.toHaveBeenCalled()
    rendered.unmount()
  })

  it('closes, then opens the block explorer', async () => {
    const openUrlSpy = jest.spyOn(Linking, 'openURL').mockResolvedValue(true)
    const rendered = renderModal([SEED], {
      explorerUrl: 'https://explorer.example/xpub/zpub'
    })
    await pressText(
      rendered,
      lstrings.transaction_details_show_advanced_block_explorer
    )

    expect(resolve).toHaveBeenCalledTimes(1)
    expect(openUrlSpy.mock.calls).toEqual([
      ['https://explorer.example/xpub/zpub']
    ])
    expect(resolve.mock.invocationCallOrder[0]).toBeLessThan(
      openUrlSpy.mock.invocationCallOrder[0]
    )
    rendered.unmount()
  })

  it('makes the explorer primary alone and secondary under Copy All', () => {
    const explorerUrl = 'https://explorer.example/xpub/zpub'
    const explorer = {
      label: lstrings.transaction_details_show_advanced_block_explorer
    }

    const alone = renderModal([SEED], { explorerUrl })
    const aloneProps = alone.UNSAFE_getByType(ModalButtons).props
    expect(aloneProps.primary).toMatchObject(explorer)
    expect(aloneProps.secondary).toBeUndefined()
    alone.unmount()

    const both = renderModal([SEED], { copyAllText: 'zpub\nypub', explorerUrl })
    expect(both.UNSAFE_getByType(ModalButtons).props).toMatchObject({
      primary: { label: lstrings.key_parts_copy_all },
      secondary: explorer
    })
    both.unmount()
  })

  it('shows the whole warning', () => {
    const rendered = renderModal([SEED], { warning: 'Do not share this key' })

    expect(rendered.getByText(lstrings.string_warning)).toBeTruthy()
    expect(
      rendered.getByText('Do not share this key').props.numberOfLines
    ).toBe(0)
    rendered.unmount()
  })

  it('says so when there is nothing to show', () => {
    const rendered = renderModal([])

    expect(rendered.getByText(lstrings.key_parts_empty)).toBeTruthy()
    rendered.unmount()
  })
})
