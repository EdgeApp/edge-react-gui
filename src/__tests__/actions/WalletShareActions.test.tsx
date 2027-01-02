import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import { makeMemoryDisklet } from 'disklet'
import { type EdgeWalletInfoFull, WalletShareError } from 'edge-core-js'
import type * as React from 'react'
import { AppState, Keyboard } from 'react-native'
import * as RNPermissions from 'react-native-permissions'

import {
  resetLocalAccountSettingsCache,
  writeNickname
} from '../../actions/LocalSettingsActions'
import {
  acceptOfferedWallets,
  receiveSharedWallets,
  shareWalletsToLobby,
  startWalletShare
} from '../../actions/WalletShareActions'
import type { WalletShareConfirmModal } from '../../components/modals/WalletShareConfirmModal'
import * as AirshipInstance from '../../components/services/AirshipInstance'
import * as PermissionsManager from '../../components/services/PermissionsManager'
import { lstrings } from '../../locales/strings'
import type { WalletShareRequestLink } from '../../types/DeepLinkTypes'
import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'
import type { StorageWallet } from '../../util/storageWallets'
import { translateError } from '../../util/translateError'

const { Airship } = AirshipInstance

/** The modals a share can open, by component name. */
type Answers = Record<string, unknown[]>
type ConfirmProps = React.ComponentProps<typeof WalletShareConfirmModal>

const LOBBY = '1234567890a'
const walletA: any = { id: 'wallet-a', canSign: true }
const walletB: any = { id: 'wallet-b', canSign: false }
const plainLink: WalletShareRequestLink = {
  type: 'walletShareRequest',
  lobbyId: LOBBY,
  hasDetails: false
}
const entries = [
  { wallet: walletA, mode: 'spend' },
  { wallet: walletB, mode: 'viewOnly' }
]
/** The same entries, as core takes them. */
const specs = [
  { walletId: 'wallet-a', mode: 'spend' },
  { walletId: 'wallet-b', mode: 'viewOnly' }
]

describe('wallet share actions', () => {
  let answers: Answers
  let opened: Array<{ name: string; props: any }>
  let shownErrors: unknown[]
  /** What each spinner said while the network was busy. */
  let spinners: string[]
  let account: any
  let pendings: any[]
  /** What redux holds, which a logout empties before core hears of it. */
  let currentAccount: any

  const openedNames = (): string[] => opened.map(({ name }) => name)
  const dispatch: any = (action: any) =>
    action(dispatch, () => ({ core: { account: currentAccount } }))

  const makePending = (extra: object = {}): any => {
    const pending = {
      id: `lobby-${pendings.length}`,
      state: 'pending',
      sharedWallets: specs,
      counterpartyName: 'Alice',
      cancelRequest: jest.fn(async () => {}),
      ...extra
    }
    pendings.push(pending)
    return pending
  }

  beforeEach(async () => {
    resetLocalAccountSettingsCache()
    answers = {}
    opened = []
    shownErrors = []
    spinners = []
    pendings = []
    account = {
      localDisklet: makeMemoryDisklet(),
      allKeys: [
        { id: 'wallet-a', type: 'wallet:bitcoin' },
        { id: 'wallet-b', type: 'wallet:bitcoin' },
        { id: 'wallet-new', type: 'wallet:newcoin' }
      ],
      currencyConfig: { bitcoin: { currencyInfo: btcCurrencyInfo } },
      approveWalletShare: jest.fn(async () => {}),
      requestWalletShare: jest.fn(async () => makePending()),
      acceptWalletShare: jest.fn(async () => makePending()),
      waitForCurrencyWallet: async (walletId: string) =>
        walletId === walletA.id ? walletA : walletB
    }
    currentAccount = account
    await writeNickname(account, 'Bob')

    // The scanner waits for the app to be in front:
    Object.assign(AppState, { currentState: 'active' })
    jest.spyOn(Airship, 'show').mockImplementation(async (render: any) => {
      let resolve: (value: unknown) => void = () => {}
      const result = new Promise(_resolve => {
        resolve = _resolve
      })
      const { props, type } = render({ resolve })
      const { name } = type
      opened.push({ name, props })
      if (answers[name] == null || answers[name].length === 0) {
        throw new Error(`Unexpected modal ${String(name)}`)
      }
      const answer = answers[name].shift()
      if (typeof answer === 'function') {
        await answer(props)
        return await result
      }
      return answer
    })
    jest
      .spyOn(AirshipInstance, 'showError')
      .mockImplementation((error: unknown) => {
        shownErrors.push(error)
      })
    jest
      .spyOn(AirshipInstance, 'showToastSpinner')
      .mockImplementation(async (message, promise) => {
        spinners.push(message)
        return await promise
      })
    jest
      .spyOn(PermissionsManager, 'checkAndRequestPermission')
      .mockReturnValue(async () => RNPermissions.RESULTS.GRANTED)
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  /** Slides the slider, then closes the modal if the share works. */
  const confirm = (resolveWith: unknown) => async (props: any) => {
    await props.onConfirm()
    props.bridge.resolve(resolveWith)
  }

  it('scans a request and shares the chosen wallets', async () => {
    answers = {
      WalletShareChooserModal: ['share'],
      ScanScamWarningModal: [true],
      ScanModal: [`https://deep.edge.app/request-wallets/${LOBBY}?name=Alice`],
      WalletShareSelectModal: [[walletA, walletB]],
      WalletShareModeModal: [entries],
      WalletShareConfirmModal: [confirm(true)],
      WalletShareReceivedModal: [undefined]
    }
    await startWalletShare(account, dispatch)

    expect(openedNames()).toEqual([
      'WalletShareChooserModal',
      'ScanScamWarningModal',
      'ScanModal',
      'WalletShareSelectModal',
      'WalletShareModeModal',
      'WalletShareConfirmModal',
      'WalletShareReceivedModal'
    ])
    expect(account.approveWalletShare.mock.calls).toEqual([
      [LOBBY, specs, { displayName: 'Bob', counterpartyName: 'Alice' }]
    ])
    const [confirmed, shared] = opened.slice(-2)
    expect(confirmed.props.entries).toEqual(entries)
    expect(shared.props.variant).toBe('shared')
    expect(shared.props.entries).toEqual(entries)
    expect(shownErrors).toEqual([])
  })

  it('lets go of a text field before the next step opens', async () => {
    jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => {
      opened.push({ name: 'released', props: {} })
    })
    answers = {
      WalletShareChooserModal: ['share'],
      ScanScamWarningModal: [true],
      ScanModal: [`https://deep.edge.app/request-wallets/${LOBBY}?name=Alice`],
      WalletShareSelectModal: [[walletA]],
      WalletShareModeModal: [undefined]
    }
    await startWalletShare(account, dispatch)
    expect(openedNames()).toEqual([
      'WalletShareChooserModal',
      'ScanScamWarningModal',
      'ScanModal',
      'released',
      'WalletShareSelectModal',
      'released',
      'WalletShareModeModal'
    ])
  })

  it('sends nothing when the user stops at any step', async () => {
    const steps: Answers[] = [
      { WalletShareSelectModal: [undefined] },
      { WalletShareSelectModal: [[]] },
      {
        WalletShareSelectModal: [[walletA]],
        WalletShareModeModal: [undefined]
      },
      {
        WalletShareSelectModal: [[walletA]],
        WalletShareModeModal: [entries],
        WalletShareConfirmModal: [undefined]
      }
    ]
    for (const step of steps) {
      answers = step
      opened = []
      await shareWalletsToLobby(account, dispatch, plainLink)
      expect(openedNames()).toEqual(Object.keys(step))
    }

    const early: Answers[] = [
      { WalletShareChooserModal: [undefined] },
      {
        WalletShareChooserModal: ['share'],
        ScanScamWarningModal: [true],
        ScanModal: [undefined]
      }
    ]
    for (const step of early) {
      answers = step
      opened = []
      await startWalletShare(account, dispatch)
      expect(openedNames()).toEqual(Object.keys(step))
    }
    expect(account.approveWalletShare).not.toHaveBeenCalled()
    expect(account.requestWalletShare).not.toHaveBeenCalled()
  })

  it('asks for a nickname first, and stops without one', async () => {
    resetLocalAccountSettingsCache()
    account.localDisklet = makeMemoryDisklet()
    const flows = [
      async () => {
        await startWalletShare(account, dispatch)
      },
      async () => {
        await shareWalletsToLobby(account, dispatch, plainLink)
      },
      async () => {
        await receiveSharedWallets(account, dispatch)
      },
      async () => {
        await acceptOfferedWallets(account, dispatch, LOBBY)
      }
    ]
    for (const flow of flows) {
      answers = { TextInputModal: [undefined] }
      opened = []
      await flow()
      expect(openedNames()).toEqual(['TextInputModal'])
    }
  })

  it('refuses links of another kind', async () => {
    for (const text of ['bitcoin:1BoatSLRHtKNngkdXEeobR76b53LETtpyT', '%%%']) {
      answers = {
        WalletShareChooserModal: ['share'],
        ScanScamWarningModal: [true],
        ScanModal: [text]
      }
      shownErrors = []
      await startWalletShare(account, dispatch)
      expect(shownErrors).toEqual([lstrings.wallet_share_invalid_link])
    }
  })

  it('explains a missing camera permission, and ends', async () => {
    jest
      .spyOn(PermissionsManager, 'checkAndRequestPermission')
      .mockReturnValue(async () => RNPermissions.RESULTS.BLOCKED)
    answers = {
      WalletShareChooserModal: ['share'],
      CameraPermissionDeniedModal: [undefined]
    }
    await startWalletShare(account, dispatch)
    expect(openedNames()).toEqual([
      'WalletShareChooserModal',
      'CameraPermissionDeniedModal'
    ])
  })

  it('can change the nickname in the chooser', async () => {
    answers = {
      WalletShareChooserModal: [
        (props: any) => {
          props.onEditNickname()
        },
        undefined
      ],
      TextInputModal: ['Robert']
    }
    await startWalletShare(account, dispatch)
    expect(opened.map(({ props }) => props.nickname)).toEqual([
      'Bob',
      undefined,
      'Robert'
    ])
  })

  it('receives wallets, and shows what arrived', async () => {
    answers = {
      WalletShareChooserModal: ['receive'],
      WalletShareReceiveModal: [['wallet-a', 'wallet-b']],
      WalletShareReceivedModal: [undefined]
    }
    await startWalletShare(account, dispatch)
    expect(account.requestWalletShare.mock.calls).toEqual([
      [{ displayName: 'Bob' }]
    ])
    const { props } = opened[opened.length - 1]
    expect(props.counterpartyName).toBe('Alice')
    expect(props.entries).toEqual([
      { wallet: walletA, mode: 'spend' },
      { wallet: walletB, mode: 'viewOnly' }
    ])
  })

  it('shows the wallets that open when one does not', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    const receive = async (): Promise<any> => {
      answers = {
        WalletShareReceiveModal: [['wallet-a', 'wallet-b', 'wallet-new']],
        WalletShareReceivedModal: [undefined]
      }
      const done = receiveSharedWallets(account, dispatch)
      await jest.advanceTimersByTimeAsync(30000)
      await done
      return opened[opened.length - 1].props
    }
    const waitedFor: string[] = []
    const answerB: Array<() => Promise<unknown>> = [
      // It fails:
      async () => {
        throw new Error('No engine')
      },
      // It never answers:
      async () => await new Promise(() => {})
    ]
    for (const answer of answerB) {
      account.waitForCurrencyWallet = async (walletId: string) => {
        waitedFor.push(walletId)
        return walletId === walletA.id ? walletA : await answer()
      }
      const props = await receive()
      expect(props.entries).toEqual([{ wallet: walletA, mode: 'spend' }])
      expect(props.unopenedNames).toEqual([
        btcCurrencyInfo.displayName,
        'newcoin'
      ])
    }
    // Nothing here can open the last one, so there is no wait for it:
    expect(waitedFor).not.toContain('wallet-new')
    expect(shownErrors).toEqual([])
  })

  it('reads the mode off the wallet when the share does not say', async () => {
    account.requestWalletShare = async () =>
      makePending({ counterpartyName: undefined, sharedWallets: undefined })
    answers = {
      WalletShareReceiveModal: [['wallet-a', 'wallet-b']],
      WalletShareReceivedModal: [undefined]
    }
    await receiveSharedWallets(account, dispatch)
    const { props } = opened[opened.length - 1]
    expect(props.counterpartyName).toBe('')
    expect(props.entries.map((entry: any) => entry.mode)).toEqual([
      'spend',
      'viewOnly'
    ])
  })

  it('opens a fresh request after renaming, without waiting', async () => {
    // The server never answers the cancel:
    account.requestWalletShare = jest.fn(async () =>
      makePending({
        cancelRequest: jest.fn(async () => {
          await new Promise(() => {})
        })
      })
    )
    answers = {
      WalletShareReceiveModal: [
        (props: any) => {
          props.onEditNickname()
        },
        undefined
      ],
      TextInputModal: ['Robert']
    }
    await receiveSharedWallets(account, dispatch)
    expect(openedNames()).toEqual([
      'WalletShareReceiveModal',
      'TextInputModal',
      'WalletShareReceiveModal'
    ])
    expect(account.requestWalletShare.mock.calls).toEqual([
      [{ displayName: 'Bob' }],
      [{ displayName: 'Robert' }]
    ])
    expect(pendings[0].cancelRequest).toHaveBeenCalledTimes(1)
    expect(opened[2].props.pending).toBe(pendings[1])
  })

  it('ignores a failed cancel when renaming', async () => {
    account.requestWalletShare = async () =>
      makePending({
        cancelRequest: async () => {
          throw new Error('No network')
        }
      })
    answers = {
      WalletShareReceiveModal: [
        (props: any) => {
          props.onEditNickname()
        },
        undefined
      ],
      TextInputModal: [undefined]
    }
    await receiveSharedWallets(account, dispatch)
    expect(shownErrors).toEqual([])
    expect(opened[2].props.nickname).toBe('Bob')
  })

  it('shows an error when a request cannot start', async () => {
    const error = new Error('No network')
    account.requestWalletShare = async () => {
      throw error
    }
    await receiveSharedWallets(account, dispatch)
    expect(shownErrors).toEqual([error])
    expect(opened).toEqual([])
    expect(spinners).toEqual([lstrings.loading])
  })

  it('accepts or declines a scanned offer', async () => {
    const offer: Answers = {
      WalletShareChooserModal: ['share'],
      ScanScamWarningModal: [true],
      ScanModal: [`https://deep.edge.app/share-wallets/${LOBBY}?name=Alice`]
    }
    answers = { ...offer, ButtonsModal: [undefined] }
    await startWalletShare(account, dispatch)
    expect(account.acceptWalletShare).not.toHaveBeenCalled()

    answers = {
      WalletShareChooserModal: ['share'],
      ScanModal: [`https://deep.edge.app/share-wallets/${LOBBY}?name=Alice`],
      ButtonsModal: ['accept'],
      WalletShareReceiveModal: [['wallet-a']],
      WalletShareReceivedModal: [undefined]
    }
    await startWalletShare(account, dispatch)
    expect(account.acceptWalletShare.mock.calls).toEqual([
      [LOBBY, { displayName: 'Bob', counterpartyName: 'Alice' }]
    ])
    const receive = opened.find(
      ({ name }) => name === 'WalletShareReceiveModal'
    )
    expect(receive?.props.showQr).toBe(false)
  })

  it('shows an error when an offer is gone', async () => {
    // Core refuses an offer that somebody else has taken:
    account.acceptWalletShare = async () => {
      throw new WalletShareError('closed')
    }
    answers = { ButtonsModal: ['accept'] }
    await acceptOfferedWallets(account, dispatch, LOBBY)
    expect(shownErrors.map(translateError)).toEqual([
      lstrings.wallet_share_error_closed
    ])
    expect(spinners).toEqual([lstrings.loading])
    expect(openedNames()).toEqual(['ButtonsModal'])
  })

  it('shows what arrived when a rename comes too late', async () => {
    account.requestWalletShare = jest.fn(async () =>
      makePending({
        cancelRequest: async () => {
          throw new WalletShareError('closed')
        }
      })
    )
    answers = {
      WalletShareReceiveModal: [
        (props: any) => {
          props.onEditNickname()
        },
        ['wallet-a']
      ],
      TextInputModal: ['Robert'],
      WalletShareReceivedModal: [undefined]
    }
    await receiveSharedWallets(account, dispatch)
    expect(openedNames()).toEqual([
      'WalletShareReceiveModal',
      'TextInputModal',
      'WalletShareReceiveModal',
      'WalletShareReceivedModal'
    ])
    // The same share, and no second one:
    expect(opened[2].props.pending).toBe(pendings[0])
    expect(opened[2].props.showQr).toBe(false)
    expect(account.requestWalletShare).toHaveBeenCalledTimes(1)
    expect(shownErrors).toEqual([])
  })

  it('shows nothing after a logout, whatever it interrupts', async () => {
    const logout = (): void => {
      currentAccount = {}
    }
    const fail = async (): Promise<never> => {
      logout()
      throw new Error('The account was logged out')
    }
    const open = async (): Promise<any> => {
      logout()
      return makePending()
    }
    const run = async (
      start: () => Promise<void>,
      expected: string[]
    ): Promise<void> => {
      currentAccount = account
      opened = []
      await start()
      expect(openedNames()).toEqual(expected)
      expect(shownErrors).toEqual([])
    }
    const receive = async (): Promise<void> => {
      await receiveSharedWallets(account, dispatch)
    }
    const accept = async (): Promise<void> => {
      answers = { ButtonsModal: ['accept'] }
      await acceptOfferedWallets(account, dispatch, LOBBY)
    }

    // The request or the offer is on its way:
    for (const answer of [fail, open]) {
      account.requestWalletShare = answer
      account.acceptWalletShare = answer
      await run(receive, [])
      await run(accept, ['ButtonsModal'])
    }

    // The received wallets are opening:
    account.requestWalletShare = jest.fn(async () => makePending())
    account.waitForCurrencyWallet = async () => {
      logout()
      return walletA
    }
    answers = { WalletShareReceiveModal: [['wallet-a']] }
    await run(receive, ['WalletShareReceiveModal'])

    // The user is changing the name, in either place:
    const rename = (props: any): void => {
      props.onEditNickname()
    }
    const clearEditor = (props: any): void => {
      logout()
      props.bridge.resolve(undefined)
    }
    answers = {
      WalletShareReceiveModal: [rename],
      TextInputModal: [clearEditor]
    }
    await run(receive, ['WalletShareReceiveModal', 'TextInputModal'])
    answers = {
      WalletShareChooserModal: [rename],
      TextInputModal: [clearEditor]
    }
    await run(async () => {
      await startWalletShare(account, dispatch)
    }, ['WalletShareChooserModal', 'TextInputModal'])
    expect(account.requestWalletShare).toHaveBeenCalledTimes(2)
  })

  describe('storage wallets', () => {
    const detailsLink = { ...plainLink, displayName: 'Ada', hasDetails: true }
    const target = {
      kind: 'storage',
      lobbyId: 'second-lobby',
      walletType: 'secrets-vault'
    }
    const created = new Date('2026-05-04T12:00:00.000Z')
    const makeInfo = (
      id: string,
      extra: Partial<EdgeWalletInfoFull> = {}
    ): EdgeWalletInfoFull => ({
      id,
      type: 'secrets-vault',
      name: `Vault ${id}`,
      created,
      appIds: [],
      archived: false,
      deleted: false,
      hidden: false,
      keys: {},
      sortIndex: 0,
      ...extra
    })
    const makeVault = (key: string, isNew = false): StorageWallet => ({
      key,
      name: `Vault ${key}`,
      walletType: 'secrets-vault',
      isNew
    })
    const shareNames = { displayName: 'Bob', counterpartyName: 'Ada' }

    beforeEach(() => {
      account.allKeys = [
        makeInfo('one'),
        makeInfo('two', { name: undefined }),
        makeInfo('archived', { archived: true }),
        makeInfo('deleted', { deleted: true }),
        makeInfo('other', { type: 'other-type' }),
        makeInfo('coin', { type: 'wallet:bitcoin' })
      ]
      account.createWallets = jest.fn(async (wallets: unknown[]) =>
        wallets.map((_, i) => `created-${i}`)
      )
    })

    it('offers the wallets of the type, and shares whole ones', async () => {
      const chosen = [makeVault('one'), makeVault('two')]
      answers = {
        WalletShareConnectModal: [target],
        StorageShareSelectModal: [chosen],
        WalletShareConfirmModal: [confirm(true)],
        WalletShareReceivedModal: [undefined]
      }
      await shareWalletsToLobby(account, dispatch, detailsLink)

      const [connect, select, confirmation, result] = opened
      expect(connect.props.lobbyId).toBe(LOBBY)
      expect(connect.props.counterpartyName).toBe('Ada')
      expect(select.props.walletType).toBe('secrets-vault')
      expect(select.props.wallets).toEqual([
        {
          key: 'one',
          name: 'Vault one',
          walletType: 'secrets-vault',
          created,
          isNew: false
        },
        {
          key: 'two',
          name: '',
          walletType: 'secrets-vault',
          created,
          isNew: false
        }
      ])
      const entries = chosen.map(storageWallet => ({ storageWallet }))
      expect(confirmation.props.entries).toEqual(entries)
      expect(result.props.entries).toEqual(entries)
      expect(result.props.variant).toBe('shared')
      expect(account.createWallets).not.toHaveBeenCalled()
      expect(account.approveWalletShare.mock.calls).toEqual([
        [
          'second-lobby',
          [
            { walletId: 'one', mode: 'spend' },
            { walletId: 'two', mode: 'spend' }
          ],
          shareNames
        ]
      ])
    })

    it('creates and sends nothing when the user stops at any step', async () => {
      const steps: Answers[] = [
        { WalletShareConnectModal: [undefined] },
        {
          WalletShareConnectModal: [target],
          StorageShareSelectModal: [undefined]
        },
        { WalletShareConnectModal: [target], StorageShareSelectModal: [[]] },
        {
          WalletShareConnectModal: [target],
          StorageShareSelectModal: [[makeVault('new', true)]],
          WalletShareConfirmModal: [undefined]
        }
      ]
      for (const step of steps) {
        answers = step
        opened = []
        await shareWalletsToLobby(account, dispatch, detailsLink)
        // No other sheet opens, so nothing asks for a password:
        expect(openedNames()).toEqual(Object.keys(step))
      }
      expect(account.createWallets).not.toHaveBeenCalled()
      expect(account.approveWalletShare).not.toHaveBeenCalled()
    })

    it('creates new wallets at once, and only once', async () => {
      const error = new Error('Offline')
      account.approveWalletShare.mockRejectedValueOnce(error)
      answers = {
        WalletShareConnectModal: [target],
        StorageShareSelectModal: [
          [
            makeVault('one'),
            makeVault('a', true),
            makeVault('b', true),
            makeVault('c', true)
          ]
        ],
        WalletShareConfirmModal: [
          async (props: ConfirmProps) => {
            await expect(props.onConfirm()).rejects.toBe(error)
            await confirm(true)(props)
          }
        ],
        WalletShareReceivedModal: [undefined]
      }
      await shareWalletsToLobby(account, dispatch, detailsLink)

      expect(account.createWallets.mock.calls).toEqual([
        [
          ['a', 'b', 'c'].map(key => ({
            walletType: 'secrets-vault',
            keys: { name: `Vault ${key}` }
          }))
        ]
      ])
      const specs = ['one', 'created-0', 'created-1', 'created-2'].map(
        walletId => ({ walletId, mode: 'spend' })
      )
      expect(account.approveWalletShare.mock.calls).toEqual([
        ['second-lobby', specs, shareNames],
        ['second-lobby', specs, shareNames]
      ])
    })

    it('tries to create again if that is what failed', async () => {
      account.createWallets.mockRejectedValueOnce(new Error('Offline'))
      answers = {
        WalletShareConnectModal: [target],
        StorageShareSelectModal: [[makeVault('a', true)]],
        WalletShareConfirmModal: [
          async (props: ConfirmProps) => {
            await expect(props.onConfirm()).rejects.toThrow('Offline')
            expect(account.approveWalletShare).not.toHaveBeenCalled()
            await confirm(true)(props)
          }
        ],
        WalletShareReceivedModal: [undefined]
      }
      await shareWalletsToLobby(account, dispatch, detailsLink)
      expect(account.createWallets).toHaveBeenCalledTimes(2)
      expect(account.approveWalletShare).toHaveBeenCalledTimes(1)
    })

    it('sends currency wallets to the lobby the details name', async () => {
      answers = {
        WalletShareConnectModal: [
          { kind: 'currency', lobbyId: 'second-lobby', walletType: 'wallet:x' }
        ],
        WalletShareSelectModal: [[walletA]],
        WalletShareModeModal: [[entries[0]]],
        WalletShareConfirmModal: [confirm(true)],
        WalletShareReceivedModal: [undefined]
      }
      await shareWalletsToLobby(account, dispatch, detailsLink)
      expect(account.approveWalletShare.mock.calls).toEqual([
        ['second-lobby', [specs[0]], shareNames]
      ])
      const { props } = opened[1]
      expect(props.account).toBe(account)
      expect(props.walletType).toBe('wallet:x')
    })

    it('opens and creates nothing after a logout', async () => {
      const logout = (): void => {
        currentAccount = {}
      }
      /** Answers, as the user does just before a logout. */
      const answerLast =
        (answer: unknown) =>
        (props: { bridge: { resolve: (value: unknown) => void } }): void => {
          logout()
          props.bridge.resolve(answer)
        }
      const currencyTarget = { ...target, kind: 'currency' }
      const newVault = makeVault('a', true)
      const steps: Answers[] = [
        { WalletShareConnectModal: [answerLast(target)] },
        { WalletShareConnectModal: [answerLast(currencyTarget)] },
        {
          WalletShareConnectModal: [target],
          StorageShareSelectModal: [answerLast([newVault])]
        },
        {
          WalletShareConnectModal: [currencyTarget],
          WalletShareSelectModal: [answerLast([walletA])]
        },
        {
          WalletShareConnectModal: [currencyTarget],
          WalletShareSelectModal: [[walletA]],
          WalletShareModeModal: [answerLast([entries[0]])]
        }
      ]
      for (const step of steps) {
        currentAccount = account
        answers = step
        opened = []
        await shareWalletsToLobby(account, dispatch, detailsLink)
        expect(openedNames()).toEqual(Object.keys(step))
      }
      expect(account.createWallets).not.toHaveBeenCalled()

      // While the wallets are created, so they are not sent, and then while
      // they are on their way, so there is no result to show:
      for (const method of ['createWallets', 'approveWalletShare']) {
        currentAccount = account
        account[method].mockImplementationOnce(async () => {
          logout()
          return ['created']
        })
        answers = {
          WalletShareConnectModal: [target],
          StorageShareSelectModal: [[newVault]],
          WalletShareConfirmModal: [confirm(true)]
        }
        opened = []
        await shareWalletsToLobby(account, dispatch, detailsLink)
        expect(openedNames()).toEqual(Object.keys(answers))
        expect(account.approveWalletShare).toHaveBeenCalledTimes(
          method === 'createWallets' ? 0 : 1
        )
      }

      // Before the first sheet:
      logout()
      opened = []
      await shareWalletsToLobby(account, dispatch, detailsLink)
      expect(opened).toEqual([])
      expect(shownErrors).toEqual([])
    })

    it('lists the ones that arrive when a rename comes too late', async () => {
      account.requestWalletShare = async () =>
        makePending({
          cancelRequest: async () => {
            throw new WalletShareError('closed')
          }
        })
      answers = {
        WalletShareReceiveModal: [
          (props: { onEditNickname: () => void }) => {
            props.onEditNickname()
          },
          ['one']
        ],
        TextInputModal: ['Robert'],
        WalletShareReceivedModal: [undefined]
      }
      await receiveSharedWallets(account, dispatch)
      expect(openedNames()).toEqual([
        'WalletShareReceiveModal',
        'TextInputModal',
        'WalletShareReceiveModal',
        'WalletShareReceivedModal'
      ])
      expect(opened[3].props.entries).toEqual([
        {
          storageWallet: {
            key: 'one',
            name: 'Vault one',
            walletType: 'secrets-vault',
            created,
            isNew: false
          }
        }
      ])
    })

    it('lists received ones without waiting', async () => {
      account.waitForCurrencyWallet = jest.fn(async () => walletA)
      const vaultEntry = {
        storageWallet: {
          key: 'one',
          name: 'Vault one',
          walletType: 'secrets-vault',
          created,
          isNew: false
        }
      }
      answers = {
        WalletShareReceiveModal: [['one']],
        WalletShareReceivedModal: [undefined]
      }
      await receiveSharedWallets(account, dispatch)
      expect(opened[1].props.entries).toEqual([vaultEntry])
      expect(account.waitForCurrencyWallet).not.toHaveBeenCalled()
      expect(spinners).toEqual([lstrings.loading])

      // Together with a currency wallet, which does load, and one that cannot:
      account.allKeys.push(makeInfo('newer', { type: 'wallet:newcoin' }))
      opened = []
      answers = {
        WalletShareReceiveModal: [['newer', 'one', 'wallet-a']],
        WalletShareReceivedModal: [undefined]
      }
      await receiveSharedWallets(account, dispatch)
      expect(opened[1].props.entries).toEqual([
        vaultEntry,
        { wallet: walletA, mode: 'spend' }
      ])
      expect(opened[1].props.unopenedNames).toEqual(['newcoin'])
      expect(account.waitForCurrencyWallet.mock.calls).toEqual([['wallet-a']])
    })
  })
})
