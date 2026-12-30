import { beforeEach, describe, expect, it } from '@jest/globals'

import { DAPP_URL } from '../core/appLinks'
import type { EdgeE2eContext } from '../core/context'
import { BlockedError, CheckpointFailure } from '../core/result'
import { makeFakeClock } from '../test/fakeClock'
import {
  askForSignature,
  messageToSign,
  newPairingLink,
  PAGE_MS,
  requireDisconnected,
  requireSignedIn
} from './dapp'

const LINK = 'wc:topic@2?symKey=secret'
const ADDRESS = '0xAbCdef0000000000000000000000000000000001'

/** A part of the stand-in page: its label, and whether it is in the dialog. */
interface Part {
  innerText: string
  isInDialog: boolean
  scrollIntoView: () => void
  click: () => void
}

let pressed: string[]
let stored: Set<string>
let buttons: Part[]
let cells: Array<{ innerText: string }>
let page: Record<string, unknown>

/** Puts a button on the page, in the dialog or not. */
const button = (
  label: string,
  where: 'dialog' | 'page' = 'page',
  onPress = (): void => {}
): void => {
  buttons.push({
    innerText: ` ${label} `,
    isInDialog: where === 'dialog',
    scrollIntoView: () => {},
    click: () => {
      pressed.push(`${where} ${label}`)
      onPress()
    }
  })
}
const cell = (text: string): void => {
  cells.push({ innerText: text })
}

const clipboard = (): { writeText: (text: string) => Promise<void> } =>
  (page.navigator as any).clipboard

beforeEach(() => {
  pressed = []
  stored = new Set(['local', 'session', 'wc'])
  buttons = []
  cells = []
  page = {
    window: {},
    navigator: { clipboard: { writeText: async () => {} } },
    localStorage: { clear: () => stored.delete('local') },
    sessionStorage: { clear: () => stored.delete('session') },
    indexedDB: {
      databases: async () => [{ name: 'wc' }],
      deleteDatabase: (name: string) => stored.delete(name)
    },
    document: {
      cookie: '',
      querySelectorAll: (selector: string) =>
        selector === 'td'
          ? cells
          : buttons.filter(
              part => part.isInDialog || !selector.startsWith('[role=dialog]')
            )
    }
  }
})

interface Bench {
  ctx: EdgeE2eContext
  steps: string[]
  /** What each script was said to do. */
  scripts: Set<string>
  clock: ReturnType<typeof makeFakeClock>['clock']
}

/** Runs the rig's own scripts on the stand-in page, as the browser would. */
function bench(): Bench {
  const steps: string[] = []
  const scripts = new Set<string>()
  const { clock } = makeFakeClock()
  const ctx = {
    browser: {
      open: async (url: string) => {
        steps.push(`open ${url}`)
      },
      run: async (script: string, what: string) => {
        scripts.add(what)
        // eslint-disable-next-line @typescript-eslint/no-implied-eval, no-new-func
        return await new Function(
          ...Object.keys(page),
          `return (async () => { ${script} })()`
        )(...Object.values(page))
      },
      tapOn: async ({ text, placeholder }: Record<string, string>) => {
        steps.push(`tap ${text ?? placeholder}`)
      },
      inputText: async (text: string) => {
        steps.push(`type ${text}`)
      }
    }
  } as unknown as EdgeE2eContext
  return { ctx, steps, scripts, clock }
}

const tokenFor = (body: object): string =>
  ['{"alg":"ES256"}', JSON.stringify(body), 'signature']
    .map(part => Buffer.from(part).toString('base64url'))
    .join('.')

describe('newPairingLink', () => {
  it("forgets an earlier session, and answers what the page's copy button copies", async () => {
    const b = bench()
    button('Connect')
    button('Connect a Wallet', 'dialog')
    button('WalletConnect', 'dialog')
    let looks = 0
    button('Copy Link', 'dialog', () => {
      // The link comes a while after its button:
      if (++looks > 1)
        clipboard()
          .writeText(LINK)
          .catch(() => {})
    })
    expect(await newPairingLink(b.ctx, b.clock)).toBe(LINK)
    expect([...stored]).toEqual([])
    expect(pressed.slice(0, 3)).toEqual([
      'page Connect',
      'dialog Connect a Wallet',
      'dialog WalletConnect'
    ])
    expect(b.steps).toEqual([
      `open ${DAPP_URL}`,
      `open ${DAPP_URL}`,
      'tap All Wallets',
      'tap Search Wallet',
      'type WalletConnect'
    ])
    // What a failure of one would say, with nothing of the page's:
    expect([...b.scripts]).toEqual([
      "clear the dapp's storage",
      'press "Connect"',
      'press "Connect a Wallet"',
      'press "WalletConnect"',
      "copy the dapp's pairing link"
    ])
  })

  it('blocks on a page it does not know', async () => {
    const b = bench()
    await expect(newPairingLink(b.ctx, b.clock)).rejects.toThrow(
      new BlockedError('The dapp\'s page shows no "Connect" button')
    )
    expect(b.clock.now()).toBeGreaterThanOrEqual(PAGE_MS)
  })

  it('blocks when the page copies no link', async () => {
    const b = bench()
    button('Connect')
    for (const label of ['Connect a Wallet', 'WalletConnect', 'Copy Link'])
      button(label, 'dialog')
    await expect(newPairingLink(b.ctx, b.clock)).rejects.toThrow(
      new BlockedError("The dapp's page gave no WalletConnect link")
    )
  })
})

describe('askForSignature', () => {
  it("presses the dialog's button, not one of the page's", async () => {
    const b = bench()
    button('Sign in')
    button('Sign in', 'dialog')
    await askForSignature(b.ctx, b.clock)
    expect(pressed).toEqual(['dialog Sign in'])
  })
})

describe('messageToSign', () => {
  /** What the page says after a press that sends this and gets that answer. */
  const after = async (
    body: string | undefined,
    server: () => Promise<{ ok: boolean }>
  ): Promise<unknown> => {
    const b = bench()
    const window = page.window as any
    window.fetch = server
    buttons = []
    button('Sign in', 'dialog', () => {
      window.fetch('/', { body }).catch(() => {})
    })
    await askForSignature(b.ctx, b.clock)
    return await messageToSign(b.ctx)
  }

  /** As the dapp's page asks its server for the message. */
  const ASKS = JSON.stringify([{ address: ADDRESS, chainId: 84532 }])

  it('knows how the request for the message ended', async () => {
    expect(await after(ASKS, async () => ({ ok: true }))).toBe('answered')
    expect(await after(ASKS, async () => ({ ok: false }))).toBe('server error')
    const silent = async (): Promise<never> => await new Promise(() => {})
    expect(await after(ASKS, silent)).toBe('unanswered')
  })

  it('takes no other request for it', async () => {
    const others = [
      undefined,
      // Whether the wallet is signed in, a balance, the page's analytics, and
      // the signature:
      JSON.stringify([ADDRESS]),
      JSON.stringify({ method: 'eth_getBalance', params: [ADDRESS, 'latest'] }),
      JSON.stringify({ walletAddress: ADDRESS }),
      JSON.stringify([{ payload: { address: ADDRESS }, signature: '0x12' }])
    ]
    for (const body of others)
      expect(await after(body, async () => ({ ok: true }))).toBe('not sent')
    expect(await messageToSign(bench().ctx)).toBe('not sent')
  })

  it('keeps to a message that came, whatever a later request brings', async () => {
    const b = bench()
    const window = page.window as any
    let isUp = true
    window.fetch = async () => ({ ok: isUp })
    button('Sign in', 'dialog')
    await askForSignature(b.ctx, b.clock)
    await window.fetch('/', { body: ASKS })
    isUp = false
    await window.fetch('/', { body: ASKS })
    expect(await messageToSign(b.ctx)).toBe('answered')
  })
})

describe('requireSignedIn', () => {
  it("accepts a token for the wallet's address, in any case", async () => {
    const b = bench()
    cell('Token')
    // A `~` and a `?` here give the token both of base64url's own characters:
    cell(tokenFor({ sub: ADDRESS, note: '~~~???>>>' }))
    await requireSignedIn(b.ctx, ADDRESS.toLowerCase(), b.clock)
  })

  it('fails without a token, or with one for another address, naming neither', async () => {
    const none = bench()
    await expect(
      requireSignedIn(none.ctx, ADDRESS, none.clock)
    ).rejects.toThrow(
      new CheckpointFailure(
        'The dapp got no signature from the phone within 30 s'
      )
    )
    cell(tokenFor({ sub: '0x02' }))
    const other = bench()
    const error: unknown = await requireSignedIn(
      other.ctx,
      ADDRESS,
      other.clock
    ).catch((error: unknown) => error)
    expect(error).toBeInstanceOf(CheckpointFailure)
    expect(String(error)).not.toContain('0x')
  })
})

describe('a sign-in without a token to read', () => {
  const NOT_SENT = [
    CheckpointFailure,
    'The dapp got no signature from the phone within 30 s'
  ]
  const REFUSED = [CheckpointFailure, 'The dapp refused the signature']
  const SERVER = [BlockedError, "The dapp's server failed at the sign-in"]
  const NO_TOKEN = [
    BlockedError,
    'The dapp took the signature, but its page shows no sign-in token'
  ]
  const OLD = `jwt=${tokenFor({ sub: '0x02' })}`
  const NEW = `jwt=${tokenFor({ sub: ADDRESS })}`
  const SIGNED = '[{"payload":{},"signature":"0x12"}]'

  /** The error of `requireSignedIn` after a press that sends these requests. */
  const errorAfter = async (
    bodies: unknown[],
    server: () => Promise<{ ok: boolean }>
  ): Promise<unknown[]> => {
    const b = bench()
    const window = page.window as any
    const sent: unknown[] = []
    window.fetch = async (_url: string, options?: { body: unknown }) => {
      sent.push(options?.body)
      return await server()
    }
    ;(page.document as any).cookie = `theme=dark; ${OLD}`
    button('Sign in', 'dialog', () => {
      for (const body of bodies)
        window.fetch('/', body == null ? undefined : { body }).catch(() => {})
    })
    await askForSignature(b.ctx, b.clock)
    const error: any = await requireSignedIn(b.ctx, ADDRESS, b.clock).catch(
      (error: unknown) => error
    )
    // The page's requests still go out as they were:
    expect(sent).toEqual(bodies)
    return [error?.constructor, error?.message]
  }
  const answers = (status: number, cookie?: string) => async () => {
    if (cookie != null) (page.document as any).cookie = `theme=dark; ${cookie}`
    return { ok: status >= 200 && status < 300 }
  }

  it("is the app's failure when the phone never answered, or its signature was refused", async () => {
    // Other requests of the page's, which may fail, say nothing of it:
    expect(await errorAfter([undefined, '["0x01"]'], answers(500))).toEqual(
      NOT_SENT
    )
    buttons = []
    expect(await errorAfter([SIGNED], answers(200))).toEqual(REFUSED)
  })

  it("blocks when the dapp's server fails or does not answer", async () => {
    const away = async (): Promise<never> => {
      throw new Error('offline')
    }
    const silent = async (): Promise<never> => await new Promise(() => {})
    const refusals = [403, 404, 429, 500].map(status => answers(status))
    for (const server of [...refusals, away, silent]) {
      buttons = []
      expect(await errorAfter([SIGNED], server)).toEqual(SERVER)
    }
  })

  it('blocks when the signature was taken and the page shows no token', async () => {
    expect(await errorAfter([SIGNED], answers(200, NEW))).toEqual(NO_TOKEN)
  })
})

describe('requireDisconnected', () => {
  it('waits for the Connect button', async () => {
    const b = bench()
    await expect(requireDisconnected(b.ctx, b.clock)).rejects.toThrow(
      /still has the wallet/
    )
    button('Connect')
    await requireDisconnected(b.ctx, b.clock)
  })
})
