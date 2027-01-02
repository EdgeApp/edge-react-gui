import { describe, expect, it } from '@jest/globals'
import { sprintf } from 'sprintf-js'

import en from '../../src/locales/en_US'
import type { ReceivedWallet, WalletRequester } from '../core/context'
import { CheckpointFailure } from '../core/result'
import { makeDeviceContext } from '../test/deviceContext'
import { inTurn, makeFakeClock } from '../test/fakeClock'
import { hide, makeFakeDevice, show } from '../test/fakeDevice'
import { CLI_NAME, CONFIRM_SLIDE } from './walletShare'
import {
  addStorageWallet,
  confirmStorage,
  CONNECT_TITLE,
  CREATED_LATER,
  createStorageWallet,
  FULL_ACCESS,
  NEW_WALLET,
  NO_ANSWER,
  quotedTexts,
  requireNothingShared,
  STORAGE_WARNING,
  storageRow,
  TRY_AGAIN,
  VAULT_TEXTS,
  VAULT_TYPE,
  waitForNoAnswer,
  waitForPicker,
  waitForStorage
} from './walletShareTyped'

const NAME_FIELD = 'textInputModal.textInput'
const CLEAR = 'textInputModal.clearIcon'
const ROW = 'storageShareSelectRow_Work vault'

const wallet = (name: string, type = VAULT_TYPE): ReceivedWallet => ({
  name,
  type,
  writeFile: async () => {},
  readFile: async () => ''
})
const requesterOf = (
  received: WalletRequester['received']
): WalletRequester => ({
  uri: 'link',
  answer: () => {},
  received
})

describe('a request for one type of wallet', () => {
  it("has the texts of the app's sheets", () => {
    const { select, create } = VAULT_TEXTS
    expect(select).toBe(
      sprintf(
        en.storage_share_select_title_2s,
        CLI_NAME,
        en.storage_type_secrets_vault_many
      )
    )
    expect(create).toBe(
      sprintf(en.storage_share_create_1s, en.storage_type_secrets_vault_one)
    )
    expect(quotedTexts('notes').create).toBe(
      sprintf(en.storage_share_create_1s, '"notes"')
    )
    expect(CONNECT_TITLE).toBe(
      sprintf(en.wallet_share_connect_title_1s, CLI_NAME)
    )
    expect([NO_ANSWER, TRY_AGAIN, NEW_WALLET, CREATED_LATER]).toEqual([
      en.wallet_share_connect_no_answer,
      en.wallet_share_connect_retry,
      en.storage_share_new,
      en.storage_share_new_date
    ])
    expect(FULL_ACCESS).toBe(en.storage_share_full_access)
    expect(STORAGE_WARNING).toBe(sprintf(en.storage_share_warning_1s, CLI_NAME))
  })

  it('creates a wallet in the picker, and goes on to confirm', async () => {
    const device = makeFakeDevice({
      screen: [VAULT_TEXTS.select, VAULT_TEXTS.create],
      tapMoves: {
        [VAULT_TEXTS.create]: show(NAME_FIELD, CLEAR, '^Create$'),
        '^Create$': screen => {
          hide(NAME_FIELD, CLEAR, '^Create$')(screen)
          show(ROW, '^Next$')(screen)
        },
        '^Next$': show(CONFIRM_SLIDE)
      }
    })
    const ctx = makeDeviceContext(device, 'ios')
    await waitForPicker(ctx, VAULT_TEXTS.select)
    await createStorageWallet(ctx, VAULT_TEXTS, 'Work vault')
    expect(device.inputs.map(({ text }) => text)).toEqual(['Work vault'])
    expect(storageRow('Work vault')).toEqual({ id: ROW })
    await confirmStorage(ctx)
    expect(device.steps()).toEqual(
      expect.arrayContaining([
        `tapOn ${VAULT_TEXTS.create}`,
        `tapOn ${CLEAR}`,
        'tapOn ^Create$',
        'tapOn ^Next$'
      ])
    )
  })

  it('fails when the new wallet is not in the picker', async () => {
    const device = makeFakeDevice({
      screen: [NAME_FIELD, '^Create$'],
      tapMoves: { '^Create$': hide(NAME_FIELD, '^Create$') }
    })
    await expect(
      addStorageWallet(makeDeviceContext(device, 'ios'), 'Work vault')
    ).rejects.toThrow(ROW)
  })

  it('waits for the phone to say that nobody answers', async () => {
    const device = makeFakeDevice({ screen: [NO_ANSWER] })
    await waitForNoAnswer(makeDeviceContext(device, 'ios'))
    expect(device.steps()).toContain(`assertVisible ${NO_ANSWER}`)
  })

  it('waits for the wallets, in any order', async () => {
    const both = [wallet('Home'), wallet('Work')]
    const { clock, sleeps } = makeFakeClock()
    const requester = requesterOf(inTurn([undefined, undefined, both]))
    expect(
      await waitForStorage(requester, VAULT_TYPE, ['Work', 'Home'], clock)
    ).toBe(both)
    expect(sleeps).toHaveLength(2)
  })

  it('fails for other wallets, and for none', async () => {
    const { clock } = makeFakeClock()
    const wrong = requesterOf(() => [wallet('Work', 'notes')])
    await expect(
      waitForStorage(wrong, VAULT_TYPE, ['Work'], clock)
    ).rejects.toThrow('The phone shared notes "Work", not secrets-vault "Work"')
    await expect(
      waitForStorage(
        requesterOf(() => undefined),
        VAULT_TYPE,
        ['Work'],
        clock
      )
    ).rejects.toThrow('Nothing was shared in 60 s')
  })

  it('tells if the phone shared what nobody confirmed', () => {
    requireNothingShared(requesterOf(() => undefined))
    expect(() => {
      requireNothingShared(requesterOf(() => [wallet('Work')]))
    }).toThrow(CheckpointFailure)
  })
})
