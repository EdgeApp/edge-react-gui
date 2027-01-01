import { beforeEach, describe, expect, it, jest } from '@jest/globals'

import { makeFakeControl } from '../../../test/fakeControl'
import { cliAnswer } from '../../../test/fakePeer'
import {
  makeScenePhone,
  runOnScenes,
  type SceneElement
} from '../../../test/fakeScenes'
import type * as Mocks from '../../../test/walletSpecMocks'
import spec from './statusCard.e2e'

/** The wallet that is open, and what became of its card. */
const mockApp = {
  wallet: '',
  dismissed: false,
  /** The dismissal is on the phone's disk. */
  saved: false,
  restarted: false,
  /** A short phone, which shows the card only once it is scrolled. */
  short: false,
  scrolled: false,
  fault: undefined as string | undefined
}

jest.mock('../../../rigs/launch', () =>
  jest.requireActual<typeof Mocks>('../../../test/walletSpecMocks').launch()
)
jest.mock('../../../rigs/login', () =>
  jest.requireActual<typeof Mocks>('../../../test/walletSpecMocks').login()
)
jest.mock('../../../rigs/modals', () =>
  jest.requireActual<typeof Mocks>('../../../test/walletSpecMocks').modals()
)
jest.mock('../../../rigs/navigation', () =>
  jest.requireActual<typeof Mocks>('../../../test/walletSpecMocks').navigation()
)
jest.mock('../../../rigs/walletMenu', () => ({
  openWallet: async (_: unknown, { name }: { name: string }) => {
    mockApp.wallet = name
    mockApp.scrolled = false
  }
}))
jest.mock('../../../rigs/savedAccounts', () => ({
  outlastSceneSave: async () => {
    mockApp.saved = mockApp.dismissed
  },
  relaunchPastSurvey: async () => {
    mockApp.restarted = true
    mockApp.dismissed =
      mockApp.fault !== 'forgets the dismissal' && mockApp.saved
  }
}))

const OWN = { _id: 'assetStatusCards2', _rev: '3-abc', data: { other: {} } }

async function run(own: object | undefined): Promise<
  Awaited<ReturnType<typeof runOnScenes>> & {
    writes: unknown[]
    restarts: string[]
  }
> {
  let stored: any = own
  // What the server's processes read when they last started:
  let served: any = own
  const writes: unknown[] = []
  const restarts: string[] = []
  const { fault } = mockApp
  const control = makeFakeControl({
    find: async () => (own == null ? [] : [own as never]),
    putDocs: async (_, docs) => {
      if (writes.length > 0 && fault?.includes('cards stay') === true) {
        throw new Error('not put back')
      }
      stored = docs[0]
      writes.push(docs[0])
      if (writes.length === 1 && fault === 'reply is lost') {
        throw new Error('no reply')
      }
    },
    removeDocs: async (_, ids) => {
      writes.push(ids)
    },
    createApiKey: async () => {
      if (fault?.includes('server stays down') === true)
        throw new Error('not ready')
      served = stored
      restarts.push('key made')
    },
    deleteApiKey: async () => {
      restarts.push('key gone')
    }
  })
  const draw = (): SceneElement[] => {
    const { wallet, dismissed, restarted, short, scrolled } = mockApp
    const textOf = (pluginId: string): string | undefined =>
      served?.data.edge?.[pluginId]?.[0].localeMessages.en_US
    // The cards of the server have not come since the restart:
    const hasNone = fault === 'has no cards after the restart' && restarted
    const text = hasNone ? undefined : textOf('bitcoin')
    const other = hasNone ? undefined : textOf('ethereum')
    const shows =
      fault !== 'draws no card' &&
      (!short || scrolled) &&
      text != null &&
      !dismissed &&
      (wallet === 'Card Bitcoin' || fault === 'draws it everywhere')
    return [
      { id: 'gearIcon' },
      ...(wallet === 'Card Ether' && other != null ? [{ text: other }] : []),
      ...(shows
        ? [
            { text },
            {
              id: 'edgeCardCloseButton',
              tap: () => {
                mockApp.dismissed = true
              }
            }
          ]
        : []),
      { text: 'Recent Transactions' }
    ]
  }
  const device = makeScenePhone(draw)
  const scroll = device.scrollUntilVisible.bind(device)
  device.scrollUntilVisible = async (...args) => {
    mockApp.scrolled = true
    return await scroll(...args)
  }
  const ended = await runOnScenes(spec.scenarios.shownAndDismissed, device, {
    stack: { control },
    cli: async ([command]: string[]) => {
      const answer =
        command === 'engine-config'
          ? { plugins: ['bitcoin', 'ethereum'] }
          : { walletId: 'wallet-1' }
      return { ...cliAnswer(answer), json: answer }
    }
  })
  return { ...ended, writes, restarts }
}

describe('the status card spec', () => {
  beforeEach(() => {
    Object.assign(mockApp, {
      wallet: '',
      dismissed: false,
      saved: false,
      restarted: false,
      short: false,
      scrolled: false,
      fault: undefined
    })
  })

  it('passes, and puts the server back as it was', async () => {
    const { error, reached, writes, restarts } = await run(OWN)
    expect(error).toBeUndefined()
    expect(reached).toEqual([
      'card-on-bitcoin',
      'own-card-on-ethereum',
      'stays-dismissed',
      'stays-dismissed-below'
    ])
    // Each app the server knows gets the card, and then its own cards again:
    expect(writes).toHaveLength(2)
    expect(Object.keys((writes[0] as { data: object }).data)).toEqual([
      'edge',
      'other'
    ])
    expect(writes[1]).toEqual({ _id: OWN._id, data: OWN.data })
    // Every process of the server read them both times:
    expect(restarts).toEqual(['key made', 'key gone'])
  })

  it('puts the cards back when the server does not come up again', async () => {
    mockApp.fault = 'server stays down'
    const { error, writes, restarts } = await run(OWN)
    expect(String(error)).toContain('not ready')
    expect(writes[1]).toEqual({ _id: OWN._id, data: OWN.data })
    // The key may have been stored before the restart that failed:
    expect(restarts).toEqual(['key gone'])
  })

  it('puts the cards back when the reply to their write is lost', async () => {
    mockApp.fault = 'reply is lost'
    const { error, writes, restarts } = await run(OWN)
    expect(String(error)).toContain('no reply')
    expect(writes[1]).toEqual({ _id: OWN._id, data: OWN.data })
    expect(restarts).toEqual(['key gone'])
  })

  it.each([
    ['cards stay', 'not put back'],
    ['server stays down, and the cards stay', 'not ready']
  ])('deletes the key though the %s', async (fault, message) => {
    mockApp.fault = fault
    const { error, restarts } = await run(OWN)
    expect(restarts.slice(-1)).toEqual(['key gone'])
    // The first thing that went wrong is what the run says:
    expect(String(error)).toContain(message)
  })

  it('fails on a card that came back under the foot of a short phone', async () => {
    Object.assign(mockApp, { fault: 'forgets the dismissal', short: true })
    const { error, reached } = await run(OWN)
    expect(String(error)).toContain('still Bitcoin status card')
    expect(reached.slice(-1)).toEqual(['stays-dismissed-below'])
  })

  it('takes its document away where the server had none', async () => {
    expect((await run(undefined)).writes.slice(-1)).toEqual([[OWN._id]])
  })

  it.each([
    ['draws no card', 'no Bitcoin status card'],
    ['draws it everywhere', 'still Bitcoin status card'],
    ['forgets the dismissal', 'still Bitcoin status card'],
    ['has no cards after the restart', 'no Ethereum status card']
  ])('fails when the app %s, and cleans up', async (fault, message) => {
    mockApp.fault = fault
    const { error, writes } = await run(OWN)
    expect(String(error)).toContain(message)
    expect(writes).toHaveLength(2)
  })
})
