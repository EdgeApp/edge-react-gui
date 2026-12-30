import { describe, expect, it } from '@jest/globals'

import { makeScenarioBrowser } from './browser'
import type { EdgeDevice } from './device'
import { BlockedError } from './result'

const masonError = (code: string, message: string): Error =>
  Object.assign(new Error(message), { name: 'MasonError', code })

const KEY = 'wc:topic@2?symKey=secret'

/** A browser that records each step, and fails them all with `error`. */
function fake(error?: Error): { calls: unknown[]; device: EdgeDevice } {
  const calls: unknown[] = []
  const step = async (name: string, value: unknown): Promise<object> => {
    calls.push([name, value])
    if (error != null) throw error
    return { data: KEY }
  }
  const device = {
    command: step,
    openLink: async (value: unknown) => await step('openLink', value),
    inputText: async (value: unknown) => await step('inputText', value),
    takeScreenshot: async (value: unknown) =>
      await step('takeScreenshot', value)
  } as unknown as EdgeDevice
  return { calls, device }
}

const PAGE = 'https://dapp.example.test/auth?key=secret'

describe('makeScenarioBrowser', () => {
  it("sends each step as Mason's own command", async () => {
    const { calls, device } = fake()
    const browser = makeScenarioBrowser(device)
    await browser.open(PAGE)
    expect(await browser.run('return 1', 'count')).toBe(KEY)
    await browser.tapOn({ placeholder: 'Search' })
    await browser.inputText('WalletConnect')
    await browser.screenshot('page')
    expect(calls).toEqual([
      ['openLink', { link: PAGE }],
      ['evalBrowserScript', { script: 'return 1' }],
      ['tapOn', { placeholder: 'Search' }],
      ['inputText', { text: 'WalletConnect' }],
      ['takeScreenshot', { path: 'page.png' }]
    ])
  })

  it('blocks on a step the page does not take, quoting no key', async () => {
    const { device } = fake(masonError('COMMAND_FAILED', `failed: ${KEY}`))
    const browser = makeScenarioBrowser(device)
    const steps: Array<[() => Promise<unknown>, string]> = [
      [
        async () => {
          await browser.open(PAGE)
        },
        'open dapp.example.test'
      ],
      [async () => await browser.run(KEY, 'copy the link'), 'copy the link'],
      [
        async () => {
          await browser.tapOn({ text: 'All' })
        },
        'tap "All"'
      ],
      [
        async () => {
          await browser.tapOn({ id: 'go' })
        },
        'tap "go"'
      ],
      [
        async () => {
          await browser.tapOn({ placeholder: 'Find' })
        },
        'tap "Find"'
      ],
      [
        async () => {
          await browser.tapOn({ index: '1' })
        },
        'tap "an element"'
      ],
      [
        async () => {
          await browser.inputText(KEY)
        },
        'type a text'
      ],
      [
        async () => {
          await browser.screenshot('page')
        },
        'take a screenshot'
      ]
    ]
    for (const [step, what] of steps) {
      const error: unknown = await step().catch((error: unknown) => error)
      expect(error).toBeInstanceOf(BlockedError)
      expect((error as Error).message).toBe(`The browser could not ${what}`)
    }
  })

  it("passes on any error that is not the page's", async () => {
    const lost = masonError('LEASE_EXPIRED', 'over')
    const browser = makeScenarioBrowser(fake(lost).device)
    await expect(browser.run('return 1', 'count')).rejects.toBe(lost)
  })
})
