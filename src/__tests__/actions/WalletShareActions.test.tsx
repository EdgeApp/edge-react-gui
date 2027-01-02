import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import { makeMemoryDisklet } from 'disklet'
import { WalletShareError } from 'edge-core-js'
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
import { getWalletShareNickname } from '../../actions/WalletShareNickname'
import * as AirshipInstance from '../../components/services/AirshipInstance'
import * as PermissionsManager from '../../components/services/PermissionsManager'
import { lstrings } from '../../locales/strings'
import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'
import { translateError } from '../../util/translateError'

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
      await shareWalletsToLobby(account, dispatch, LOBBY)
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
        await shareWalletsToLobby(account, dispatch, LOBBY)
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

  describe('after a logout during a wait', () => {
    const REQUEST = `https://deep.edge.app/request-wallets/${LOBBY}?name=Alice`
    const OFFER = `https://deep.edge.app/share-wallets/${LOBBY}?name=Alice`

    const logout = (): void => {
      currentAccount = {}
    }
    /** Logs out while the keyboard closes for the nth time. */
    const logoutOnRelease = (n: number): void => {
      let releases = 0
      jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => {
        if (++releases === n) logout()
      })
    }
    /** Logs out while the device's settings load. */
    const logoutOnRead = (): void => {
      resetLocalAccountSettingsCache()
      const { localDisklet } = account
      account.localDisklet = {
        ...localDisklet,
        getText: async (path: string) => {
          logout()
          return await localDisklet.getText(path)
        }
      }
    }
    const forgetNickname = (): void => {
      resetLocalAccountSettingsCache()
      account.localDisklet = makeMemoryDisklet()
    }
    const start = async (): Promise<void> => {
      await startWalletShare(account, dispatch)
    }
    const receive = async (): Promise<void> => {
      await receiveSharedWallets(account, dispatch)
    }
    const accept = async (): Promise<void> => {
      await acceptOfferedWallets(account, dispatch, LOBBY)
    }
    const share = async (): Promise<void> => {
      await shareWalletsToLobby(account, dispatch, LOBBY)
    }
    const flows = { start, share, receive, accept }

    /** Every sheet that opens has an answer here, so any other one throws. */
    const expectOnly = async (
      flow: () => Promise<void>,
      steps: Answers
    ): Promise<void> => {
      answers = steps
      const names = Object.keys(steps)
      await flow()
      expect(openedNames()).toEqual(names)
      expect(shownErrors).toEqual([])
      expect(spinners).toEqual([])
      expect(account.approveWalletShare).not.toHaveBeenCalled()
    }

    for (const [name, flow] of Object.entries(flows)) {
      it(`${name} opens nothing if the name was loading`, async () => {
        logoutOnRead()
        await expectOnly(flow, {})
      })

      it(`${name} opens no name prompt if the settings were loading`, async () => {
        forgetNickname()
        logoutOnRead()
        await expectOnly(flow, {})
      })

      it(`${name} opens nothing, and saves nothing, after the name prompt`, async () => {
        forgetNickname()
        logoutOnRelease(1)
        await expectOnly(flow, { TextInputModal: ['Carol'] })
        resetLocalAccountSettingsCache()
        expect(await getWalletShareNickname(account)).toBe('')
      })
    }

    it('opens nothing while the name is being saved', async () => {
      forgetNickname()
      const { localDisklet } = account
      account.localDisklet = {
        ...localDisklet,
        setText: async () => {
          logout()
          throw new Error('The account was logged out')
        }
      }
      await expectOnly(start, { TextInputModal: ['Carol'] })
    })

    it('opens no scanner once the camera is allowed or refused', async () => {
      for (const status of [
        RNPermissions.RESULTS.GRANTED,
        RNPermissions.RESULTS.BLOCKED
      ]) {
        currentAccount = account
        opened = []
        jest
          .spyOn(PermissionsManager, 'checkAndRequestPermission')
          .mockReturnValue(async () => {
            logout()
            return status
          })
        await expectOnly(start, { WalletShareChooserModal: ['share'] })
      }
    })

    it('opens no scanner while the settings load', async () => {
      jest
        .spyOn(PermissionsManager, 'checkAndRequestPermission')
        .mockReturnValue(async () => {
          logoutOnRead()
          return RNPermissions.RESULTS.GRANTED
        })
      await expectOnly(start, { WalletShareChooserModal: ['share'] })
    })

    it('opens no scanner after the scam warning', async () => {
      const { localDisklet } = account
      account.localDisklet = {
        ...localDisklet,
        setText: async () => {
          logout()
          throw new Error('The account was logged out')
        }
      }
      await expectOnly(start, {
        WalletShareChooserModal: ['share'],
        ScanScamWarningModal: [true]
      })
    })

    it('opens nothing, and shows no error, after the scanner', async () => {
      for (const text of [REQUEST, OFFER, 'bitcoin:1Boat']) {
        currentAccount = account
        opened = []
        resetLocalAccountSettingsCache()
        account.localDisklet = makeMemoryDisklet()
        await writeNickname(account, 'Bob')
        logoutOnRelease(1)
        await expectOnly(start, {
          WalletShareChooserModal: ['share'],
          ScanScamWarningModal: [true],
          ScanModal: [text]
        })
      }
    })

    it('opens nothing after the wallet picker', async () => {
      logoutOnRelease(1)
      await expectOnly(share, { WalletShareSelectModal: [[walletA]] })
    })

    it('sends nothing, and opens nothing, as the last sheets change', async () => {
      const thenLogout =
        (answer: unknown) =>
        (props: any): void => {
          props.bridge.resolve(answer)
          logout()
        }
      await expectOnly(share, {
        WalletShareSelectModal: [[walletA]],
        WalletShareModeModal: [thenLogout(entries)]
      })
      currentAccount = account
      opened = []
      await expectOnly(share, {
        WalletShareSelectModal: [[walletA]],
        WalletShareModeModal: [entries],
        WalletShareConfirmModal: [thenLogout(true)]
      })
      currentAccount = account
      opened = []
      await expectOnly(accept, { ButtonsModal: [thenLogout('accept')] })
      expect(account.acceptWalletShare).not.toHaveBeenCalled()
    })
  })
})
