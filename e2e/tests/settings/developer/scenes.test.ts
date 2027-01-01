import { beforeEach, describe, expect, it, jest } from '@jest/globals'

import { cliAnswer } from '../../../test/fakePeer'
import {
  makeScenePhone,
  runOnScenes,
  type SceneElement
} from '../../../test/fakeScenes'
import type * as Mocks from '../../../test/walletSpecMocks'
import spec from './scenes.e2e'

const mockApp = {
  scene: 'settings' as 'settings' | 'themes' | 'debug',
  developer: false,
  theme: 'System',
  section: '',
  wallet: false,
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
jest.mock('../../../rigs/sideMenu', () =>
  jest.requireActual<typeof Mocks>('../../../test/walletSpecMocks').sideMenu()
)
jest.mock('../../../rigs/savedAccounts', () => ({
  relaunchPastSurvey: async () => {
    if (mockApp.fault === 'forgets the theme') mockApp.theme = 'System'
  }
}))

const INSIDE: Record<string, string> = {
  'Nodes & Servers': 'Active Servers',
  'Engine dataDump': '{ "walletType": "wallet:bitcoin" }',
  'Info/Activity Logs': 'Refresh'
}

function draw(): SceneElement[] {
  const { scene, developer, theme, section, wallet, fault } = mockApp
  switch (scene) {
    case 'settings':
      return [
        { id: 'chevronBack' },
        {
          text: 'Developer Mode',
          on: developer,
          tap: () => {
            mockApp.developer = !developer
          }
        },
        ...(developer
          ? [
              {
                text: 'Theme',
                value: theme,
                tap: () => {
                  mockApp.scene = 'themes'
                }
              },
              {
                text: 'Debug',
                tap: () => {
                  mockApp.scene = 'debug'
                }
              }
            ]
          : [])
      ]
    case 'themes':
      return ['Light', 'Dark', 'System'].map(text => ({
        // An iPhone's row, with its icon before its label:
        text: `, ${text}`,
        id: `radioListItem_${text.toLowerCase()}`,
        tap: () => {
          mockApp.scene = 'settings'
          if (fault !== 'ignores the choice') mockApp.theme = text
        }
      }))
    case 'debug':
      return Object.entries(INSIDE).flatMap(([header, inside]) => [
        ...(fault === `loses ${header}` && section === header && wallet
          ? []
          : [
              {
                text: header,
                tap: () => {
                  mockApp.section = section === header ? '' : header
                  mockApp.wallet = header === 'Info/Activity Logs'
                }
              }
            ]),
        ...(section !== header
          ? []
          : [
              ...(header === 'Info/Activity Logs' || fault === 'lists no wallet'
                ? []
                : [
                    {
                      text: 'Debug Bitcoin (BTC)',
                      tap: () => {
                        mockApp.wallet = true
                      }
                    }
                  ]),
              ...(wallet && fault !== `shuts ${header}`
                ? [{ text: inside }]
                : [])
            ])
      ])
  }
}

const run = async (): ReturnType<typeof runOnScenes> =>
  await runOnScenes(spec.scenarios.debugAndTheme, makeScenePhone(draw), {
    cli: async ([command]: string[]) => {
      const answer =
        command === 'engine-config'
          ? { plugins: ['bitcoin'] }
          : { walletId: 'wallet-1' }
      return { ...cliAnswer(answer), json: answer }
    }
  })

describe('the developer scenes spec', () => {
  beforeEach(() => {
    Object.assign(mockApp, {
      scene: 'settings',
      developer: false,
      theme: 'System',
      section: '',
      wallet: false,
      fault: undefined
    })
  })

  it('passes when the theme is kept and each section opens', async () => {
    const { error, reached } = await run()
    expect(error).toBeUndefined()
    expect(reached).toEqual([
      'light-theme',
      'light-after-restart',
      'debug-scene'
    ])
  })

  it.each([
    ['ignores the choice', 'The Theme row shows "System", not "Light"'],
    ['forgets the theme', 'The Theme row shows "System", not "Light"'],
    ['shuts Nodes & Servers', 'never showed "Active Servers"'],
    ['shuts Engine dataDump', 'never showed "wallet:bitcoin"'],
    ['shuts Info/Activity Logs', 'never showed "Refresh"']
  ])('fails when the app %s', async (fault, message) => {
    mockApp.fault = fault
    expect(String((await run()).error)).toContain(message)
  })

  it.each([
    ['loses Engine dataDump', 'the header "Engine dataDump"'],
    ['lists no wallet', 'the row of "Debug Bitcoin"']
  ])('quotes no dump when the app %s', async (fault, what) => {
    mockApp.fault = fault
    expect(String((await run()).error)).toBe(`Error: No tap reached ${what}`)
  })
})
