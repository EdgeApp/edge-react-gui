import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { fireEvent, render } from '@testing-library/react-native'
import * as React from 'react'
import { Keyboard } from 'react-native'

import { StorageShareSelectModal } from '../../components/modals/StorageShareSelectModal'
import type { TextInputModal } from '../../components/modals/TextInputModal'
import { WalletShareConfirmModal } from '../../components/modals/WalletShareConfirmModal'
import { WalletShareReceivedModal } from '../../components/modals/WalletShareReceivedModal'
import { Airship } from '../../components/services/AirshipInstance'
import { lstrings } from '../../locales/strings'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { passTime } from '../../util/fake/fakeFades'
import { measureCreated } from '../../util/fake/fakeMeasure'
import { FakeProviders } from '../../util/fake/FakeProviders'
import type { StorageWallet } from '../../util/storageWallets'

type Rendered = ReturnType<typeof render>
type NameProps = React.ComponentProps<typeof TextInputModal>

const VAULT = 'secrets-vault'
const makeVault = (
  name: string,
  extra: Partial<StorageWallet> = {}
): StorageWallet => ({
  key: `id-${name}`,
  name,
  walletType: VAULT,
  created: new Date(2026, 4, 9, 12),
  isNew: false,
  ...extra
})

const getText = (rendered: Rendered): string => {
  const out: string[] = []
  const visit = (node: ReturnType<Rendered['toJSON']> | string): void => {
    if (typeof node === 'string') out.push(node)
    else if (Array.isArray(node)) node.forEach(visit)
    else node?.children?.forEach(visit)
  }
  visit(rendered.toJSON())
  return out.join('')
}

describe('StorageShareSelectModal', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  const renderSelect = (
    wallets: StorageWallet[],
    { counterpartyName = 'Ada', walletType = VAULT } = {}
  ): { rendered: Rendered; resolve: jest.Mock } => {
    const resolve = jest.fn()
    const rendered = render(
      <FakeProviders>
        <StorageShareSelectModal
          bridge={{ ...fakeAirshipBridge, resolve }}
          walletType={walletType}
          wallets={wallets}
          counterpartyName={counterpartyName}
        />
      </FakeProviders>
    )
    return { rendered, resolve }
  }

  /** Answers the name sheet the way a user would. */
  const answerName = (
    answer: (props: NameProps) => Promise<string | undefined>
  ): jest.SpiedFunction<typeof Airship.show> =>
    jest.spyOn(Airship, 'show').mockImplementation(async renderModal => {
      const sheet = renderModal(fakeAirshipBridge)
      if (!React.isValidElement<NameProps>(sheet)) {
        throw new Error('Expected the name sheet')
      }
      return await answer(sheet.props)
    })

  const tapCreate = async (
    rendered: Rendered,
    title = 'Create a new secrets vault'
  ): Promise<void> => {
    fireEvent.press(rendered.getByText(title))
    await passTime(40)
  }
  const tapRow = async (rendered: Rendered, name: string): Promise<void> => {
    fireEvent.press(rendered.getByTestId(`storageShareSelectRow_${name}`))
    await passTime(40)
  }
  const tapNext = async (rendered: Rendered): Promise<void> => {
    fireEvent.press(rendered.getByText(lstrings.string_next_capitalized))
    await passTime(40)
  }

  it('offers only to create one when there are none', async () => {
    const { rendered, resolve } = renderSelect([])
    expect(getText(rendered)).toContain('Share secrets vaults with Ada')
    expect(rendered.queryByText('Create a new secrets vault')).not.toBeNull()
    await tapNext(rendered)
    expect(resolve).not.toHaveBeenCalled()
    fireEvent.press(rendered.getByTestId('modal-close-button'))
    expect(resolve.mock.calls).toEqual([[undefined]])
    rendered.unmount()
  })

  it('answers with the chosen wallets in list order', async () => {
    const vaults = ['One', 'Two', 'Three'].map(name => makeVault(name))
    const { rendered, resolve } = renderSelect(vaults)
    // None is chosen at first:
    await tapNext(rendered)
    expect(resolve).not.toHaveBeenCalled()

    for (const name of ['Three', 'Two', 'One', 'Two']) {
      await tapRow(rendered, name)
    }
    await tapNext(rendered)
    expect(resolve.mock.calls).toEqual([[[vaults[0], vaults[2]]]])
    rendered.unmount()
  })

  it('shows the date, and the type of a wallet with no name', () => {
    const { rendered } = renderSelect([
      makeVault('One'),
      makeVault('', { created: undefined })
    ])
    expect(getText(rendered)).toMatch(/One.*2026/)
    expect(rendered.queryByText('Secrets vault')).not.toBeNull()
    expect(rendered.queryByText(lstrings.storage_share_new)).toBeNull()
    rendered.unmount()
  })

  it('adds a new wallet, chosen, once the keyboard is gone', async () => {
    const one = makeVault('One')
    const { rendered, resolve } = renderSelect([one])
    const dismiss = jest.spyOn(Keyboard, 'dismiss')
    const show = answerName(async props => {
      expect(props.initialValue).toBe('Secrets vault')
      expect(props.submitLabel).toBe(lstrings.storage_share_create_button)
      return ' Work '
    })
    await tapCreate(rendered)
    measureCreated(rendered)
    expect(show).toHaveBeenCalledTimes(1)
    expect(dismiss).toHaveBeenCalled()
    expect(rendered.queryByText('Work')).not.toBeNull()
    expect(rendered.queryByText(lstrings.storage_share_new)).not.toBeNull()
    expect(rendered.queryByText(lstrings.storage_share_new_date)).not.toBeNull()
    expect(resolve).not.toHaveBeenCalled()

    const work = {
      key: 'new:Work',
      name: 'Work',
      walletType: VAULT,
      isNew: true
    }
    await tapNext(rendered)
    expect(resolve).toHaveBeenLastCalledWith([work])
    await tapRow(rendered, 'One')
    await tapNext(rendered)
    expect(resolve).toHaveBeenLastCalledWith([one, work])
    rendered.unmount()
  })

  it('opens no name sheet once it has answered', async () => {
    const show = answerName(async () => 'Late')
    for (const close of [
      async (rendered: Rendered) => {
        await tapNext(rendered)
      },
      // The sheet treats a logout as a cancel:
      async (rendered: Rendered) => {
        fireEvent.press(rendered.getByTestId('modal-close-button'))
      }
    ]) {
      const { rendered, resolve } = renderSelect([makeVault('Home')])
      await tapRow(rendered, 'Home')
      await close(rendered)
      // The row is still there while the sheet slides away:
      await tapCreate(rendered)
      expect(resolve).toHaveBeenCalledTimes(1)
      rendered.unmount()
    }
    expect(show).not.toHaveBeenCalled()
  })

  it('adds nothing when the user names nothing', async () => {
    const { rendered } = renderSelect([makeVault('One')])
    answerName(async () => undefined)
    await tapCreate(rendered)
    expect(rendered.queryByText(lstrings.storage_share_new)).toBeNull()
    rendered.unmount()
  })

  it('refuses an empty or used name, and suggests a free one', async () => {
    const { rendered } = renderSelect([
      makeVault('Secrets vault'),
      makeVault('Secrets vault 2')
    ])
    const names = ['Work', 'Home']
    const suggested: string[] = []
    answerName(async props => {
      suggested.push(props.initialValue ?? '')
      expect(await props.onSubmit?.('  ')).toBe(
        lstrings.storage_share_name_empty
      )
      expect(await props.onSubmit?.(' Secrets vault 2 ')).toBe(
        lstrings.storage_share_name_used
      )
      // The one added before counts as well:
      expect(await props.onSubmit?.('Work')).toBe(
        suggested.length === 1 ? true : lstrings.storage_share_name_used
      )
      return names.shift()
    })
    await tapCreate(rendered)
    measureCreated(rendered)
    await tapCreate(rendered)
    measureCreated(rendered)
    expect(suggested).toEqual(['Secrets vault 3', 'Secrets vault 3'])
    expect(rendered.getAllByText(lstrings.storage_share_new)).toHaveLength(2)
    rendered.unmount()
  })

  it('shows a type it does not know in quotes', () => {
    const { rendered } = renderSelect([], {
      counterpartyName: '',
      walletType: 'my-notes'
    })
    expect(rendered.queryByText('Share "my-notes"')).not.toBeNull()
    expect(rendered.queryByText('Create a new "my-notes"')).not.toBeNull()
    rendered.unmount()
  })
})

describe('Storage wallets in the last sheets', () => {
  const entries = [
    { storageWallet: makeVault('Work') },
    { storageWallet: makeVault('Notes', { walletType: 'my-notes' }) }
  ]

  it('warns that the other device gets everything', () => {
    for (const [counterpartyName, who] of [
      ['Ada', 'Ada'],
      ['', 'The other device']
    ]) {
      const rendered = render(
        <FakeProviders>
          <WalletShareConfirmModal
            bridge={fakeAirshipBridge}
            entries={entries}
            counterpartyName={counterpartyName}
            onConfirm={async () => {}}
          />
        </FakeProviders>
      )
      const text = getText(rendered)
      expect(text).toContain(lstrings.wallet_share_confirm_warning_title)
      expect(text).toContain(
        `${who} will be able to read and change everything in these.`
      )
      expect(text).toContain('WorkSecrets vaultFull access')
      expect(text).toContain('Notes"my-notes"Full access')
      rendered.unmount()
    }
  })

  it('says what was shared', () => {
    const rendered = render(
      <FakeProviders>
        <WalletShareReceivedModal
          bridge={fakeAirshipBridge}
          variant="shared"
          entries={entries}
          counterpartyName="Ada"
        />
      </FakeProviders>
    )
    expect(getText(rendered)).toContain('WorkSecrets vaultFull access')
    rendered.unmount()
  })
})
