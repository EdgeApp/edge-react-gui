import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'

import { callCli, type CliOptions } from '../../../core/cliCalls'
import type { CheckpointOptions, EdgeE2eContext } from '../../../core/context'
import type { ControlClient } from '../../../core/control'
import type { HierarchyNode } from '../../../core/device'
import { CheckpointFailure } from '../../../core/result'
import { PROCAPTCHA_REFUSAL, widgetText } from '../../../rigs/captcha'
import {
  CHALLENGE_TITLE,
  CHALLENGE_TITLE_SELECTOR
} from '../../../rigs/challengeModal'
import { WELCOME_TEXT } from '../../../rigs/launch'
import { SIGN_IN_TEXT } from '../../../rigs/login'
import { captchaFixture } from '../../../test/captchaFixture'
import { makeFakeCli } from '../../../test/fakeCli'
import { contextOf } from '../../../test/fakeContext'
import { fakeServerLog, makeFakeControl } from '../../../test/fakeControl'
import { hide, makeFakeDevice, show } from '../../../test/fakeDevice'
import { settingsFixture } from '../../../test/settingsFixture'
import { settle } from '../../../test/settle'
import spec from './procaptcha.e2e'

beforeEach(() => {
  jest.useFakeTimers()
})
afterEach(() => {
  jest.useRealTimers()
})

const LABEL = widgetText('procaptcha')
const CHECKBOX = { x: 192, y: 253, width: 30, height: 30 }
const ON_CHECKBOX = '207, 268'
const ABOVE_TITLE = '120, 80'
/** What the challenge's modal shows, and what a refusal adds. */
const MODAL = [CHALLENGE_TITLE, CHALLENGE_TITLE_SELECTOR, LABEL]
const SPIN_MS = 1000
const READ_MS = 100

/** A document, as the stack's control client answers one. */
type CouchDoc = Awaited<ReturnType<ControlClient['find']>>[number]

interface Fault {
  /** The second attempt meets the first challenge again. */
  sameChallenge?: boolean
  /** The login server gets an answer to this challenge, with this status. */
  answered?: { id: string; status: number }
  /** What the login server holds after the scenario; the same by default. */
  loginsAfter?: object[]
  /** The refused username is taken. */
  taken?: boolean
}

interface Run {
  /** What ended the scenario, if it failed. */
  error: unknown
  checkpoints: string[]
  logs: string[]
}

/** Runs `fails` on a phone whose Procaptcha always refuses the user. */
async function run(fault: Fault = {}): Promise<Run> {
  const logs: string[] = []
  const checkpoints: string[] = []
  const LOGINS: object[] = [{ _id: 'bbb' }, { _id: 'aaa' }]

  let serverLog = ''
  const serve = (method: string, id: string, status: number): void => {
    serverLog += `2026-12-22T14:00:00.000Z 203.0.113.7 ${method} /captcha/${id} ${status} 12ms\n`
  }
  let challenge = ''
  let spinsUntil = 0
  const openModal = (screen: string[], id: string): void => {
    challenge = id
    serve('GET', id, 200)
    show(...MODAL)(screen)
  }

  const device = makeFakeDevice({
    screen: [
      WELCOME_TEXT,
      SIGN_IN_TEXT,
      'Create account',
      'undefined.clearIcon',
      'undefined.textInput'
    ],
    boundsOf: {
      [CHALLENGE_TITLE]: { x: 20, y: 160, width: 200, height: 30 },
      // The label beside the checkbox, listed first and with the same text:
      [LABEL]: { x: 243, y: 247, width: 50, height: 42 }
    },
    tapMoves: {
      'Create account': screen => {
        openModal(screen, 'AAA')
      },
      [ON_CHECKBOX]: screen => {
        if (!screen.includes(LABEL)) return
        spinsUntil = Date.now() + SPIN_MS
        if (!screen.includes(PROCAPTCHA_REFUSAL))
          screen.push(PROCAPTCHA_REFUSAL)
        const { answered } = fault
        if (answered?.id === challenge) {
          serve('POST', challenge, answered.status)
        }
      },
      [ABOVE_TITLE]: screen => {
        hide(...MODAL, PROCAPTCHA_REFUSAL)(screen)
        show('Incorrect solution')(screen)
      }
    }
  })
  // A name typed on the username scene raises the next challenge:
  const inputText = device.inputText.bind(device)
  device.inputText = async (...args) => {
    const done = await inputText(...args)
    openModal(device.screen, fault.sameChallenge === true ? 'AAA' : 'BBB')
    return done
  }
  // The checkbox gives way to a spinner while the widget works:
  const { hierarchy } = device
  device.hierarchy = async () => {
    // A read takes time, or each wait would step the clock by single ms:
    await new Promise(resolve => setTimeout(resolve, READ_MS))
    const tree = await hierarchy()
    const checkbox: HierarchyNode[] =
      device.screen.includes(LABEL) && Date.now() >= spinsUntil
        ? [{ type: 'CheckBox', text: LABEL, bounds: CHECKBOX }]
        : []
    return { ...tree, children: [...(tree.children ?? []), ...checkbox] }
  }

  const modes = captchaFixture()
  let settings: CouchDoc = { ...settingsFixture(), ...modes.off }
  let finds = 0
  const control = makeFakeControl({
    find: async db => {
      if (db === 'login-settings') return [settings]
      // A reply may lack its documents' ids, on purpose:
      return (
        ++finds === 1 ? LOGINS : fault.loginsAfter ?? LOGINS
      ) as CouchDoc[]
    },
    putDocs: async (_, [doc]) => {
      settings = doc
    },
    captcha: async mode => {
      settings = { ...settings, ...modes[mode] }
    },
    serverLog: fakeServerLog(() => serverLog)
  })
  const { cli } = makeFakeCli({
    'username-available': { available: fault.taken !== true }
  })
  const ctx = {
    ...contextOf(device, logs),
    stack: { name: 'e2e-stack', hosts: {}, control },
    newCredentials: () => ({ username: 'bob', password: 'pw', pin: '3690' }),
    cli: async (args: string[], opts: CliOptions = {}) =>
      await callCli(cli, args, opts, () => {}),
    checkpoint: async (id: string, opts: CheckpointOptions) => {
      checkpoints.push(id)
      for (const { absent, ...selector } of opts.expect ?? []) {
        if (absent === true) await device.assertNotVisible(selector)
        else await device.assertVisible(selector)
      }
    }
  } as unknown as EdgeE2eContext

  const error = await settle(
    spec.scenarios
      .fails(ctx)
      .then(() => undefined)
      .catch((error: unknown) => error)
  )
  return { error, checkpoints, logs }
}

const CHECKPOINTS = [
  'widget',
  'failed',
  'failed-again',
  'second-challenge',
  'refused'
]

describe("the Procaptcha spec's refusal", () => {
  it('passes when two challenges are refused and nobody signed up', async () => {
    const { error, checkpoints, logs } = await run()
    expect(error).toBeUndefined()
    expect(checkpoints).toEqual(CHECKPOINTS)
    expect(logs).toContain(
      'challenges: [{"loads":1,"refusals":[],"answers":[]},{"loads":1,"refusals":[],"answers":[]}]'
    )
    // The first refusal stays on screen, so only this shows the second tap:
    expect(logs).toContain('the refused widget took tap 1')
    expect(logs).toContain('login-logins: the same 2 accounts')
  })

  it.each<[string, Fault, string]>([
    [
      'the second attempt meets the same challenge',
      { sameChallenge: true },
      'The second attempt met no new challenge'
    ],
    [
      'the second challenge is answered',
      { answered: { id: 'BBB', status: 400 } },
      'The login server got an answer to a refused challenge'
    ],
    [
      'another account takes the place of one, though as many are left',
      { loginsAfter: [{ _id: 'aaa' }, { _id: 'ccc' }] },
      'login-logins held 2 accounts and now holds 2, not the same ones'
    ],
    [
      'an account is added',
      { loginsAfter: [{ _id: 'aaa' }, { _id: 'bbb' }, { _id: 'ccc' }] },
      'login-logins held 2 accounts and now holds 3, not the same ones'
    ],
    [
      'the username is taken',
      { taken: true },
      'An account holds the refused username'
    ]
  ])('fails when %s', async (_, fault, message) => {
    const { error, checkpoints } = await run(fault)
    expect(error).toEqual(new CheckpointFailure(message))
    expect(checkpoints).toEqual(CHECKPOINTS)
  })

  it('fails at once when the first challenge is passed', async () => {
    const { error, checkpoints } = await run({
      answered: { id: 'AAA', status: 200 }
    })
    expect(error).toEqual(
      new CheckpointFailure(
        'The login server got an answer to the open challenge: 200'
      )
    )
    expect(checkpoints).toEqual(CHECKPOINTS.slice(0, 2))
  })

  it('never compares accounts by a reply that lacks their ids', async () => {
    const { error } = await run({ loginsAfter: [{}, {}] })
    expect(String(error)).toBe(
      'TypeError: Expected a string, got undefined at [0]._id'
    )
  })
})

describe("the Procaptcha spec's widget golden", () => {
  /** How long Prosopo's widget shows its spinner in place of the checkbox. */
  const LOAD_MS = 3000

  /**
   * Runs `passes` up to its `widget` checkpoint, on a phone whose widget
   * lists its label at once and its checkbox only once it has loaded, and
   * answers whether the widget had loaded when the checkpoint was taken.
   */
  async function widgetAt(): Promise<boolean> {
    let openedAt = Infinity
    const device = makeFakeDevice({
      screen: [
        WELCOME_TEXT,
        SIGN_IN_TEXT,
        'Create account',
        'undefined.clearIcon',
        'undefined.textInput'
      ],
      boundsOf: {
        [CHALLENGE_TITLE]: { x: 20, y: 160, width: 200, height: 30 },
        [LABEL]: { x: 243, y: 247, width: 50, height: 42 }
      },
      tapMoves: {
        'Create account': screen => {
          openedAt = Date.now()
          show(...MODAL)(screen)
        }
      }
    })
    const isLoaded = (): boolean => Date.now() - openedAt >= LOAD_MS
    const { hierarchy } = device
    device.hierarchy = async () => {
      await new Promise(resolve => setTimeout(resolve, READ_MS))
      const tree = await hierarchy()
      // The label is listed from the first read, the checkbox once loaded:
      const page: HierarchyNode = {
        type: 'WebView',
        bounds: { x: 18, y: 214, width: 357, height: 319 },
        children: [
          { text: 'form', bounds: { x: 38, y: 234, width: 317, height: 162 } },
          ...(isLoaded()
            ? [{ type: 'CheckBox', text: LABEL, bounds: CHECKBOX }]
            : [])
        ]
      }
      return { ...tree, children: [...(tree.children ?? []), page] }
    }

    const modes = captchaFixture()
    let settings: CouchDoc = { ...settingsFixture(), ...modes.off }
    const control = makeFakeControl({
      find: async db => (db === 'login-settings' ? [settings] : []),
      putDocs: async (_, [doc]) => {
        settings = doc
      },
      captcha: async mode => {
        settings = { ...settings, ...modes[mode] }
      },
      serverLog: fakeServerLog(() => '')
    })
    let loaded: boolean | undefined
    const ctx = {
      ...contextOf(device),
      stack: { name: 'e2e-stack', hosts: {}, control },
      newCredentials: () => ({ username: 'bob', password: 'pw', pin: '3690' }),
      checkpoint: async (id: string) => {
        if (id !== 'widget') return
        // The capture is taken here; the rest of the scenario is not tested:
        loaded = isLoaded()
        throw new Error('widget taken')
      }
    } as unknown as EdgeE2eContext

    const error = await settle(
      spec.scenarios
        .passes(ctx)
        .then(() => undefined)
        .catch((error: unknown) => error)
    )
    expect(error).toEqual(new Error('widget taken'))
    if (loaded == null) throw new Error('No widget checkpoint')
    return loaded
  }

  it('waits for the loaded checkbox, not the label of a loading widget', async () => {
    expect(await widgetAt()).toBe(true)
  })
})
