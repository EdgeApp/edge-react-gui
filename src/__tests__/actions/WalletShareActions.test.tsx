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
import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'

const { Airship } = AirshipInstance

/** The modals a share can open, by component name. */
type Answers = Record<string, unknown[]>

const LOBBY = '1234567890a'
const walletA: any = { id: 'wallet-a', canSign: true }
const walletB: any = { id: 'wallet-b', canSign: false }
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
      await shareWalletsToLobby(account, LOBBY)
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
        await shareWalletsToLobby(account, LOBBY)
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

  it('shows the wallets that open when one does not', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    const receive = async (): Promise<any> => {
      answers = {
        WalletShareReceiveModal: [['wallet-a', 'wallet-b', 'wallet-new']],
        WalletShareReceivedModal: [undefined]
      }
      const done = receiveSharedWallets(account)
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
})
