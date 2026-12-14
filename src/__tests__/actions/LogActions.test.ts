import { afterEach, describe, expect, it, jest } from '@jest/globals'
import type { Disklet } from 'disklet'

import {
  type LogOutput,
  LogsClockError,
  type logsUri,
  sendLogs
} from '../../actions/LogActions'
import type * as ConfigModule from '../../config'
import { lstrings } from '../../locales/strings'
import type * as E2eStackModule from '../../util/e2eStack'
import { E2E_STACK_FILE } from '../../util/e2eStack'
import {
  type FakeServerConfig,
  makeStackDisklet,
  P07_ALL_SERVERS,
  setFakeServerConfig
} from '../../util/fake/fakeE2eStack'

/** The parts of a freshly loaded LogActions these tests use. */
interface LogActionsModule {
  logsUri: typeof logsUri
  sendLogs: typeof sendLogs
}

// Modules that make a disklet as they load (`ExchangeRateActions`) get an
// empty one, and so does a `loadE2eStack()` given none, as in the `sendLogs`
// cases when config.json enables stacks. Each launch below reads the stack
// from its own disklet instead:
jest.mock('disklet', () => {
  const actual = jest.requireActual<{ makeMemoryDisklet: () => Disklet }>(
    'disklet'
  )
  return {
    ...actual,
    makeReactNativeDisklet: () => actual.makeMemoryDisklet()
  }
})

const makeLog = (): LogOutput => ({
  isoDate: '2026-10-09T12:00:00.000Z',
  uniqueId: 'abc123_info',
  userMessage: '',
  deviceInfo: 'test device',
  appVersion: '0.0.0',
  OS: 'test',
  accounts: [],
  data: ''
})

const mockFetch = (status: number, body: string): void => {
  const response = {
    ok: status >= 200 && status < 300,
    status,
    text: async () => body
  }
  global.fetch = jest.fn(async () => response) as unknown as typeof fetch
}

describe('sendLogs', () => {
  const realFetch = global.fetch
  afterEach(() => {
    global.fetch = realFetch
  })

  it('resolves when the logs server accepts the upload', async () => {
    mockFetch(200, '')
    await expect(sendLogs(makeLog(), false)).resolves.toBeUndefined()
  })

  it('names the device clock when the server says the time is out of sync', async () => {
    mockFetch(400, 'Time Out of Sync')
    const error = await sendLogs(makeLog(), false).catch(
      (error: unknown) => error
    )
    expect(error).toBeInstanceOf(LogsClockError)
    expect((error as Error).message).toBe(
      lstrings.settings_modal_send_logs_clock_error
    )
  })

  it('keeps the status code for any other refusal', async () => {
    mockFetch(400, 'Missing Request fields.')
    const error = await sendLogs(makeLog(), false).catch(
      (error: unknown) => error
    )
    expect(error).not.toBeInstanceOf(LogsClockError)
    expect((error as Error).message).toContain('returned status 400')
  })
})

/**
 * A new launch: `config`, the stack cache and LogActions loaded fresh, and
 * the saved stack read from the app's documents in `disklet`, as the app
 * reads it at launch. Each launch keeps the stack it read, whatever the
 * documents hold later.
 */
async function launch(
  disklet: Disklet,
  flags: FakeServerConfig = {}
): Promise<LogActionsModule> {
  let out: LogActionsModule | undefined
  let e2eStack: typeof E2eStackModule | undefined
  jest.isolateModules(() => {
    const config: typeof ConfigModule = require('../../config')
    setFakeServerConfig(config.CONFIG, flags)
    e2eStack = require('../../util/e2eStack')
    out = require('../../actions/LogActions')
  })
  if (out == null || e2eStack == null) throw new Error('no modules')
  await e2eStack.loadE2eStack(disklet)
  return out
}

describe('the log upload address', () => {
  const realFetch = global.fetch
  afterEach(() => {
    global.fetch = realFetch
  })
  const PRODUCTION = 'https://logs1.edge.app/v1/log/'
  const P07 = `${P07_ALL_SERVERS.logsServer}/v1/log/`
  const P07_FILE = '{"name":"p07"}'

  it('is production off a stack', async () => {
    const actions = await launch(await makeStackDisklet(), {
      ENABLE_E2E_STACKS: true
    })
    expect(await actions.logsUri()).toBe(PRODUCTION)
  })

  it('is production without the flag, even with a saved stack', async () => {
    const actions = await launch(await makeStackDisklet(P07_FILE))
    expect(await actions.logsUri()).toBe(PRODUCTION)
  })

  it("is the stack's logs server on a stack, and the upload goes there", async () => {
    const actions = await launch(await makeStackDisklet(P07_FILE), {
      ENABLE_E2E_STACKS: true
    })
    expect(await actions.logsUri()).toBe(P07)
    mockFetch(200, '')
    await actions.sendLogs(makeLog(), false)
    expect(global.fetch).toHaveBeenCalledWith(
      P07,
      expect.objectContaining({ method: 'PUT' })
    )
  })

  it('names the address in a refusal', async () => {
    const actions = await launch(await makeStackDisklet(P07_FILE), {
      ENABLE_E2E_STACKS: true
    })
    mockFetch(500, 'oops')
    const error = await actions
      .sendLogs(makeLog(), false)
      .catch((error: unknown) => error)
    expect((error as Error).message).toBe(`${P07} returned status 500`)
  })

  it('logs the address when the upload cannot reach it', async () => {
    const actions = await launch(await makeStackDisklet(P07_FILE), {
      ENABLE_E2E_STACKS: true
    })
    const failure = new TypeError('Network request failed')
    global.fetch = jest.fn(async () => {
      throw failure
    }) as unknown as typeof fetch
    const log = jest.spyOn(console, 'log').mockImplementation(() => {})
    try {
      await expect(actions.sendLogs(makeLog(), false)).rejects.toBe(failure)
      expect(log).toHaveBeenCalledWith(
        '====== SENDING LOGS FAILURE ======',
        P07,
        failure
      )
    } finally {
      log.mockRestore()
    }
  })

  it('is production again once the stack is cleared and the app restarts', async () => {
    const disklet = await makeStackDisklet(P07_FILE)
    const onStack = await launch(disklet, { ENABLE_E2E_STACKS: true })
    await disklet.delete(E2E_STACK_FILE)
    const cleared = await launch(disklet, { ENABLE_E2E_STACKS: true })
    // The running app keeps the stack it launched with:
    expect(await onStack.logsUri()).toBe(P07)
    expect(await cleared.logsUri()).toBe(PRODUCTION)
    mockFetch(200, '')
    await cleared.sendLogs(makeLog(), false)
    expect(global.fetch).toHaveBeenCalledWith(
      PRODUCTION,
      expect.objectContaining({ method: 'PUT' })
    )
  })
})
