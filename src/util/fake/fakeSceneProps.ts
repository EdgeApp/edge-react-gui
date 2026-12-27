import type {
  AppParamList,
  BuySellTabParamList,
  BuySellTabSceneProps,
  DrawerParamList,
  DrawerSceneProps,
  EdgeAppSceneProps,
  EdgeAppStackParamList,
  EdgeSceneProps,
  NavigationProp,
  RootParamList,
  RootSceneProps,
  SwapTabParamList,
  SwapTabSceneProps,
  WalletsTabParamList,
  WalletsTabSceneProps
} from '../../types/routerTypes'

type FakeNavigatorState = ReturnType<typeof fakeNavigation.getState>

/** A navigator with these scenes, whose open scene may hold another one. */
export const fakeNavigatorState = (
  routeNames: FakeNavigatorState['routeNames'],
  nested?: FakeNavigatorState
): FakeNavigatorState => ({
  ...fakeNavigation.getState(),
  routes: [{ key: `${routeNames[0]}-0`, name: routeNames[0], state: nested }],
  routeNames
})

export const fakeNavigation: NavigationProp<any> = {
  addListener() {
    return () => undefined
  },
  removeListener() {},
  isFocused() {
    return true
  },

  navigate() {},
  push() {},
  replace() {},
  setParams(params) {},

  goBack() {},
  pop() {},
  popToTop() {},

  dispatch() {},
  reset() {},
  canGoBack() {
    return true
  },
  getId() {
    return undefined
  },
  getState() {
    return {
      key: 'foo',
      index: 0,
      routes: [],
      routeNames: [],
      type: 'bar',
      stale: false
    }
  },
  getParent<T>(): T {
    // A scene rendered on its own has no parent navigator, which is a value
    // react-navigation returns for real. Throwing here fails any scene that
    // subscribes to its tab, and every caller already handles undefined. The
    // cast is only to satisfy the generic return the real signature declares.
    return undefined as unknown as T
  },
  setOptions() {}
}

export function fakeSceneProps<Name extends keyof AppParamList>(
  name: Name,
  params: AppParamList[Name]
): EdgeSceneProps<Name> {
  return {
    navigation: fakeNavigation,
    route: {
      name,
      key: name + '-0',
      params
    } as any
  }
}

export function fakeRootSceneProps<Name extends keyof RootParamList>(
  name: Name,
  params: RootParamList[Name]
): RootSceneProps<Name> {
  return fakeSceneProps(name, params as any) as any
}

export function fakeDrawerSceneProps<Name extends keyof DrawerParamList>(
  name: Name,
  params: DrawerParamList[Name]
): DrawerSceneProps<Name> {
  return fakeSceneProps(name, params as any) as any
}

export function fakeEdgeAppSceneProps<Name extends keyof EdgeAppStackParamList>(
  name: Name,
  params: EdgeAppStackParamList[Name]
): EdgeAppSceneProps<Name> {
  return fakeSceneProps(name, params as any) as any
}

export function fakeBuyTabSceneProps<Name extends keyof BuySellTabParamList>(
  name: Name,
  params: BuySellTabParamList[Name]
): BuySellTabSceneProps<Name> {
  return fakeSceneProps(name, params as any) as any
}

export function fakeSellTabSceneProps<Name extends keyof BuySellTabParamList>(
  name: Name,
  params: BuySellTabParamList[Name]
): BuySellTabSceneProps<Name> {
  return fakeSceneProps(name, params as any) as any
}

export function fakeSwapTabSceneProps<Name extends keyof SwapTabParamList>(
  name: Name,
  params: SwapTabParamList[Name]
): SwapTabSceneProps<Name> {
  return fakeSceneProps(name, params as any) as any
}

export function fakeWalletsTabSceneProps<
  Name extends keyof WalletsTabParamList
>(name: Name, params: WalletsTabParamList[Name]): WalletsTabSceneProps<Name> {
  return fakeSceneProps(name, params as any) as any
}
