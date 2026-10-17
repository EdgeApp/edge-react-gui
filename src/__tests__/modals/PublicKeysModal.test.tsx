import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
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

import {
  getPartLabel,
  PublicKeysModal
} from '../../components/modals/PublicKeysModal'
import { lstrings } from '../../locales/strings'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { FakeProviders } from '../../util/fake/FakeProviders'
import { copySensitiveText } from '../../util/sensitiveClipboard'

jest.mock('../../util/sensitiveClipboard', () => ({
  copySensitiveText: jest.fn(async () => {})
}))

const mockCopySensitive = jest.mocked(copySensitiveText)
const mockSetString = jest.spyOn(Clipboard, 'setString')
const openUrlSpy = jest.spyOn(Linking, 'openURL')
const mockResolve = jest.fn()

const zpub = { name: 'bip84Xpub', value: 'zpub6abc', secret: false }
const ypub = { name: 'bip49Xpub', value: 'ypub6def', secret: false }

describe('PublicKeysModal', () => {
  let rendered: RenderAPI

  beforeEach(() => {
    mockCopySensitive.mockClear()
    mockSetString.mockClear()
    mockResolve.mockClear()
    openUrlSpy.mockReset()
    openUrlSpy.mockResolvedValue(undefined)
  })

  afterEach(() => {
    rendered.unmount()
  })

  function renderModal(
    parts: EdgeDisplayKeyPart[],
    props: { warningMessage?: string; xpubExplorer?: string } = {}
  ): void {
    rendered = render(
      <FakeProviders>
        <PublicKeysModal
          {...props}
          bridge={{ ...fakeAirshipBridge, resolve: mockResolve }}
          parts={parts}
          title="Test Title"
        />
      </FakeProviders>
    )
  }

  async function press(testID: string): Promise<void> {
    await act(async () => {
      fireEvent.press(rendered.getByTestId(testID))
    })
  }

  it('labels each key and copies them all without labels', async () => {
    renderModal([zpub, ypub])
    const labels = rendered
      .getAllByText(/SegWit/)
      .map(node => node.props.children)
      .flat()
      .filter(child => typeof child === 'string')
    expect(labels).toEqual(['Native SegWit (zpub)', 'Wrapped SegWit (ypub)'])
    rendered.getByText('zpub6abc')
    rendered.getByText('ypub6def')
    rendered.getByText(lstrings.fragment_wallets_copy_all_xpubs)

    await press('publicKeysCopyButton')
    expect(mockSetString.mock.calls).toEqual([['zpub6abc\nypub6def']])
    expect(mockCopySensitive).not.toHaveBeenCalled()
    expect(mockResolve).toHaveBeenCalledTimes(1)
  })

  it('copies only the pressed row, and stays open', async () => {
    renderModal([zpub, ypub])
    await press('publicKeyRow.bip49Xpub')
    expect(mockSetString.mock.calls).toEqual([['ypub6def']])
    expect(mockCopySensitive).not.toHaveBeenCalled()
    expect(mockResolve).not.toHaveBeenCalled()
  })

  it('offers a plain copy button for one key', async () => {
    renderModal([zpub])
    rendered.getByText(lstrings.fragment_request_copy_title)
    expect(
      rendered.queryByText(lstrings.fragment_wallets_copy_all_xpubs)
    ).toBeNull()
    await press('publicKeysCopyButton')
    expect(mockSetString.mock.calls).toEqual([['zpub6abc']])
  })

  it('shows free-form text without a label', () => {
    renderModal([{ name: 'unstructured', value: 'owner key', secret: true }])
    rendered.getByText('owner key')
    expect(rendered.queryByText('unstructured')).toBeNull()
  })

  it('uses the plain clipboard when nothing is secret', async () => {
    renderModal([{ name: 'publicKey', value: '02ab', secret: false }])
    await press('publicKeyRow.publicKey')
    await press('publicKeysCopyButton')
    expect(mockSetString.mock.calls).toEqual([['02ab'], ['02ab']])
    expect(mockCopySensitive).not.toHaveBeenCalled()
  })

  it('protects the whole list if any key is secret', async () => {
    renderModal([
      { name: 'publicSpendKey', value: 'aa', secret: false },
      { name: 'privateViewKey', value: 'bb', secret: true }
    ])
    await press('publicKeyRow.privateViewKey')
    expect(mockCopySensitive.mock.calls).toEqual([['bb']])
    mockCopySensitive.mockClear()
    await press('publicKeysCopyButton')
    expect(mockCopySensitive.mock.calls).toEqual([['aa\nbb']])
    expect(mockSetString).not.toHaveBeenCalled()
  })

  it('shows a warning only if there is one', () => {
    renderModal([zpub])
    expect(rendered.queryByText(lstrings.string_warning)).toBeNull()
    rendered.unmount()

    renderModal([zpub], { warningMessage: 'Do not share' })
    rendered.getByText(lstrings.string_warning)
    rendered.getByText('Do not share')
  })

  it('opens the explorer with the first bare key', async () => {
    const label = lstrings.transaction_details_show_advanced_block_explorer
    renderModal([zpub])
    expect(rendered.queryByText(label)).toBeNull()
    rendered.unmount()

    renderModal([zpub, ypub], { xpubExplorer: 'https://example.com/%s' })
    await act(async () => {
      fireEvent.press(rendered.getByText(label))
    })
    expect(openUrlSpy.mock.calls).toEqual([['https://example.com/zpub6abc']])
    expect(mockResolve).toHaveBeenCalledTimes(1)
  })
})

describe('getPartLabel', () => {
  const cases: Array<[string, string, string | undefined]> = [
    // Bitcoin:
    ['bip84Xpub', 'zpub6abc', 'Native SegWit (zpub)'],
    ['bip49Xpub', 'ypub6abc', 'Wrapped SegWit (ypub)'],
    ['bip44Xpub', 'xpub6abc', 'Legacy (xpub)'],
    ['bip32Xpub', 'xpub6abc', 'Legacy (BIP32)'],
    // Vertcoin, Litecoin, and Dogecoin:
    ['bip84Xpub', 'xpub6abc', 'Native SegWit (xpub)'],
    ['bip49Xpub', 'Mtub2abc', 'Wrapped SegWit (Mtub)'],
    ['bip44Xpub', 'dgub8abc', 'Legacy (dgub)'],
    // Dash and Feathercoin have unreadable prefixes:
    ['bip44Xpub', 'drkpRabc', 'Legacy'],
    ['bip44Xpub', 'xq1vabcd', 'Legacy'],
    // Other chains:
    ['accountXpub', 'x', 'Account XPub'],
    ['activePublicKey', 'x', 'Active Public Key'],
    ['address', 'x', 'Address'],
    ['ownerPublicKey', 'x', 'Owner Public Key'],
    ['privateViewKey', 'x', 'Private View Key'],
    ['publicKey', 'x', 'Public Key'],
    ['publicSpendKey', 'x', 'Public Spend Key'],
    ['publicViewKey', 'x', 'Public View Key'],
    ['rootPublicKey', 'x', 'Root Public Key'],
    ['viewingKey', 'x', 'Viewing Key'],
    // The core's fallback, and a name this app does not know:
    ['unstructured', 'x', undefined],
    ['somethingNew', 'x', 'somethingNew']
  ]

  it.each(cases)('labels %s with %s', (name, value, expected) => {
    expect(getPartLabel({ name, value, secret: true })).toBe(expected)
  })
})
