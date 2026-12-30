import {
  type EdgeDevice,
  type ElementSelector,
  isCommandFailure
} from './device'
import { BlockedError } from './result'

/** What finds an element of a web page: a phone's selectors, or its placeholder. */
export type BrowserSelector = ElementSelector & { placeholder?: string }

/**
 * A shared Mason browser, for a page the app works with, such as a dapp. The
 * page is a third party's, so a step it does not take blocks the run, naming
 * the step alone: a script's text and answer, and what is typed, may hold a
 * key, and are never quoted or logged.
 */
export interface ScenarioBrowser {
  open: (url: string) => Promise<void>
  /**
   * Runs a script in the page, as a function's body, and answers what it
   * returns. `what` names the step for a failure, as in "could not <what>", and
   * holds nothing of the page's.
   */
  run: (script: string, what: string) => Promise<unknown>
  tapOn: (selector: BrowserSelector) => Promise<void>
  inputText: (text: string) => Promise<void>
  /** Saves the page as `<runDir>/<name>.png`. */
  screenshot: (name: string) => Promise<void>
}

export function makeScenarioBrowser(device: EdgeDevice): ScenarioBrowser {
  const step = async <T>(what: string, send: () => Promise<T>): Promise<T> => {
    try {
      return await send()
    } catch (error: unknown) {
      if (!isCommandFailure(error)) throw error
      throw new BlockedError(`The browser could not ${what}`)
    }
  }
  return {
    async open(url) {
      await step(
        `open ${new URL(url).hostname}`,
        async () => await device.openLink({ link: url })
      )
    },
    async run(script, what) {
      const { data } = await step(
        what,
        async () => await device.command('evalBrowserScript', { script })
      )
      return data
    },
    async tapOn(selector) {
      const { text, id, placeholder } = selector
      await step(
        `tap ${JSON.stringify(text ?? id ?? placeholder ?? 'an element')}`,
        async () => await device.command('tapOn', selector)
      )
    },
    async inputText(text) {
      await step('type a text', async () => await device.inputText({ text }))
    },
    async screenshot(name) {
      await step(
        'take a screenshot',
        async () => await device.takeScreenshot({ path: `${name}.png` })
      )
    }
  }
}
