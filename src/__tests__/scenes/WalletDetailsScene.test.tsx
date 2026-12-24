import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import { act, render, type RenderAPI } from '@testing-library/react-native'
import type {
  EdgeAccount,
  EdgeContext,
  EdgeCorePlugins,
  EdgeCurrencyEngine
} from 'edge-core-js'
import * as React from 'react'
import {
  Platform,
  RefreshControl,
  type RefreshControlProps,
  ScrollView,
  View
} from 'react-native'
import type { SharedValue } from 'react-native-reanimated'

import { WalletDetails } from '../../components/scenes/WalletDetailsScene'
import { useSceneScrollContext } from '../../state/SceneScrollState'
import { btcCurrencyInfo } from '../../util/fake/fakeBtcInfo'
import { makeFakePlugin } from '../../util/fake/fakeCurrencyPlugin'
import { loginFakeUser } from '../../util/fake/fakeLogin'
import { FakeProviders, type FakeState } from '../../util/fake/FakeProviders'
import { fakeRootState } from '../../util/fake/fakeRootState'
import { fakeWalletsTabSceneProps } from '../../util/fake/fakeSceneProps'

jest.useRealTimers()

// The chart library ships untranspiled ESM, which jest cannot load:
jest.mock('../../components/charts/SwipeChart', () => ({
  SwipeChart: () => null
}))

// What jestSetup.js answers for `useHeaderHeight`:
const HEADER_HEIGHT = 64

let context: EdgeContext | undefined
let account: EdgeAccount | undefined
let walletId = ''
let otherWalletId = ''
const refresh = jest.fn(async () => {})
const resyncBlockchain = jest.fn(async () => {})

beforeAll(async () => {
  const plugin = makeFakePlugin(btcCurrencyInfo)
  const plugins: EdgeCorePlugins = {
    bitcoin: {
      ...plugin,
      async makeCurrencyEngine(walletInfo, opts): Promise<EdgeCurrencyEngine> {
        const engine = await plugin.makeCurrencyEngine(walletInfo, opts)
        const engineRefresh = engine.refresh?.bind(engine)
        refresh.mockImplementation(async () => {
          await engineRefresh?.()
        })
        return Object.assign(engine, { refresh, resyncBlockchain })
      }
    }
  }
  const login = await loginFakeUser(plugins, 'wallet:bitcoin')
  account = login.account
  context = login.context
  walletId = login.walletId
  const otherWallet = await account.createCurrencyWallet('wallet:bitcoin')
  otherWalletId = otherWallet.id
})

afterEach(() => {
  jest.restoreAllMocks()
})

afterAll(async () => {
  await context?.close()
})

/** Lets timers and promise chains run for a while inside an act scope. */
async function wait(ms: number): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}

interface RenderedScene {
  control: () => RefreshControlProps
  /** What the scene hands to its scroll view */
  controlElement: () => React.ReactElement<RefreshControlProps>
  /** Ends a touch with the page at an offset, negative when pulled down */
  endTouch: (offset: number) => Promise<void>
  /** Pulls, and lifts the finger before the scene renders again */
  pullAndLift: (offset: number) => Promise<void>
  setScrollLock: (locked: boolean) => Promise<void>
  /** Swaps the wallet, as the header's wallet picker does */
  showWallet: (id: string) => Promise<void>
  unmount: () => void
}

async function renderScene(): Promise<RenderedScene> {
  let disableScroll: SharedValue<boolean> | undefined
  let scrollY: SharedValue<number> | undefined
  const ScrollLockProbe: React.FC = () => {
    disableScroll = useSceneScrollContext(state => state.disableScroll)
    scrollY = useSceneScrollContext(state => state.scrollY)
    return null
  }
  const state: FakeState = { ...fakeRootState, core: { account } }
  const makeScene = (walletId: string): React.ReactElement => (
    <FakeProviders initialState={state}>
      <ScrollLockProbe />
      <WalletDetails
        {...fakeWalletsTabSceneProps('walletDetails', {
          walletId,
          tokenId: null
        })}
      />
    </FakeProviders>
  )
  const rendered: RenderAPI = render(makeScene(walletId))
  await wait(50)
  const scrollView = (): RenderAPI['UNSAFE_root'] =>
    rendered.UNSAFE_root.find(node => node.props.refreshControl != null)
  return {
    control: () =>
      rendered.UNSAFE_getByType(RefreshControl).props as RefreshControlProps,
    controlElement: () => scrollView().props.refreshControl,
    endTouch: async offset => {
      if (scrollY == null) throw new Error('No scroll state')
      scrollY.value = offset
      await wait(0)
      act(() => {
        scrollView().props.onTouchEnd()
      })
    },
    pullAndLift: async offset => {
      if (scrollY == null) throw new Error('No scroll state')
      scrollY.value = offset
      await wait(0)
      act(() => {
        const { onRefresh } = rendered.UNSAFE_getByType(RefreshControl).props
        onRefresh()
        scrollView().props.onTouchEnd()
      })
    },
    setScrollLock: async locked => {
      if (disableScroll == null) throw new Error('No scroll state')
      disableScroll.value = locked
      await wait(100)
    },
    showWallet: async id => {
      rendered.rerender(makeScene(id))
      await wait(0)
    },
    unmount: () => {
      rendered.unmount()
    }
  }
}

describe('WalletDetailsScene pull to refresh', () => {
  for (const os of ['ios', 'android'] as const) {
    it(`offsets the spinner below the header on ${os}`, async () => {
      jest.replaceProperty(Platform, 'OS', os)
      const scene = await renderScene()
      expect(scene.control()).toMatchObject({
        progressViewOffset: HEADER_HEIGHT,
        refreshing: false
      })
      scene.unmount()
    })
  }

  it('passes on the style and child that Android adds', async () => {
    const scene = await renderScene()
    const element = scene.controlElement()
    scene.unmount()

    // React Native's Android ScrollView does this, with itself as the child.
    // The jest mock of it does not:
    const style = { flex: 1 }
    const child = <View testID="scrollView" />
    const state: FakeState = { ...fakeRootState, core: { account } }
    const rendered = render(
      <FakeProviders initialState={state}>
        {React.cloneElement(element, { style }, child)}
      </FakeProviders>
    )

    const { props } = rendered.UNSAFE_getByType(RefreshControl)
    expect(props.style).toBe(style)
    expect(props.children).toBe(child)
    rendered.unmount()
  })

  it('follows the scroll lock on Android, except while refreshing', async () => {
    jest.replaceProperty(Platform, 'OS', 'android')
    const scene = await renderScene()
    expect(scene.control().enabled).toBe(true)

    await scene.setScrollLock(true)
    expect(scene.control().enabled).toBe(false)
    await scene.setScrollLock(false)
    expect(scene.control().enabled).toBe(true)

    act(() => {
      scene.control().onRefresh?.()
    })
    await scene.setScrollLock(true)
    expect(scene.control().refreshing).toBe(true)
    expect(scene.control().enabled).toBe(true)

    await wait(1000)
    expect(scene.control().refreshing).toBe(false)
    expect(scene.control().enabled).toBe(false)
    await scene.setScrollLock(false)
    scene.unmount()
  })

  it('closes the gap that a tap leaves while the spinner closes', async () => {
    const scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo')
    const scene = await renderScene()

    // An overpull, and a tap during the refresh, belong to the native side:
    await scene.endTouch(-60)
    act(() => {
      scene.control().onRefresh?.()
    })
    await scene.endTouch(-60)
    await wait(1100)
    expect(scene.control().refreshing).toBe(false)
    expect(scrollTo).not.toHaveBeenCalled()

    // Each tap stops the page again:
    await scene.endTouch(-60)
    await scene.endTouch(-20)
    expect(scrollTo).toHaveBeenCalledTimes(2)
    expect(scrollTo).toHaveBeenLastCalledWith({ y: 0, animated: true })

    // Once the page was at its top, an overpull is native again:
    await scene.endTouch(0)
    await scene.endTouch(-60)
    expect(scrollTo).toHaveBeenCalledTimes(2)
    scene.unmount()
  })

  it('leaves the end of a second pull to the native side', async () => {
    const scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo')
    const scene = await renderScene()
    scrollTo.mockClear()

    // No touch ends at the top between the two pulls:
    act(() => {
      scene.control().onRefresh?.()
    })
    await wait(1100)
    expect(scene.control().refreshing).toBe(false)
    await scene.pullAndLift(-60)

    expect(scene.control().refreshing).toBe(true)
    expect(scrollTo).not.toHaveBeenCalled()
    scene.unmount()
  })

  it('leaves a tap to the native side after a look at another wallet', async () => {
    const scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo')
    const scene = await renderScene()
    scrollTo.mockClear()

    act(() => {
      scene.control().onRefresh?.()
    })
    await scene.showWallet(otherWalletId)
    expect(scene.control().refreshing).toBe(false)
    await scene.showWallet(walletId)
    expect(scene.control().refreshing).toBe(true)
    await scene.endTouch(-60)

    expect(scrollTo).not.toHaveBeenCalled()
    scene.unmount()
  })

  it('refreshes the wallet once per pull, without a resync', async () => {
    const scene = await renderScene()
    refresh.mockClear()
    expect(scene.control().refreshing).toBe(false)

    act(() => {
      scene.control().onRefresh?.()
    })
    expect(scene.control().refreshing).toBe(true)
    await wait(1100)

    expect(scene.control().refreshing).toBe(false)
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(resyncBlockchain).not.toHaveBeenCalled()
    scene.unmount()
  })
})
