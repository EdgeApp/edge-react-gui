import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { type Disklet, makeMemoryDisklet } from 'disklet'

import {
  type LogOutput,
  LogsClockError,
  type logsUri,
  sendLogs
} from '../../actions/LogActions'
import type * as ConfigModule from '../../config'
import { lstrings } from '../../locales/strings'
import {
  type FakeServerConfig,
  setFakeServerConfig
} from '../../util/fake/fakeE2eStack'

/** The parts of a freshly loaded LogActions these tests use. */
interface LogActionsModule {
  logsUri: typeof logsUri
  sendLogs: typeof sendLogs
}

// `makeReactNativeDisklet()` is where `loadE2eStack()` reads the saved stack.
// Each launch below points it at its own disklet:
let mockCaseDisklet: Disklet | undefined
jest.mock('disklet', () => {
  const actual = jest.requireActual<{ makeMemoryDisklet: () => Disklet }>(
    'disklet'
  )
  return {
    ...actual,
    makeReactNativeDisklet: () => mockCaseDisklet ?? actual.makeMemoryDisklet()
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
 * A new launch: `config`, the stack cache and LogActions loaded fresh, with
 * the app's documents in `disklet`.
 */
function launch(
  disklet: Disklet,
  flags: FakeServerConfig = {}
): LogActionsModule {
  let out: LogActionsModule | undefined
  jest.isolateModules(() => {
    mockCaseDisklet = disklet
    const config: typeof ConfigModule = require('../../config')
    setFakeServerConfig(config.CONFIG, flags)
    out = require('../../actions/LogActions')
  })
  if (out == null) throw new Error('no modules')
  return out
}

describe('the log upload address', () => {
  const realFetch = global.fetch
  afterEach(() => {
    global.fetch = realFetch
    mockCaseDisklet = undefined
  })
  const PRODUCTION = 'https://logs1.edge.app/v1/log/'
  const P07 = 'https://logs.p07.edgetest.co/v1/log/'

  const stackDisklet = async (): Promise<Disklet> => {
    const disklet = makeMemoryDisklet()
    await disklet.setText('e2eStack.json', '{"name":"p07"}')
    return disklet
  }

  it('is production off a stack', async () => {
    const actions = launch(makeMemoryDisklet(), { ENABLE_E2E_STACKS: true })
    expect(await actions.logsUri()).toBe(PRODUCTION)
  })

  it('is production without the flag, even with a saved stack', async () => {
    const actions = launch(await stackDisklet())
    expect(await actions.logsUri()).toBe(PRODUCTION)
  })

  it("is the stack's logs server on a stack, and the upload goes there", async () => {
    const actions = launch(await stackDisklet(), { ENABLE_E2E_STACKS: true })
    expect(await actions.logsUri()).toBe(P07)
    mockFetch(200, '')
    await actions.sendLogs(makeLog(), false)
    expect(global.fetch).toHaveBeenCalledWith(
      P07,
      expect.objectContaining({ method: 'PUT' })
    )
  })

  it('names the address in a refusal', async () => {
    const actions = launch(await stackDisklet(), { ENABLE_E2E_STACKS: true })
    mockFetch(500, 'oops')
    const error = await actions
      .sendLogs(makeLog(), false)
      .catch((error: unknown) => error)
    expect((error as Error).message).toBe(`${P07} returned status 500`)
  })

  it('is production again once the stack is cleared and the app restarts', async () => {
    const disklet = await stackDisklet()
    const onStack = launch(disklet, { ENABLE_E2E_STACKS: true })
    expect(await onStack.logsUri()).toBe(P07)
    await disklet.delete('e2eStack.json')
    const cleared = launch(disklet, { ENABLE_E2E_STACKS: true })
    expect(await cleared.logsUri()).toBe(PRODUCTION)
    mockFetch(200, '')
    await cleared.sendLogs(makeLog(), false)
    expect(global.fetch).toHaveBeenCalledWith(
      PRODUCTION,
      expect.objectContaining({ method: 'PUT' })
    )
  })
})
