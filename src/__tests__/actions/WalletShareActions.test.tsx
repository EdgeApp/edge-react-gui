import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import { makeMemoryDisklet } from 'disklet'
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
import * as AirshipInstance from '../../components/services/AirshipInstance'
import * as PermissionsManager from '../../components/services/PermissionsManager'
import { lstrings } from '../../locales/strings'
import type { WalletShareRequestLink } from '../../types/DeepLinkTypes'

const { Airship } = AirshipInstance

/** The modals a share can open, by component name. */
type Answers = Record<string, unknown[]>

const LOBBY = '1234567890a'
const walletA: any = { id: 'wallet-a', canSign: true }
const walletB: any = { id: 'wallet-b', canSign: false }
const plainLink: WalletShareRequestLink = {
  type: 'walletShareRequest',
  lobbyId: LOBBY,
  hasDetails: false
}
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

  const openedNames = (): string[] => opened.map(({ name }) => name)
  const dispatch: any = async (action: any) =>
    await action(dispatch, () => ({ core: { account } }))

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
      allKeys: [],
      localDisklet: makeMemoryDisklet(),
      approveWalletShare: jest.fn(async () => {}),
      requestWalletShare: jest.fn(async () => makePending()),
      acceptWalletShare: jest.fn(async () => makePending()),
      waitForCurrencyWallet: async (walletId: string) =>
        walletId === walletA.id ? walletA : walletB
    }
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
      WalletShareModeModal: [specs],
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
    const { props } = opened[opened.length - 1]
    expect(props.variant).toBe('shared')
    expect(props.entries).toEqual([
      { wallet: walletA, mode: 'spend' },
      { wallet: walletB, mode: 'viewOnly' }
    ])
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
        WalletShareModeModal: [specs],
        WalletShareConfirmModal: [undefined]
      }
    ]
    for (const step of steps) {
      answers = step
      opened = []
      await shareWalletsToLobby(account, plainLink)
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
        await shareWalletsToLobby(account, plainLink)
      },
      async () => {
        await receiveSharedWallets(account)
      },
      async () => {
        await acceptOfferedWallets(account, LOBBY)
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

  it('reads the mode off the wallet when the share does not say', async () => {
    account.requestWalletShare = async () =>
      makePending({ counterpartyName: undefined, sharedWallets: undefined })
    answers = {
      WalletShareReceiveModal: [['wallet-a', 'wallet-b']],
      WalletShareReceivedModal: [undefined]
    }
    await receiveSharedWallets(account)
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
    await receiveSharedWallets(account)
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
    await receiveSharedWallets(account)
    expect(shownErrors).toEqual([])
    expect(opened[2].props.nickname).toBe('Bob')
  })

  it('shows an error when a request cannot start', async () => {
    const error = new Error('No network')
    account.requestWalletShare = async () => {
      throw error
    }
    await receiveSharedWallets(account)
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
    const error = new Error('Gone')
    account.acceptWalletShare = async () => {
      throw error
    }
    answers = { ButtonsModal: ['accept'] }
    await acceptOfferedWallets(account, LOBBY)
    expect(shownErrors).toEqual([error])
    expect(spinners).toEqual([lstrings.loading])
  })

  describe('storage wallets', () => {
    const detailsLink = { ...plainLink, displayName: 'Ada', hasDetails: true }
    const target = {
      kind: 'storage',
      lobbyId: 'second-lobby',
      walletType: 'secrets-vault'
    }
    const created = new Date('2026-05-04T12:00:00.000Z')
    const makeInfo = (id: string, extra: object = {}): any => ({
      id,
      type: 'secrets-vault',
      name: `Vault ${id}`,
      created,
      archived: false,
      deleted: false,
      keys: {},
      ...extra
    })
    const makeVault = (key: string, isNew = false): any => ({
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
      await shareWalletsToLobby(account, detailsLink)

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
        await shareWalletsToLobby(account, detailsLink)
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
          async (props: any) => {
            await expect(props.onConfirm()).rejects.toBe(error)
            await confirm(true)(props)
          }
        ],
        WalletShareReceivedModal: [undefined]
      }
      await shareWalletsToLobby(account, detailsLink)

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
          async (props: any) => {
            await expect(props.onConfirm()).rejects.toThrow('Offline')
            expect(account.approveWalletShare).not.toHaveBeenCalled()
            await confirm(true)(props)
          }
        ],
        WalletShareReceivedModal: [undefined]
      }
      await shareWalletsToLobby(account, detailsLink)
      expect(account.createWallets).toHaveBeenCalledTimes(2)
      expect(account.approveWalletShare).toHaveBeenCalledTimes(1)
    })

    it('sends currency wallets to the lobby the details name', async () => {
      answers = {
        WalletShareConnectModal: [
          { kind: 'currency', lobbyId: 'second-lobby', walletType: 'wallet:x' }
        ],
        WalletShareSelectModal: [[walletA]],
        WalletShareModeModal: [[specs[0]]],
        WalletShareConfirmModal: [confirm(true)],
        WalletShareReceivedModal: [undefined]
      }
      await shareWalletsToLobby(account, detailsLink)
      expect(account.approveWalletShare.mock.calls).toEqual([
        ['second-lobby', [specs[0]], shareNames]
      ])
      const { props } = opened[1]
      expect(props.account).toBe(account)
      expect(props.walletType).toBe('wallet:x')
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
      await receiveSharedWallets(account)
      expect(opened[1].props.entries).toEqual([vaultEntry])
      expect(account.waitForCurrencyWallet).not.toHaveBeenCalled()
      expect(spinners).toEqual([lstrings.loading])

      // Together with a currency wallet, which does load:
      opened = []
      answers = {
        WalletShareReceiveModal: [['one', 'wallet-a']],
        WalletShareReceivedModal: [undefined]
      }
      await receiveSharedWallets(account)
      expect(opened[1].props.entries).toEqual([
        vaultEntry,
        { wallet: walletA, mode: 'spend' }
      ])
      expect(account.waitForCurrencyWallet.mock.calls).toEqual([['wallet-a']])
    })
  })
})
