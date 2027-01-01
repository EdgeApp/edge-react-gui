import { afterEach, beforeEach, jest } from '@jest/globals'

/**
 * The stand-ins the wallet specs' tests have in common, for the rigs that
 * touch the phone: they do nothing but say that they ran. Each `jest.mock`
 * takes its rig's from here with `jest.requireActual`.
 */

/** Everything the scenario under test did, in order. */
export const specSteps: string[] = []

/** Has each test of the file start with no steps, on Jest's fake clock. */
export function startEachAfresh(): void {
  beforeEach(() => {
    specSteps.length = 0
    jest.useFakeTimers()
  })
  afterEach(() => {
    jest.useRealTimers()
  })
}

const nothing = async (): Promise<void> => {}

export const launch = (): object => ({
  ...jest.requireActual<object>('../rigs/launch'),
  launchCleared: nothing
})

export const login = (): object => ({
  ...jest.requireActual<object>('../rigs/login'),
  signInWithPassword: nothing
})

export const modals = (): object => ({
  ...jest.requireActual<object>('../rigs/modals'),
  dismissModals: nothing,
  dismissSurvey: nothing
})

export const navigation = (): object => ({
  ...jest.requireActual<object>('../rigs/navigation'),
  openAssets: nothing,
  openWalletList: nothing,
  goBack: nothing
})

export const sideMenu = (): object => ({
  ...jest.requireActual<object>('../rigs/sideMenu'),
  openSideMenu: nothing,
  openSettings: nothing
})

export const tap = (): object => ({
  ...jest.requireActual<object>('../rigs/tap'),
  tapFirm: async (
    _device: unknown,
    selector: { id?: string; text?: string }
  ) => {
    specSteps.push(`tap ${selector.id ?? selector.text ?? ''}`)
  }
})
