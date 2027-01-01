import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import { act, fireEvent, render } from '@testing-library/react-native'
import {
  type EdgeAccount,
  type EdgeContext,
  type EdgeCurrencyEngine,
  type EdgeCurrencyPlugin,
  type EdgeCurrencyTools,
  type EdgeCurrencyWallet,
  type EdgeSwapRequest,
  InsufficientFundsError,
  SwapBelowLimitError
} from 'edge-core-js'
import * as React from 'react'
import { Text, TextInput } from 'react-native'
import { useDispatch } from 'react-redux'

import { asExchangeInfo } from '../../actions/ExchangeInfoActions'
import { ErrorCard } from '../../components/cards/ErrorCard'
import { FlipInputModal2 } from '../../components/modals/FlipInputModal2'
import type { RecipientAssetRow } from '../../components/modals/RecipientAssetListModal'
import { EdgeRow } from '../../components/rows/EdgeRow'
import { SendScene2 } from '../../components/scenes/SendScene2'
import * as AirshipInstance from '../../components/services/AirshipInstance'
import { AddressTile2 } from '../../components/tiles/AddressTile2'
import { EditableAmountTile } from '../../components/tiles/EditableAmountTile'
import { EN_US_LOCALE, setIntlLocale } from '../../locales/intl'
import { lstrings } from '../../locales/strings'
import type { Dispatch } from '../../types/reduxTypes'
import { fakeAirshipBridge } from '../../util/fake/fakeAirshipBridge'
import { avaxCurrencyInfo } from '../../util/fake/fakeAvaxInfo'
import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'
import { makeFakePlugin } from '../../util/fake/fakeCurrencyPlugin'
import { ethCurrencyInfo } from '../../util/fake/fakeEthInfo'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeRootState } from '../../util/fake/fakeRootState'
import { fakeEdgeAppSceneProps } from '../../util/fake/fakeSceneProps'
import {
  fakeHoudiniChains,
  makeFakeHoudiniPlugin,
  makeFakeSwapWorld
} from '../../util/fake/fakeSwapWorld'
import { asHoudiniChains } from '../../util/houdiniChains'

jest.useRealTimers()

// The renderer's scheduler keeps the timer functions it loads with, and the test
// setup has fake ones in place by then. With those, nothing renders outside act:
jest.mock('react-test-renderer', () => {
  jest.useRealTimers()
  return jest.requireActual('react-test-renderer')
})

const EVM_ADDRESS = '0xF0825Aec2c79189C6bB1FEe9293F9478103c9B9e'
const OTHER_EVM_ADDRESS = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045'
/** All the fake BTC wallet holds. Its engine leaves no room for a fee. */
const BTC_BALANCE = '130000000'
const BTC_ADDRESS = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq'
const OTHER_BTC_ADDRESS = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4'
/** About 18 USD at the test rate, under the private minimum of 25 USD. */
const SMALL_MAX = '100000'

const houdiniChains = asHoudiniChains({
  ...fakeHoudiniChains,
  avalanche: {
    memoNeeded: true,
    addressValidation: '^(0x)[0-9A-Za-z]{40}$',
    coin: { hasSelfPrivate: true },
    tokens: {}
  }
})

/** Every quote request the provider received: */
const requests: EdgeSwapRequest[] = []

/** What the provider asks for a max, or the error it gives: */
let maxAnswer: string | Error = '100000000'

/** The error the provider gives for an exact send amount: */
let fromError: Error | undefined

/** The provider answers each request once this settles: */
let quoteGate: Promise<void> = Promise.resolve()

/** Makes the provider hold its answers until the returned function runs. */
const holdQuotes = (): (() => void) => {
  let release = (): void => {}
  quoteGate = new Promise(resolve => {
    release = resolve
  })
  return () => {
    release()
  }
}

/** The Bitcoin wallet builds each transaction once this settles: */
let spendGate: Promise<void> = Promise.resolve()

/** The Bitcoin wallet fails each transaction with this: */
let spendError: Error | undefined

/** Each Bitcoin engine by wallet id, to give it its own max calculation: */
const btcEngines = new Map<string, EdgeCurrencyEngine>()

const setMaxSpendable = (
  wallet: EdgeCurrencyWallet | undefined,
  getMaxSpendable: EdgeCurrencyEngine['getMaxSpendable']
): void => {
  const engine = wallet == null ? undefined : btcEngines.get(wallet.id)
  if (engine == null) throw new Error('No Bitcoin engine')
  Object.assign(engine, { getMaxSpendable })
}

/** A max calculation that settles once a test gives it an amount or an error. */
const makeHeldMax = (): {
  calls: () => number
  answer: (nativeAmount: string) => void
  fail: (error: Error) => void
  getMaxSpendable: () => Promise<string>
} => {
  let calls = 0
  let answer = (nativeAmount: string): void => {}
  let fail = (reason: Error): void => {}
  const result = new Promise<string>((resolve, reject) => {
    answer = resolve
    fail = reject
  })
  return {
    calls: () => calls,
    answer: nativeAmount => {
      answer(nativeAmount)
    },
    fail: error => {
      fail(error)
    },
    getMaxSpendable: async () => {
      calls++
      return await result
    }
  }
}

const fakeBtcPlugin = makeFakePlugin(btcCurrencyInfo)
const slowBtcPlugin: EdgeCurrencyPlugin = {
  ...fakeBtcPlugin,
  async makeCurrencyEngine(walletInfo, opts) {
    const engine = await fakeBtcPlugin.makeCurrencyEngine(walletInfo, opts)
    const makeSpend = engine.makeSpend.bind(engine)
    const slowSpend: Pick<EdgeCurrencyEngine, 'makeSpend'> = {
      async makeSpend(spendInfo, opts) {
        await spendGate
        if (spendError != null) throw spendError
        return await makeSpend(spendInfo, opts)
      }
    }
    btcEngines.set(walletInfo.id, Object.assign(engine, slowSpend))
    return engine
  }
}

/** An Ethereum plugin that reads addresses and payment codes. */
const fakeEthPlugin = makeFakePlugin(ethCurrencyInfo)
const parsingEthPlugin: EdgeCurrencyPlugin = {
  ...fakeEthPlugin,
  async makeCurrencyTools() {
    const tools = await fakeEthPlugin.makeCurrencyTools()
    const parser: Pick<EdgeCurrencyTools, 'parseUri'> = {
      async parseUri(uri) {
        const match =
          /^(?:ethereum:)?(0x[0-9a-fA-F]{40})(?:\?value=(\d+))?$/.exec(uri)
        if (match == null) throw new Error('InvalidUriError')
        const [, publicAddress, nativeAmount] = match
        return { publicAddress, nativeAmount, tokenId: null }
      }
    }
    return Object.assign(tools, parser)
  }
}

const fakeHoudiniPlugin = makeFakeHoudiniPlugin(async request => {
  requests.push(request)
  await quoteGate
  if (request.quoteFor === 'max' && typeof maxAnswer !== 'string') {
    throw maxAnswer
  }
  if (request.quoteFor === 'from' && fromError != null) throw fromError
  return {
    swapInfo: fakeHoudiniPlugin.swapInfo,
    request,
    isEstimate: false,
    fromNativeAmount:
      request.quoteFor === 'from'
        ? request.nativeAmount
        : request.quoteFor === 'max'
        ? String(maxAnswer)
        : '100000000',
    toNativeAmount:
      request.quoteFor === 'to' ? request.nativeAmount : '20000000000000000000',
    networkFee: { currencyCode: 'BTC', nativeAmount: '1000', tokenId: null },
    pluginId: 'houdini',
    approve: async () => {
      throw new Error('Not approved in this test')
    },
    close: async () => {}
  }
})

let context: EdgeContext | undefined
let account: EdgeAccount | undefined
let btcWallet: EdgeCurrencyWallet | undefined
let otherBtcWallet: EdgeCurrencyWallet | undefined
let ethWallet: EdgeCurrencyWallet | undefined

beforeAll(async () => {
  const world = await makeFakeSwapWorld({
    // The test account holds no wallet of this type:
    avalanche: makeFakePlugin({
      ...avaxCurrencyInfo,
      walletType: 'wallet:avalanche-unused'
    }),
    bitcoin: slowBtcPlugin,
    ethereum: parsingEthPlugin,
    houdini: fakeHoudiniPlugin
  })
  context = world.context
  account = world.account
  btcWallet = world.btcWallet
  ethWallet = world.ethWallet
  otherBtcWallet = await account.createCurrencyWallet('wallet:bitcoin', {
    name: 'Other Bitcoin'
  })
})

afterAll(async () => {
  await context?.close()
})

/** Lets pending promises settle in act scopes for a fixed time. */
async function settle(ms: number = 100): Promise<void> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
    })
  }
}

/** Waits in act scopes, for up to four seconds, until `done` holds. */
async function settleUntil(done: () => boolean): Promise<void> {
  const deadline = Date.now() + 4000
  while (!done() && Date.now() < deadline) await settle(20)
}

/**
 * Runs a handler, and for a while what it starts, outside any act scope. Act
 * runs a render's passive effects right away. In the app they run in a later
 * task than the render, after promises that the render resolved.
 */
async function outsideAct(handler: () => void): Promise<void> {
  const environment: { IS_REACT_ACT_ENVIRONMENT?: boolean } = globalThis
  const wasActEnvironment = environment.IS_REACT_ACT_ENVIRONMENT
  environment.IS_REACT_ACT_ENVIRONMENT = false
  try {
    handler()
    await new Promise(resolve => setTimeout(resolve, 500))
  } finally {
    environment.IS_REACT_ACT_ENVIRONMENT = wasActEnvironment
  }
}

let sceneDispatch: Dispatch | undefined

/** Shares the scene's store with the test. */
const DispatchGrabber: React.FC = () => {
  sceneDispatch = useDispatch<Dispatch>()
  return null
}

/** Stores a newly parsed copy, as each info server refresh does. */
async function refreshExchangeInfo(raw: object): Promise<void> {
  const data = asExchangeInfo(raw)
  await act(async () => {
    sceneDispatch?.({ type: 'UPDATE_EXCHANGE_INFO', data })
  })
}

/** An amount modal the scene opened, rendered so a test can type into it. */
interface OpenAmountModal {
  type: (text: string) => Promise<void>
  close: () => Promise<void>
  /**
   * Closes the modal with the scene outside any act scope, so React runs the
   * scene's effects at the times it does in the app.
   */
  closeOutsideAct: () => Promise<void>
  pressMax: () => Promise<void>
}

/** What a test can do with, and read from, a rendered Swap & Send scene. */
interface SwapSend {
  pressRow: (title: string) => Promise<void>
  openAmount: (title: string) => Promise<OpenAmountModal>
  hasQuote: () => boolean
  recipient: () => string | undefined
  changeAddress: (publicAddress: string) => Promise<void>
  toggleStealth: () => Promise<void>
  unmount: () => void
}

/** What a test can do with, and read from, a rendered plain send scene. */
interface PlainSend {
  pressRow: (title: string) => Promise<void>
  changeAddress: (publicAddress: string, nativeAmount?: string) => Promise<void>
  /** Taps the address tile, which empties it. */
  clearAddress: () => Promise<void>
  /** Enters an address the sending wallet cannot read. */
  enterUnparsedAddress: (publicAddress: string) => Promise<void>
  openAmount: () => Promise<OpenAmountModal>
  /** Types into the spending limit's PIN row. */
  typePin: (pin: string) => Promise<void>
  /** The "You send" amount of a swap, as its row words it. */
  swapSendText: () => string
  /** Whether the scene shows the amounts of a swap. */
  hasSwapRows: () => boolean
  hasQuote: () => boolean
  isStealthOn: () => boolean
  toggleStealth: () => Promise<void>
  sendAmount: () => string
  hasPinRow: () => boolean
  hasError: () => boolean
  errorText: () => string
  unmount: () => void
}

describe('SendScene2 swap quotes', () => {
  /** Renders each amount modal the scene opened, oldest first. */
  const amountModals: Array<() => OpenAmountModal> = []

  /** The recipient asset to pick, by its name in the asset list: */
  let recipientAsset = 'Ethereum'

  /** The wallet to pick in the source wallet list: */
  let sourceWallet: EdgeCurrencyWallet | undefined

  /** What the plain text modal for the recipient amount answers: */
  let recipientAmount: string | undefined = '12'

  /** What that modal showed when it last opened: */
  let recipientAmountShown: string | undefined

  beforeEach(() => {
    requests.length = 0
    quoteGate = Promise.resolve()
    spendGate = Promise.resolve()
    spendError = undefined
    for (const wallet of [btcWallet, otherBtcWallet]) {
      setMaxSpendable(wallet, undefined)
    }
    maxAnswer = '100000000'
    fromError = undefined
    sourceWallet = ethWallet
    recipientAmount = '12'
    recipientAmountShown = undefined
    amountModals.length = 0
    recipientAsset = 'Ethereum'
    setIntlLocale(EN_US_LOCALE)
    jest
      .spyOn(AirshipInstance.Airship, 'show')
      .mockImplementation(
        async (renderModal: (bridge: never) => React.ReactNode) => {
          let resolveModal: (value: unknown) => void = () => {}
          const result = new Promise<unknown>(resolve => {
            resolveModal = resolve
          })
          const bridge = { ...fakeAirshipBridge, resolve: resolveModal }
          const modal = renderModal(bridge as never) as React.ReactElement<{
            title?: string
            headerTitle?: string
            initialValue?: string
            rows?: RecipientAssetRow[]
          }>
          if (modal.props.title === lstrings.stealth_swap_send_modal_title) {
            return true
          }
          if (modal.props.title === lstrings.stealth_recipient_gets) {
            recipientAmountShown = modal.props.initialValue
            return recipientAmount
          }
          if (modal.props.title === lstrings.memo_destination_tag_title) {
            return '1234'
          }
          if (modal.props.headerTitle === lstrings.fio_src_wallet) {
            return { type: 'wallet', walletId: sourceWallet?.id, tokenId: null }
          }
          if (modal.props.rows != null) {
            return modal.props.rows.find(row => row.name === recipientAsset)
              ?.value
          }
          if (modal.type === FlipInputModal2) {
            amountModals.push(() => {
              const rendered = render(
                <FakeProviders initialState={makeState()}>
                  {modal}
                </FakeProviders>
              )
              return {
                type: async text => {
                  // One change event per keystroke, as the keyboard sends them:
                  for (let i = 1; i <= text.length; ++i) {
                    const [input] = rendered.UNSAFE_getAllByType(TextInput)
                    await act(async () => {
                      fireEvent.changeText(input, text.slice(0, i))
                    })
                    await settle(20)
                  }
                },
                close: async () => {
                  const [input] = rendered.UNSAFE_getAllByType(TextInput)
                  await act(async () => {
                    fireEvent(input, 'submitEditing')
                  })
                  rendered.unmount()
                },
                closeOutsideAct: async () => {
                  const [input] = rendered.UNSAFE_getAllByType(TextInput)
                  await outsideAct(() => {
                    input.props.onSubmitEditing()
                  })
                  rendered.unmount()
                },
                // Max closes the modal by itself:
                pressMax: async () => {
                  await act(async () => {
                    fireEvent.press(rendered.getByText(lstrings.string_max_cap))
                  })
                  rendered.unmount()
                }
              }
            })
            return await result
          }
          throw new Error(`Unexpected modal: ${String(modal.props.title)}`)
        }
      )
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  const makeState = (): FakeState => ({
    ...fakeRootState,
    core: { account },
    ui: { ...fakeRootState.ui, houdiniChains }
  })

  /** Renders the amount modal that a press just opened. */
  const nextAmountModal = async (): Promise<OpenAmountModal> => {
    // The press runs in an act scope, where a second tree cannot mount:
    await settleUntil(() => amountModals.length > 0)
    const renderAmountModal = amountModals.shift()
    if (renderAmountModal == null) throw new Error('No amount modal')
    return renderAmountModal()
  }

  /** Opens a BTC Swap & Send to `recipientAsset`, with the recipient already entered. */
  const renderSwapSend = async (): Promise<SwapSend> => {
    if (btcWallet == null) throw new Error('No wallet')
    const rendered = render(
      <FakeProviders initialState={makeState()}>
        <DispatchGrabber />
        <SendScene2
          {...fakeEdgeAppSceneProps('send2', {
            walletId: btcWallet.id,
            tokenId: null,
            doCheckAndShowGetCryptoModal: false
          })}
        />
      </FakeProviders>
    )
    const findRow = (
      title: string
    ): React.ComponentProps<typeof EdgeRow> | undefined =>
      rendered
        .UNSAFE_getAllByType(EdgeRow)
        .find(candidate => candidate.props.title === title)?.props
    const pressRow = async (title: string): Promise<void> => {
      await settleUntil(() => findRow(title) != null)
      const row = findRow(title)
      if (row == null) throw new Error(`No "${title}" row`)
      await act(async () => {
        await row.onPress?.()
      })
    }
    const changeAddress = async (publicAddress: string): Promise<void> => {
      await act(async () => {
        await (
          rendered.UNSAFE_getByType(AddressTile2).props as React.ComponentProps<
            typeof AddressTile2
          >
        ).onChangeAddress({
          parsedUri: { publicAddress },
          addressEntryMethod: 'other'
        })
      })
      await settle()
    }
    await pressRow(lstrings.stealth_recipient_receives)
    await settle()
    await changeAddress(EVM_ADDRESS)
    return {
      changeAddress,
      toggleStealth: async () => {
        await act(async () => {
          fireEvent.press(rendered.getByText(lstrings.stealth_send_toggle))
        })
      },
      pressRow,
      openAmount: async title => {
        await pressRow(title)
        return await nextAmountModal()
      },
      // The scene shows the network fee of a swap only while it holds a quote:
      hasQuote: () =>
        rendered
          .UNSAFE_getAllByType(EdgeRow)
          .some(
            row =>
              row.props.title === `${lstrings.wc_smartcontract_network_fee}:`
          ),
      recipient: () =>
        (
          rendered.UNSAFE_getByType(AddressTile2).props as React.ComponentProps<
            typeof AddressTile2
          >
        ).recipientAddress,
      unmount: () => {
        rendered.unmount()
      }
    }
  }

  it('quotes once, when the send amount is submitted', async () => {
    const scene = await renderSwapSend()
    const modal = await scene.openAmount(lstrings.stealth_you_send)
    await modal.type('1234')
    await settle()
    expect(requests.length).toBe(0)

    await modal.close()
    await settleUntil(() => scene.hasQuote())
    await settle()
    expect(requests.length).toBe(1)
    expect(scene.hasQuote()).toBe(true)
    scene.unmount()
  })

  it('keeps the quote when the modal closes without an edit', async () => {
    const scene = await renderSwapSend()
    const first = await scene.openAmount(lstrings.stealth_you_send)
    await first.type('12')
    await first.close()
    await settleUntil(() => scene.hasQuote())

    const second = await scene.openAmount(lstrings.stealth_you_send)
    await second.close()
    await settle()
    expect(requests.length).toBe(1)
    expect(scene.hasQuote()).toBe(true)
    scene.unmount()
  })

  it('keeps the quote when a recipient amount modal closes without an edit', async () => {
    const scene = await renderSwapSend()
    const first = await scene.openAmount(lstrings.stealth_you_send)
    await first.type('12')
    await first.close()
    await settleUntil(() => scene.hasQuote())

    const second = await scene.openAmount(lstrings.stealth_recipient_gets)
    await second.close()
    await settle()
    expect(requests.length).toBe(1)
    expect(scene.hasQuote()).toBe(true)
    scene.unmount()
  })

  it.each([undefined, '', '.', '0', 'abc', '1,234.5', '0.0000000000000000001'])(
    'keeps the quote when the recipient text modal answers %p',
    async answer => {
      recipientAsset = 'Avalanche'
      const scene = await renderSwapSend()
      await scene.pressRow(lstrings.stealth_recipient_gets)
      await settleUntil(() => scene.hasQuote())
      expect(requests.length).toBe(1)

      recipientAmount = answer
      await scene.pressRow(lstrings.stealth_recipient_gets)
      await settle()
      expect(requests.length).toBe(1)
      expect(scene.hasQuote()).toBe(true)
      scene.unmount()
    }
  )

  it('fetches nothing for a scene that closed during a request', async () => {
    const release = holdQuotes()
    const scene = await renderSwapSend()
    for (let i = 0; i < 2; ++i) {
      const modal = await scene.openAmount(lstrings.stealth_you_send)
      await modal.type('12')
      await modal.close()
      await settleUntil(() => requests.length > 0)
    }
    await settle()
    scene.unmount()
    release()
    await settle()
    expect(requests.length).toBe(1)
  })

  it.each([
    [lstrings.stealth_you_send, lstrings.stealth_recipient_gets],
    [lstrings.stealth_recipient_gets, lstrings.stealth_you_send]
  ])(
    'keeps an amount submitted while the other side is quoted: %s, then %s',
    async (firstTitle, secondTitle) => {
      const scene = await renderSwapSend()
      const setup = await scene.openAmount(secondTitle)
      await setup.type('12')
      await setup.close()
      await settleUntil(() => scene.hasQuote())
      const [{ nativeAmount, quoteFor }] = requests

      const release = holdQuotes()
      for (const [title, amount] of [
        [firstTitle, '15'],
        [secondTitle, '12']
      ]) {
        const modal = await scene.openAmount(title)
        await modal.type(amount)
        await modal.close()
        await settleUntil(() => requests.length > 1)
      }
      release()
      await settleUntil(() => requests.length > 2 && scene.hasQuote())
      await settle()
      expect(requests.length).toBe(3)
      expect(requests[1].quoteFor).not.toBe(quoteFor)
      expect(requests[2]).toMatchObject({ nativeAmount, quoteFor })
      expect(scene.hasQuote()).toBe(true)
      scene.unmount()
    }
  )

  it.each([
    lstrings.send_scene_send_from_wallet,
    lstrings.stealth_recipient_receives
  ])(
    'keeps the recipient cleared after a change during a quote: %s',
    async title => {
      const scene = await renderSwapSend()
      const release = holdQuotes()
      const modal = await scene.openAmount(lstrings.stealth_recipient_gets)
      await modal.type('12')
      await modal.close()
      await settleUntil(() => requests.length > 0)
      expect(scene.recipient()).toBe(EVM_ADDRESS)

      recipientAsset = 'Avalanche'
      await scene.pressRow(title)
      await settle()
      release()
      await settle()
      expect(scene.recipient() ?? '').toBe('')
      expect(scene.hasQuote()).toBe(false)
      expect(requests.length).toBe(1)
      scene.unmount()
    }
  )

  it.each<[string, (scene: SwapSend) => Promise<void>]>([
    [
      'destination tag',
      async scene => {
        await scene.pressRow(lstrings.memo_destination_tag_title)
      }
    ],
    [
      'address',
      async scene => {
        await scene.changeAddress(OTHER_EVM_ADDRESS)
      }
    ],
    [
      'scan of the same address',
      async scene => {
        await scene.changeAddress(EVM_ADDRESS)
      }
    ],
    [
      'Stealth toggle',
      async scene => {
        await scene.toggleStealth()
      }
    ]
  ])('ignores the running quote after a new %s', async (_name, change) => {
    recipientAsset = 'Avalanche'
    const scene = await renderSwapSend()
    const releaseFirst = holdQuotes()
    await scene.pressRow(lstrings.stealth_recipient_gets)
    await settleUntil(() => requests.length > 0)

    await change(scene)
    const releaseSecond = holdQuotes()
    releaseFirst()
    await settleUntil(() => requests.length > 1)
    await settle()
    expect(requests.length).toBe(2)
    expect(scene.hasQuote()).toBe(false)

    releaseSecond()
    await settleUntil(() => scene.hasQuote())
    expect(requests.length).toBe(2)
    expect(scene.hasQuote()).toBe(true)
    scene.unmount()
  })

  it.each([lstrings.stealth_you_send, lstrings.stealth_recipient_gets])(
    'has a quote after the same amount is submitted again: %s',
    async title => {
      const scene = await renderSwapSend()
      const first = await scene.openAmount(title)
      await first.type('12')
      await first.close()
      await settleUntil(() => scene.hasQuote())
      expect(scene.hasQuote()).toBe(true)
      const before = requests.length

      const second = await scene.openAmount(title)
      await second.type('12')
      await second.close()
      await settleUntil(() => requests.length > before && scene.hasQuote())
      await settle()
      expect(requests.length).toBe(before + 1)
      expect(scene.hasQuote()).toBe(true)
      scene.unmount()
    }
  )

  it('cuts a text amount to the decimals of its asset', async () => {
    recipientAsset = 'Avalanche'
    recipientAmount = '1.5000000000000000009'
    const scene = await renderSwapSend()
    await scene.pressRow(lstrings.stealth_recipient_gets)
    await settleUntil(() => scene.hasQuote())
    expect(requests.map(request => request.nativeAmount)).toEqual([
      '1500000000000000000'
    ])
    scene.unmount()
  })

  it('keeps the quote when the same destination tag is submitted again', async () => {
    recipientAsset = 'Avalanche'
    const scene = await renderSwapSend()
    await scene.pressRow(lstrings.memo_destination_tag_title)
    await scene.pressRow(lstrings.stealth_recipient_gets)
    await settleUntil(() => scene.hasQuote())
    expect(requests.length).toBe(1)

    await scene.pressRow(lstrings.memo_destination_tag_title)
    await settle()
    expect(requests.length).toBe(1)
    expect(scene.hasQuote()).toBe(true)
    scene.unmount()
  })

  it('quotes a text amount typed with a decimal comma', async () => {
    recipientAsset = 'Avalanche'
    recipientAmount = '1,5'
    setIntlLocale({
      localeIdentifier: 'de_DE',
      decimalSeparator: ',',
      groupingSeparator: '.'
    })
    const scene = await renderSwapSend()
    await scene.pressRow(lstrings.stealth_recipient_gets)
    await settleUntil(() => scene.hasQuote())
    expect(requests.map(request => request.nativeAmount)).toEqual([
      '1500000000000000000'
    ])

    // The same modal shows the amount back in that form, and refuses a period
    // that may group digits:
    recipientAmount = '1.000'
    await scene.pressRow(lstrings.stealth_recipient_gets)
    await settle()
    expect(recipientAmountShown).toBe('1,5')
    expect(requests.length).toBe(1)
    expect(scene.hasQuote()).toBe(true)
    scene.unmount()
  })

  it('has a quote after the same text amount is submitted again', async () => {
    // Without a wallet for the recipient asset, a plain text modal opens:
    recipientAsset = 'Avalanche'
    const scene = await renderSwapSend()
    await scene.pressRow(lstrings.stealth_recipient_gets)
    await settleUntil(() => scene.hasQuote())
    expect(requests.length).toBe(1)

    await scene.pressRow(lstrings.stealth_recipient_gets)
    await settleUntil(() => requests.length > 1 && scene.hasQuote())
    await settle()
    expect(requests.length).toBe(2)
    expect(scene.hasQuote()).toBe(true)
    scene.unmount()
  })

  it('ignores a refresh that changes nothing for the quote', async () => {
    const scene = await renderSwapSend()
    await refreshExchangeInfo({ swap: { disablePlugins: { changelly: true } } })
    const modal = await scene.openAmount(lstrings.stealth_you_send)
    await modal.type('12')
    await modal.close()
    await settleUntil(() => scene.hasQuote())

    for (const disablePlugins of [
      { changelly: true },
      { changelly: true, godex: true }
    ]) {
      await refreshExchangeInfo({ swap: { disablePlugins } })
      await settle()
      expect(requests.length).toBe(1)
      expect(scene.hasQuote()).toBe(true)
    }
    scene.unmount()
  })

  it.each([
    { disablePlugins: { houdini: true } },
    {
      disableAssets: {
        source: [{ pluginId: 'bitcoin', tokenId: 'allCoins' }],
        destination: []
      }
    },
    {
      disableAssets: {
        source: [],
        destination: [{ pluginId: 'ethereum', tokenId: 'allCoins' }]
      }
    }
  ])('drops the quote when a refresh bans it: %j', async swap => {
    const scene = await renderSwapSend()
    const modal = await scene.openAmount(lstrings.stealth_you_send)
    await modal.type('12')
    await modal.close()
    await settleUntil(() => scene.hasQuote())
    expect(scene.hasQuote()).toBe(true)

    await refreshExchangeInfo({ swap })
    await settleUntil(() => !scene.hasQuote())
    expect(scene.hasQuote()).toBe(false)
    expect(requests.length).toBe(1)
    scene.unmount()
  })

  /**
   * Opens a plain send, from the BTC wallet by default, holding an amount under
   * the private minimum, so Stealth is off even though the account saved it on.
   */
  const renderPlainSend = async (
    settings: object = { stealthSendEnabled: true },
    sender: { wallet?: EdgeCurrencyWallet; toAddress: string } = {
      wallet: btcWallet,
      toAddress: BTC_ADDRESS
    }
  ): Promise<PlainSend> => {
    const { wallet, toAddress } = sender
    if (wallet == null) throw new Error('No wallet')
    // The account saved Stealth on, but the served chains arrive only after an
    // amount under its minimum was entered:
    const state = makeState()
    const rendered = render(
      <FakeProviders
        initialState={{
          ...state,
          ui: {
            ...state.ui,
            houdiniChains: new Map(),
            settings: { ...state.ui?.settings, ...settings }
          }
        }}
      >
        <DispatchGrabber />
        <SendScene2
          {...fakeEdgeAppSceneProps('send2', {
            walletId: wallet.id,
            tokenId: null,
            doCheckAndShowGetCryptoModal: false
          })}
        />
      </FakeProviders>
    )
    const openAmount = async (): Promise<OpenAmountModal> => {
      await act(async () => {
        rendered.UNSAFE_getByType(EditableAmountTile).props.onPress()
      })
      return await nextAmountModal()
    }
    const isStealthOn = (): boolean =>
      rendered.UNSAFE_getByProps({ label: lstrings.stealth_send_toggle }).props
        .value
    const changeAddress = async (
      publicAddress: string,
      nativeAmount?: string
    ): Promise<void> => {
      await act(async () => {
        await rendered.UNSAFE_getByType(AddressTile2).props.onChangeAddress({
          parsedUri: { publicAddress, nativeAmount },
          addressEntryMethod: 'other'
        })
      })
      await settle()
    }
    await settle()
    await changeAddress(toAddress)
    const small = await openAmount()
    await small.type('1')
    await small.close()
    await act(async () => {
      sceneDispatch?.({ type: 'UPDATE_HOUDINI_CHAINS', data: houdiniChains })
    })
    await settle()
    expect(isStealthOn()).toBe(false)
    return {
      pressRow: async title => {
        const row = rendered
          .UNSAFE_getAllByType(EdgeRow)
          .find(candidate => candidate.props.title === title)
        if (row == null) throw new Error(`No "${title}" row`)
        await act(async () => {
          await row.props.onPress?.()
        })
        await settle()
      },
      changeAddress,
      clearAddress: async () => {
        await act(async () => {
          rendered.UNSAFE_getByType(AddressTile2).props.resetSendTransaction()
        })
        await settle()
      },
      enterUnparsedAddress: async publicAddress => {
        await act(async () => {
          await rendered
            .UNSAFE_getByType(AddressTile2)
            .props.onUnparsedAddress(publicAddress, 'other')
        })
        await settle()
      },
      openAmount,
      isStealthOn,
      toggleStealth: async () => {
        await act(async () => {
          await rendered
            .UNSAFE_getByProps({ label: lstrings.stealth_send_toggle })
            .props.onPress()
        })
        await settle(300)
      },
      typePin: async pin => {
        // The row takes the touches, so the input ignores fired events:
        const input = rendered.getByPlaceholderText(
          lstrings.spending_limits_enter_pin
        )
        await act(async () => {
          input.props.onChangeText(pin)
        })
        await settle()
      },
      swapSendText: () => {
        const row = rendered
          .UNSAFE_getAllByType(EdgeRow)
          .find(({ props }) => props.title === lstrings.stealth_you_send)
        if (row == null) return ''
        return row
          .findAllByType(Text)
          .flatMap(text => text.props.children)
          .filter(child => typeof child === 'string')
          .join(' ')
      },
      hasSwapRows: () =>
        rendered
          .UNSAFE_getAllByType(EdgeRow)
          .some(row => row.props.title === lstrings.stealth_you_send),
      // A plain send shows its fee in the same row, so the swap's own row has
      // to be there too:
      hasQuote: () => {
        const titles = rendered
          .UNSAFE_getAllByType(EdgeRow)
          .map(row => row.props.title)
        return (
          titles.includes(lstrings.stealth_you_send) &&
          titles.includes(`${lstrings.wc_smartcontract_network_fee}:`)
        )
      },
      sendAmount: () =>
        rendered.UNSAFE_getByType(EditableAmountTile).props.nativeAmount,
      hasPinRow: () =>
        rendered
          .UNSAFE_getAllByType(EdgeRow)
          .some(row => row.props.title === lstrings.four_digit_pin),
      hasError: () => rendered.UNSAFE_queryAllByType(ErrorCard).length > 0,
      errorText: () =>
        String(rendered.UNSAFE_getByType(ErrorCard).props.error?.message),
      unmount: () => {
        rendered.unmount()
      }
    }
  }

  it('waits for the plain amount modal to close before Stealth arms', async () => {
    const scene = await renderPlainSend()
    const modal = await scene.openAmount()
    await modal.type('1234')
    await settle()
    expect(requests.length).toBe(0)

    await modal.close()
    await settleUntil(() => requests.length > 0)
    await settle()
    expect(scene.isStealthOn()).toBe(true)
    expect(requests.length).toBe(1)
    scene.unmount()
  })

  // The amount left in the modal does not matter, only the max amount does:
  it.each(['2', '1234'])(
    'quotes once for the max amount after typing %p',
    async typed => {
      const scene = await renderPlainSend()
      const modal = await scene.openAmount()
      await modal.type(typed)
      await settle()
      expect(requests.length).toBe(0)

      await modal.pressMax()
      await settleUntil(() => requests.length > 0)
      await settle(300)
      expect(scene.isStealthOn()).toBe(true)
      expect(requests.map(request => request.quoteFor)).toEqual(['max'])
      expect(scene.swapSendText()).toContain('1 BTC')
      scene.unmount()
    }
  )

  it('waits for the max amount while the wallet is still building the typed one', async () => {
    const scene = await renderPlainSend()
    const modal = await scene.openAmount()
    let release = (): void => {}
    spendGate = new Promise(resolve => {
      release = resolve
    })
    await modal.type('1234')
    await modal.pressMax()
    await settle(300)
    expect(requests.length).toBe(0)

    release()
    await settleUntil(() => requests.length > 0)
    await settle(300)
    expect(requests.map(request => request.quoteFor)).toEqual(['max'])
    scene.unmount()
  })

  it.each([lstrings.stealth_you_send, lstrings.stealth_recipient_gets])(
    'arms Stealth on a swap that follows a failed max: %s',
    async title => {
      const scene = await renderPlainSend()
      const modal = await scene.openAmount()
      spendError = new Error('No max amount')
      await modal.pressMax()
      await settleUntil(() => scene.hasError())
      expect(scene.isStealthOn()).toBe(false)

      spendError = undefined
      await scene.pressRow(lstrings.stealth_recipient_receives)
      await scene.changeAddress(EVM_ADDRESS)
      await scene.pressRow(title)
      const amount = await nextAmountModal()
      await amount.type('1234')
      await amount.close()
      await settleUntil(() => requests.length > 0)
      await settle(300)
      expect(scene.isStealthOn()).toBe(true)
      expect(requests.map(request => request.privacy)).toEqual(['required'])
      scene.unmount()
    }
  )

  // An engine with its own max calculation throws. For the others, the core
  // turns the same failure into a max amount of zero:
  it.each(['throws', 'is zero'])(
    'keeps Stealth off and shows the error when the max amount %s',
    async outcome => {
      const scene = await renderPlainSend()
      const modal = await scene.openAmount()
      const error = new Error('No max amount')
      spendError = error
      if (outcome === 'throws') {
        setMaxSpendable(btcWallet, async () => {
          throw error
        })
      }
      await modal.pressMax()
      await settleUntil(() => scene.hasError())
      await settle(300)
      expect(scene.isStealthOn()).toBe(false)
      expect(scene.hasError()).toBe(true)
      expect(requests.length).toBe(0)

      // The next amount arms Stealth as usual:
      spendError = undefined
      const retry = await scene.openAmount()
      await retry.type('1234')
      await retry.close()
      await settleUntil(() => requests.length > 0)
      await settle(300)
      expect(scene.isStealthOn()).toBe(true)
      expect(requests.length).toBe(1)
      scene.unmount()
    }
  )

  it.each([lstrings.stealth_you_send, lstrings.stealth_recipient_gets])(
    'quotes once when a submitted amount arms Stealth: %s',
    async title => {
      const scene = await renderPlainSend(undefined, {
        wallet: ethWallet,
        toAddress: EVM_ADDRESS
      })
      // A token on the chain already selected keeps the small amount, which
      // holds Stealth off:
      recipientAsset = 'Tether'
      await scene.pressRow(lstrings.stealth_recipient_receives)
      await settle()
      expect(scene.isStealthOn()).toBe(false)
      expect(requests.length).toBe(0)

      await scene.pressRow(title)
      const amount = await nextAmountModal()
      await amount.type('1234')
      await amount.closeOutsideAct()
      expect(requests.length).toBeGreaterThan(0)
      await settleUntil(() => scene.hasQuote())
      expect(scene.isStealthOn()).toBe(true)
      expect(requests.map(request => request.privacy)).toEqual(['required'])
      scene.unmount()
    }
  )

  it.each(['throws', 'is zero'])(
    'quotes no swap for a max amount that %s',
    async outcome => {
      const scene = await renderPlainSend()
      const modal = await scene.openAmount()
      spendError = new Error('No max amount')
      if (outcome === 'throws') {
        setMaxSpendable(btcWallet, async () => {
          throw new Error('No max amount')
        })
      }
      await modal.pressMax()
      await settleUntil(() => scene.hasError())

      await scene.toggleStealth()
      expect(scene.isStealthOn()).toBe(true)
      expect(requests.length).toBe(0)
      // The reason there is no quote stays on screen:
      expect(scene.hasError()).toBe(true)

      // The next amount is quoted as usual:
      await scene.pressRow(lstrings.stealth_you_send)
      const retry = await nextAmountModal()
      await retry.type('1234')
      await retry.close()
      await settleUntil(() => scene.hasQuote())
      await settle(300)
      expect(requests.map(request => request.quoteFor)).toEqual(['from'])
      expect(scene.hasError()).toBe(false)
      scene.unmount()
    }
  )

  // The wallet builds the typed amount until after the swap is on, so the max
  // is only calculated then:
  const pressMaxThenStealth = async (): Promise<PlainSend> => {
    maxAnswer = new SwapBelowLimitError(fakeHoudiniPlugin.swapInfo, '200000')
    const scene = await renderPlainSend({ stealthSendEnabled: false })
    let release = (): void => {}
    spendGate = new Promise(resolve => {
      release = resolve
    })
    const modal = await scene.openAmount()
    await modal.type('1234')
    await modal.pressMax()
    await scene.toggleStealth()
    expect(scene.isStealthOn()).toBe(true)
    expect(requests.length).toBe(0)
    release()
    return scene
  }

  it('calculates a max that Stealth overtook', async () => {
    const scene = await pressMaxThenStealth()
    await settleUntil(() => scene.hasQuote())
    await settle(300)
    expect(requests).toMatchObject([
      { quoteFor: 'max' },
      { quoteFor: 'from', nativeAmount: BTC_BALANCE }
    ])
    expect(scene.hasError()).toBe(false)
    scene.unmount()
  })

  it.each(['throws', 'is zero'])(
    'shows the error when a max that Stealth overtook %s',
    async outcome => {
      setMaxSpendable(btcWallet, async () => {
        if (outcome === 'throws') throw new Error('No max amount')
        return '0'
      })
      const scene = await pressMaxThenStealth()
      await settleUntil(() => scene.hasError())
      await settle(300)
      expect(scene.hasError()).toBe(true)
      expect(requests.length).toBe(0)
      scene.unmount()
    }
  )

  it('waits for a max calculated again after Stealth was off for a moment', async () => {
    const scene = await renderPlainSend()
    const modal = await scene.openAmount()
    await modal.pressMax()
    await settleUntil(() => scene.hasQuote())
    await settle()
    requests.length = 0

    const held = makeHeldMax()
    setMaxSpendable(btcWallet, held.getMaxSpendable)
    await scene.toggleStealth()
    await settleUntil(() => held.calls() > 0)
    await scene.toggleStealth()
    expect(scene.isStealthOn()).toBe(true)
    expect(requests.length).toBe(0)

    held.answer('120000000')
    await settleUntil(() => scene.hasQuote())
    await settle(300)
    expect(requests.map(request => request.quoteFor)).toEqual(['max'])
    expect(scene.swapSendText()).toContain('1 BTC')
    scene.unmount()
  })

  it.each([lstrings.stealth_you_send, lstrings.stealth_recipient_gets])(
    'keeps an amount that replaced a max once Stealth is off: %s',
    async title => {
      const scene = await renderPlainSend()
      const modal = await scene.openAmount()
      await modal.pressMax()
      await settleUntil(() => requests.length > 0)
      await settle(300)
      expect(scene.isStealthOn()).toBe(true)

      await scene.pressRow(title)
      const amount = await nextAmountModal()
      await amount.type('1234')
      await amount.close()
      await settleUntil(() => requests.length > 1)
      await settle(300)
      expect(requests.length).toBe(2)

      await scene.toggleStealth()
      expect(scene.isStealthOn()).toBe(false)
      expect(scene.sendAmount()).not.toBe(BTC_BALANCE)
      expect(scene.sendAmount()).toBe(
        title === lstrings.stealth_you_send
          ? requests[1].nativeAmount
          : '100000000'
      )
      scene.unmount()
    }
  )

  it('asks for the PIN when the max amount is over the spending limit', async () => {
    const scene = await renderPlainSend({
      stealthSendEnabled: false,
      spendingLimits: { transaction: { isEnabled: true, amount: 100 } }
    })
    expect(scene.hasPinRow()).toBe(false)
    const modal = await scene.openAmount()
    await modal.pressMax()
    await settle(300)
    expect(scene.hasPinRow()).toBe(true)
    scene.unmount()
  })

  it('keeps the max amount and the PIN row while a digit is typed', async () => {
    const scene = await renderPlainSend({
      stealthSendEnabled: false,
      spendingLimits: { transaction: { isEnabled: true, amount: 100 } }
    })
    const modal = await scene.openAmount()
    await modal.pressMax()
    await settleUntil(() => scene.hasPinRow())
    expect(scene.sendAmount()).toBe(BTC_BALANCE)

    const held = makeHeldMax()
    setMaxSpendable(btcWallet, held.getMaxSpendable)
    await scene.typePin('1')
    expect(held.calls()).toBe(1)
    expect(scene.hasPinRow()).toBe(true)
    expect(scene.sendAmount()).toBe(BTC_BALANCE)

    held.answer(BTC_BALANCE)
    await settle()
    expect(scene.hasPinRow()).toBe(true)
    scene.unmount()
  })

  it('keeps Stealth off while a PIN digit is typed on a max under its minimum', async () => {
    const scene = await renderPlainSend({
      stealthSendEnabled: true,
      spendingLimits: { transaction: { isEnabled: true, amount: 1 } }
    })
    setMaxSpendable(btcWallet, async () => SMALL_MAX)
    const modal = await scene.openAmount()
    await modal.pressMax()
    await settleUntil(() => scene.sendAmount() === SMALL_MAX)
    await settle()
    expect(scene.isStealthOn()).toBe(false)

    const held = makeHeldMax()
    setMaxSpendable(btcWallet, held.getMaxSpendable)
    await scene.typePin('1')
    expect(held.calls()).toBe(1)
    held.answer(SMALL_MAX)
    await settle(300)
    expect(scene.isStealthOn()).toBe(false)
    expect(requests.length).toBe(0)
    scene.unmount()
  })

  it('drops the max when the recipient amount replaces it', async () => {
    const scene = await renderPlainSend()
    const modal = await scene.openAmount()
    await modal.pressMax()
    await settleUntil(() => scene.hasQuote())

    // Stealth turns off before the quote prices the send side:
    const release = holdQuotes()
    await scene.pressRow(lstrings.stealth_recipient_gets)
    const amount = await nextAmountModal()
    await amount.type('1234')
    await amount.close()
    await settleUntil(() => requests.length > 1)
    await scene.toggleStealth()
    release()
    await settle()
    expect(scene.isStealthOn()).toBe(false)
    expect(scene.sendAmount()).toBe('')
    scene.unmount()
  })

  it.each([false, true])(
    'sends the amount a scanned address states instead of the max, with Stealth saved as %p',
    async stealthSendEnabled => {
      const scene = await renderPlainSend({ stealthSendEnabled })
      const modal = await scene.openAmount()
      await modal.pressMax()
      await settle(300)
      const before = requests.length
      expect(scene.isStealthOn()).toBe(stealthSendEnabled)

      await scene.changeAddress(OTHER_BTC_ADDRESS, '50000000')
      if (stealthSendEnabled) {
        await settleUntil(() => requests.length > before)
        await settle()
        expect(requests.slice(before)).toMatchObject([
          { nativeAmount: '50000000', quoteFor: 'from' }
        ])
        await scene.toggleStealth()
      }
      expect(scene.sendAmount()).toBe('50000000')
      scene.unmount()
    }
  )

  it('keeps the amount scanned for the same recipient during a max quote', async () => {
    const release = holdQuotes()
    const scene = await renderPlainSend()
    const modal = await scene.openAmount()
    await modal.pressMax()
    await settleUntil(() => requests.length > 0)
    expect(requests).toMatchObject([{ quoteFor: 'max' }])

    await scene.changeAddress(BTC_ADDRESS, '50000000')
    release()
    await settleUntil(() => scene.hasQuote())
    await settle(300)
    expect(requests.slice(1)).toMatchObject([
      { quoteFor: 'from', nativeAmount: '50000000' }
    ])
    expect(scene.hasQuote()).toBe(true)
    await scene.toggleStealth()
    expect(scene.sendAmount()).toBe('50000000')
    scene.unmount()
  })

  it.each<[string, (scene: PlainSend) => Promise<void>]>([
    [
      'entered after clearing the old one',
      async scene => {
        await scene.clearAddress()
        await scene.changeAddress(OTHER_BTC_ADDRESS)
      }
    ],
    [
      'entered over the old one',
      async scene => {
        await scene.changeAddress(OTHER_BTC_ADDRESS)
      }
    ]
  ])('ends the max with a new address %s', async (_name, change) => {
    const scene = await renderPlainSend({ stealthSendEnabled: false })
    const modal = await scene.openAmount()
    await modal.pressMax()
    await settleUntil(() => scene.sendAmount() === BTC_BALANCE)

    const held = makeHeldMax()
    setMaxSpendable(btcWallet, held.getMaxSpendable)
    await change(scene)
    expect(scene.sendAmount()).toBe('')
    expect(held.calls()).toBe(0)
    scene.unmount()
  })

  it('carries no max to an address on another chain', async () => {
    const scene = await renderPlainSend({ stealthSendEnabled: false })
    const modal = await scene.openAmount()
    await modal.pressMax()
    await settleUntil(() => scene.sendAmount() === BTC_BALANCE)

    await scene.enterUnparsedAddress(EVM_ADDRESS)
    await settle(300)
    expect(scene.hasSwapRows()).toBe(true)
    expect(scene.swapSendText()).not.toContain('1.3 BTC')
    expect(requests.length).toBe(0)
    scene.unmount()
  })

  it('quotes the amount a code for another chain states instead of the max', async () => {
    const scene = await renderPlainSend({ stealthSendEnabled: false })
    const modal = await scene.openAmount()
    await modal.pressMax()
    await settleUntil(() => scene.sendAmount() === BTC_BALANCE)

    await scene.enterUnparsedAddress(
      `ethereum:${EVM_ADDRESS}?value=2000000000000000000`
    )
    await settleUntil(() => scene.hasQuote())
    expect(requests).toMatchObject([
      { quoteFor: 'to', nativeAmount: '2000000000000000000' }
    ])
    scene.unmount()
  })

  it('calculates the max again when Max is pressed twice', async () => {
    const scene = await renderPlainSend({ stealthSendEnabled: false })
    for (const nativeAmount of [BTC_BALANCE, '120000000']) {
      setMaxSpendable(btcWallet, async () => nativeAmount)
      const modal = await scene.openAmount()
      await modal.pressMax()
      await settleUntil(() => scene.sendAmount() === nativeAmount)
      expect(scene.sendAmount()).toBe(nativeAmount)
    }
    await scene.toggleStealth()
    await settleUntil(() => requests.length > 0)
    expect(requests.map(request => request.quoteFor)).toEqual(['max'])
    scene.unmount()
  })

  it('quotes a max after a recipient amount under the minimum', async () => {
    const scene = await renderPlainSend()
    const typed = await scene.openAmount()
    await typed.type('1234')
    await typed.close()
    await settleUntil(() => scene.hasQuote())
    await scene.pressRow(lstrings.stealth_recipient_gets)
    const receive = await nextAmountModal()
    await receive.type('1')
    await receive.close()
    await settleUntil(() => scene.hasError())
    await scene.toggleStealth()
    requests.length = 0

    const modal = await scene.openAmount()
    await modal.pressMax()
    await settle(300)
    await scene.toggleStealth()
    await settleUntil(() => requests.length > 0)
    expect(scene.isStealthOn()).toBe(true)
    expect(requests.map(request => request.quoteFor)).toEqual(['max'])
    scene.unmount()
  })

  it('clears the amount of the wallet that was left when the new max fails', async () => {
    const scene = await renderPlainSend({ stealthSendEnabled: false })
    const modal = await scene.openAmount()
    await modal.pressMax()
    await settleUntil(() => scene.sendAmount() === BTC_BALANCE)

    setMaxSpendable(otherBtcWallet, async () => {
      throw new InsufficientFundsError({ tokenId: null })
    })
    sourceWallet = otherBtcWallet
    await scene.pressRow(lstrings.send_scene_send_from_wallet)
    await settleUntil(() => scene.hasError())
    expect(scene.hasError()).toBe(true)
    expect(scene.sendAmount()).toBe('0')
    scene.unmount()
  })

  it('ignores a max that fails after an amount replaced it', async () => {
    const scene = await renderPlainSend({ stealthSendEnabled: false })
    const held = makeHeldMax()
    setMaxSpendable(btcWallet, held.getMaxSpendable)
    const modal = await scene.openAmount()
    await modal.pressMax()
    await settleUntil(() => held.calls() > 0)
    await scene.changeAddress(OTHER_BTC_ADDRESS, '50000000')

    held.fail(new Error('No max amount'))
    await settle(300)
    expect(scene.hasError()).toBe(false)
    expect(scene.sendAmount()).toBe('50000000')
    scene.unmount()
  })

  it.each(['typed', 'scanned'])(
    'keeps a %s amount when an earlier max arrives late',
    async source => {
      const scene = await renderPlainSend({ stealthSendEnabled: false })
      const held = makeHeldMax()
      setMaxSpendable(btcWallet, held.getMaxSpendable)
      const modal = await scene.openAmount()
      await modal.pressMax()
      await settleUntil(() => held.calls() > 0)

      if (source === 'scanned') {
        await scene.changeAddress(OTHER_BTC_ADDRESS, '50000000')
      } else {
        const typed = await scene.openAmount()
        await typed.type('1234')
        await typed.close()
      }
      const entered = scene.sendAmount()
      expect(entered).not.toBe(BTC_BALANCE)
      held.answer(BTC_BALANCE)
      await settle(300)
      expect(scene.sendAmount()).toBe(entered)
      scene.unmount()
    }
  )

  it('keeps the quote of a max the provider sizes under the private minimum', async () => {
    maxAnswer = SMALL_MAX
    const scene = await renderPlainSend()
    const modal = await scene.openAmount()
    await modal.pressMax()
    await settleUntil(() => scene.hasQuote())
    await settle(300)
    expect(requests.length).toBe(1)
    expect(scene.hasQuote()).toBe(true)
    expect(scene.hasError()).toBe(false)
    expect(scene.isStealthOn()).toBe(true)
    expect(scene.swapSendText()).toContain('0.001 BTC')
    scene.unmount()
  })

  // Stellar refuses to send to its own address, which is how the provider
  // sizes a max, so the sized max is nothing:
  it('quotes the max of the plain send when the wallet cannot size a swap', async () => {
    maxAnswer = new SwapBelowLimitError(fakeHoudiniPlugin.swapInfo, '200000')
    const scene = await renderPlainSend()
    const modal = await scene.openAmount()
    await modal.pressMax()
    await settleUntil(() => scene.hasQuote())
    await settle(300)
    expect(requests).toMatchObject([
      { quoteFor: 'max' },
      { quoteFor: 'from', nativeAmount: BTC_BALANCE }
    ])
    expect(scene.hasQuote()).toBe(true)
    expect(scene.hasError()).toBe(false)
    scene.unmount()
  })

  it('waits for a max still being calculated when Stealth is tapped', async () => {
    maxAnswer = new SwapBelowLimitError(fakeHoudiniPlugin.swapInfo, '200000')
    const scene = await renderPlainSend({ stealthSendEnabled: false })
    const typed = await scene.openAmount()
    await typed.type('1234')
    await typed.close()
    await settle()
    const held = makeHeldMax()
    setMaxSpendable(btcWallet, held.getMaxSpendable)
    const modal = await scene.openAmount()
    await modal.pressMax()
    await settleUntil(() => held.calls() > 0)

    await scene.toggleStealth()
    expect(scene.isStealthOn()).toBe(true)
    expect(requests.length).toBe(0)

    held.answer('120000000')
    await settleUntil(() => scene.hasQuote())
    await settle(300)
    expect(requests).toMatchObject([
      { quoteFor: 'max' },
      { quoteFor: 'from', nativeAmount: '120000000' }
    ])
    expect(scene.swapSendText()).toContain('1.2 BTC')
    scene.unmount()
  })

  it('remembers that a wallet cannot size a max until its quote fails', async () => {
    maxAnswer = new SwapBelowLimitError(fakeHoudiniPlugin.swapInfo, '200000')
    const scene = await renderPlainSend()
    const modal = await scene.openAmount()
    await modal.pressMax()
    await settleUntil(() => scene.hasQuote())
    expect(requests.length).toBe(2)

    const requote = async (): Promise<Array<string | undefined>> => {
      requests.length = 0
      await scene.toggleStealth()
      await scene.toggleStealth()
      await settleUntil(() => requests.length > 0)
      await settle(300)
      return requests.map(request => request.quoteFor)
    }
    expect(await requote()).toEqual(['from'])
    fromError = new InsufficientFundsError({ tokenId: null })
    expect(await requote()).toEqual(['from'])
    fromError = undefined
    expect(await requote()).toEqual(['max', 'from'])
    scene.unmount()
  })

  it('asks for no exact amount after a replaced max quote fails', async () => {
    maxAnswer = new SwapBelowLimitError(fakeHoudiniPlugin.swapInfo, '200000')
    const release = holdQuotes()
    const scene = await renderPlainSend()
    const modal = await scene.openAmount()
    await modal.pressMax()
    await settleUntil(() => requests.length > 0)
    await scene.toggleStealth()
    release()
    await settle(300)
    expect(requests.map(request => request.quoteFor)).toEqual(['max'])
    scene.unmount()
  })

  it('shows the minimum when fees take both max amounts under it', async () => {
    maxAnswer = new SwapBelowLimitError(fakeHoudiniPlugin.swapInfo, BTC_BALANCE)
    fromError = new InsufficientFundsError({ tokenId: null })
    const scene = await renderPlainSend()
    const modal = await scene.openAmount()
    await modal.pressMax()
    await settleUntil(() => scene.hasError())
    await settle()
    expect(requests.length).toBe(2)
    expect(scene.errorText()).toContain('1.3 BTC')
    scene.unmount()
  })

  it('waits for the max of a newly picked wallet before Stealth arms', async () => {
    const scene = await renderPlainSend()
    const modal = await scene.openAmount()
    await modal.pressMax()
    await settleUntil(() => scene.hasQuote())
    expect(requests.length).toBe(1)

    const held = makeHeldMax()
    setMaxSpendable(otherBtcWallet, held.getMaxSpendable)
    sourceWallet = otherBtcWallet
    await scene.pressRow(lstrings.send_scene_send_from_wallet)
    await settleUntil(() => held.calls() > 0)
    await settle(300)
    expect(scene.isStealthOn()).toBe(false)
    expect(requests.length).toBe(1)

    held.answer('90000000')
    await settleUntil(() => requests.length > 1)
    await settle(300)
    expect(scene.isStealthOn()).toBe(true)
    expect(requests.length).toBe(2)
    expect(requests[1].quoteFor).toBe('max')
    expect(requests[1].fromWallet.id).toBe(otherBtcWallet?.id)
    scene.unmount()
  })

  it('ignores a late max of the wallet that was left', async () => {
    const scene = await renderPlainSend()
    const oldMax = makeHeldMax()
    const newMax = makeHeldMax()
    setMaxSpendable(btcWallet, oldMax.getMaxSpendable)
    setMaxSpendable(otherBtcWallet, newMax.getMaxSpendable)
    const modal = await scene.openAmount()
    await modal.pressMax()
    await settleUntil(() => oldMax.calls() > 0)

    sourceWallet = otherBtcWallet
    await scene.pressRow(lstrings.send_scene_send_from_wallet)
    oldMax.answer(BTC_BALANCE)
    await settleUntil(() => newMax.calls() > 0)
    await settle(300)
    expect(newMax.calls()).toBe(1)
    expect(scene.sendAmount()).not.toBe(BTC_BALANCE)
    expect(scene.isStealthOn()).toBe(false)
    expect(requests.length).toBe(0)

    newMax.answer(SMALL_MAX)
    await settle(300)
    expect(scene.sendAmount()).toBe(SMALL_MAX)
    expect(scene.isStealthOn()).toBe(false)
    scene.unmount()
  })
})
