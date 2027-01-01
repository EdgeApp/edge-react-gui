import { beforeEach, describe, expect, it } from '@jest/globals'

import {
  type Account,
  type AccountDevice,
  Accounts
} from '../../../../scripts/cliStack/accounts'
import { type CliAnswer, SYNC_MS } from '../../../../scripts/cliStack/checks'
import { mustSucceed } from '../../../../scripts/cliStack/device'
import { Secrets } from '../../../../scripts/cliStack/secrets'

interface Login {
  loginId: string
  username?: string
  password: string
  pin: string
  otpKey?: string
}

interface Fault {
  code: string
  exit: number
  reason?: string
}

/** What the login server has, by login id. */
let servers: Map<string, Login>
let faults: Record<string, Fault>
let accounts: Accounts
let devices: FakeDevice[]
/** What `Accounts` waits by: a sleep only moves it on. */
let clock: number
let slept: () => void

const loginKeyOf = (loginId: string): string => `login-key-of-${loginId}`

/** A device in memory, which lets nobody in without the right credential. */
class FakeDevice implements AccountDevice {
  readonly calls: string[] = []
  stopped = false
  /** Creations that are still under way in the engine. */
  underWay: Array<() => void> = []
  /** Set to lose the answer of the next creation, which then goes on. */
  losesCreation = false
  private session?: string
  private readonly localUsers: Array<{ loginId: string; username?: string }> =
    []

  constructor(readonly name: string) {
    devices.push(this)
  }

  run: AccountDevice['run'] = async (args, { env = {} } = {}) => {
    const [command] = args
    this.calls.push(command)
    const answer = (more: Partial<CliAnswer>): CliAnswer => ({
      command,
      code: 0,
      stdout: '',
      stderr: '',
      seconds: 0,
      ...more
    })
    const refuse = ({ code, exit, reason }: Fault): CliAnswer =>
      answer({
        code: exit,
        stderr: JSON.stringify({
          error: { code, message: 'refused', status: 400, details: { reason } }
        })
      })
    const fault = faults[command]
    if (fault != null) return refuse(fault)

    const flag = (name: string): string | undefined =>
      args.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3)
    const byName = (name?: string): Login | undefined =>
      [...servers.values()].find(
        ({ username }) => name != null && username === name
      )
    const signIn = (login: Login): CliAnswer => {
      this.session = login.loginId
      return answer({ json: { rootLoginId: login.loginId } })
    }
    const signInIf = (
      login: Login | undefined,
      isRight: (login: Login) => boolean
    ): CliAnswer => {
      if (login == null) return refuse({ code: 'USERNAME_ERROR', exit: 5 })
      if (!isRight(login)) return refuse({ code: 'PASSWORD_ERROR', exit: 3 })
      return signIn(login)
    }

    if (command === 'create-account') {
      const login: Login = {
        loginId: `id-${servers.size + this.underWay.length + 1}`,
        username: flag('username'),
        password: env.EDGE_CLI_NEW_PASSWORD,
        pin: env.EDGE_CLI_NEW_PIN
      }
      const create = (): void => {
        servers.set(login.loginId, login)
        const { loginId, username } = login
        this.localUsers.push({ loginId, username })
      }
      if (this.losesCreation) {
        this.underWay.push(create)
        return answer({ code: -1, killed: true })
      }
      create()
      return signIn(login)
    }
    if (command === 'username-available') {
      const available = byName(flag('username')) == null
      return answer({ json: { username: flag('username'), available } })
    }
    if (command === 'local-users') {
      return answer({ json: { localUsers: this.localUsers } })
    }
    if (command === 'login-with-password') {
      const login = byName(flag('username'))
      if (login?.otpKey !== env.EDGE_CLI_OTP_KEY) {
        return refuse({ code: 'OTP_REQUIRED', exit: 3, reason: 'otp' })
      }
      return signInIf(login, it => it.password === env.EDGE_CLI_PASSWORD)
    }
    const known = servers.get(flag('username-or-login-id') ?? '')
    if (command === 'login-with-key') {
      return signInIf(
        known,
        it => loginKeyOf(it.loginId) === env.EDGE_CLI_LOGIN_KEY
      )
    }
    if (command === 'login-with-pin') {
      return signInIf(known, it => it.pin === env.EDGE_CLI_PIN)
    }

    const { session } = this
    if (session == null) return refuse({ code: 'USAGE', exit: 2 })
    switch (command) {
      case 'account-info':
        return answer({ json: { rootLoginId: session } })
      case 'get-login-key':
        return answer({ json: { loginKey: loginKeyOf(session) } })
      case 'all-keys':
        return answer({ json: { allKeys: [{ id: 'repo' }, { id: 'wallet' }] } })
      case 'delete-remote-account':
        servers.delete(session)
        this.session = undefined
        return answer({})
      case 'logout':
        this.session = undefined
        return answer({})
      case 'get-raw-private-key':
        return answer({})
      default:
        throw new Error(`No such command here: ${command}`)
    }
  }

  ok: AccountDevice['ok'] = async (args, opts) =>
    mustSucceed(await this.run(args, opts))

  read: AccountDevice['read'] = async (args, asAnswer, opts) =>
    asAnswer((await this.ok(args, opts)).json)

  stopEngine: AccountDevice['stopEngine'] = async ({ drain } = {}) => {
    if (drain === true) for (const finish of this.underWay) finish()
    this.underWay = []
  }

  done: AccountDevice['done'] = async () => {
    await this.stopEngine()
    this.stopped = true
  }
}

const cleanUp = async (): Promise<string[]> =>
  await accounts.cleanUp(devices, [])

const signIns = (device: FakeDevice): string[] =>
  device.calls.filter(call => call.startsWith('login-with'))

/** An account on the servers by another name, or with other credentials. */
const change = (account: Account, login: Partial<Login>): void => {
  Object.assign(servers.get(account.loginId ?? '') ?? {}, login)
}

beforeEach(() => {
  servers = new Map()
  faults = {}
  devices = []
  let names = 0
  clock = 0
  slept = () => {}
  accounts = new Accounts({
    secrets: new Secrets(),
    makeName: () => `name-${++names}`,
    sleep: async ms => {
      clock += ms
      slept()
    },
    now: () => clock
  })
})

describe('make', () => {
  it('records an account before the call', async () => {
    faults = { 'create-account': { code: 'NETWORK_ERROR', exit: 6 } }
    await expect(accounts.make(new FakeDevice('one'))).rejects.toThrow(
      'NETWORK_ERROR'
    )
    expect(accounts.all).toMatchObject([{ username: 'name-1', deleted: false }])
  })

  it('reads the login key of one without a username', async () => {
    const device = new FakeDevice('one')
    const account = await accounts.make(device, { light: true })
    expect(account.username).toBeUndefined()
    expect(account.label).toBe('name-1 (no username)')
    expect(account.loginKey).toBe(loginKeyOf(account.loginId ?? ''))
  })
})

describe('signIn', () => {
  const refuse = (reason: string): void => {
    faults = {
      'login-with-password': { code: 'OTP_REQUIRED', exit: 3, reason }
    }
  }

  it('signs in on a second device, with the 2FA key', async () => {
    const account = await accounts.make(new FakeDevice('one'))
    const two = new FakeDevice('two')
    const { json } = await accounts.signIn(two, account)
    expect(json).toEqual({ rootLoginId: account.loginId })

    change(account, { otpKey: 'the 2FA key' })
    await expect(accounts.signIn(two, account)).rejects.toThrow('OTP_REQUIRED')
    account.otpKey = 'the 2FA key'
    await accounts.signIn(two, account)
  })

  it('waits until the server knows the address', async () => {
    const account = await accounts.make(new FakeDevice('one'))
    refuse('ip')
    let sleeps = 0
    slept = () => {
      if (++sleeps === 2) faults = {}
    }
    const two = new FakeDevice('two')
    const { json } = await accounts.signIn(two, account)
    expect(json).toEqual({ rootLoginId: account.loginId })
    expect(signIns(two)).toHaveLength(3)
  })

  it.each([
    { code: 'OTP_REQUIRED', exit: 3, reason: 'otp' },
    { code: 'PASSWORD_ERROR', exit: 3, reason: 'ip' }
  ])('fails at once for any other refusal: %j', async fault => {
    const account = await accounts.make(new FakeDevice('one'))
    faults = { 'login-with-password': fault }
    const two = new FakeDevice('two')
    await expect(accounts.signIn(two, account)).rejects.toThrow(fault.code)
    expect(signIns(two)).toHaveLength(1)
    expect(clock).toBe(0)
  })

  it('gives up at its deadline', async () => {
    const account = await accounts.make(new FakeDevice('one'))
    refuse('ip')
    // Each wait is a third of the time it has:
    slept = () => {
      clock += SYNC_MS / 3
    }
    const two = new FakeDevice('two')
    await expect(accounts.signIn(two, account)).rejects.toThrow('OTP_REQUIRED')
    expect(signIns(two)).toHaveLength(4)
  })

  it('waits in the clean-up too', async () => {
    const device = new FakeDevice('one')
    await accounts.make(device)
    await device.ok(['logout'])
    refuse('ip')
    slept = () => {
      faults = {}
    }
    expect(await cleanUp()).toEqual([])
    expect(servers.size).toBe(0)
    expect(signIns(device)).toHaveLength(2)
  })
})

describe('cleanUp', () => {
  it('reads the keys, deletes the account and stops the device', async () => {
    const device = new FakeDevice('one')
    await accounts.make(device)
    expect(await cleanUp()).toEqual([])
    expect(servers.size).toBe(0)
    expect(accounts.all[0].deleted).toBe(true)
    expect(device.stopped).toBe(true)
    expect(device.calls.slice(1)).toEqual([
      'account-info',
      'all-keys',
      'get-raw-private-key',
      'get-raw-private-key',
      'delete-remote-account'
    ])
  })

  it('deletes an account whose keys it cannot read, and says so', async () => {
    await accounts.make(new FakeDevice('one'))
    faults = { 'all-keys': { code: 'INTERNAL_ERROR', exit: 1 } }
    expect(await cleanUp()).toEqual([
      expect.stringContaining('name-1: its keys were not read: all-keys')
    ])
    expect(servers.size).toBe(0)
  })

  it('signs in again when the session is gone, or is not its own', async () => {
    const device = new FakeDevice('one')
    await accounts.make(device)
    await accounts.make(device)
    await accounts.make(device, { light: true })
    await device.ok(['logout'])
    expect(await cleanUp()).toEqual([])
    expect(servers.size).toBe(0)
    expect(signIns(device)).toEqual([
      'login-with-password',
      'login-with-password',
      'login-with-key'
    ])
  })

  it('gets in whichever way a change of password went, with 2FA', async () => {
    const device = new FakeDevice('one')
    const account = await accounts.make(device)
    change(account, { otpKey: 'the 2FA key' })
    account.otpKey = 'the 2FA key'
    // Never changed on the servers:
    accounts.nextPassword(account)
    await device.ok(['logout'])
    expect(await cleanUp()).toEqual([])
    expect(servers.size).toBe(0)
  })

  it('deletes one whose new name never reached the servers', async () => {
    const device = new FakeDevice('one')
    const account = await accounts.make(device, { light: true })
    account.username = accounts.freeName()
    await device.ok(['logout'])
    expect(await cleanUp()).toEqual([])
    expect(servers.size).toBe(0)
    expect(signIns(device)).toEqual(['login-with-key'])
  })

  it('signs in by PIN when the login key was never read', async () => {
    const device = new FakeDevice('one')
    faults = { 'get-login-key': { code: 'NETWORK_ERROR', exit: 6 } }
    await expect(accounts.make(device, { light: true })).rejects.toThrow()
    await device.ok(['logout'])
    expect(await cleanUp()).toEqual([])
    expect(servers.size).toBe(0)
    expect(signIns(device)).toEqual(['login-with-pin'])
  })

  it('takes a free name as deleted, whatever else it could try', async () => {
    const device = new FakeDevice('one')
    const account = await accounts.make(device)
    account.loginKey = loginKeyOf(account.loginId ?? '')
    // Deleted, by a call whose answer was lost:
    servers.clear()
    await device.ok(['logout'])
    expect(await cleanUp()).toEqual([])
    expect(account.deleted).toBe(true)
    expect(signIns(device)).toEqual([])
  })

  it('leaves alone what the group deleted', async () => {
    const device = new FakeDevice('one')
    const account = await accounts.make(device)
    await device.ok(['delete-remote-account', '--yes'])
    accounts.gone(account)
    const before = device.calls.length
    expect(await cleanUp()).toEqual([])
    expect(device.calls).toHaveLength(before)
    expect(device.stopped).toBe(true)
  })

  it.each([false, true])(
    'deletes one whose creation never answered (light: %s)',
    async light => {
      const device = new FakeDevice('one')
      device.losesCreation = true
      await expect(accounts.make(device, { light })).rejects.toThrow(
        'create-account'
      )
      expect(servers.size).toBe(0)
      expect(await cleanUp()).toEqual([])
      // Made in the end, and then deleted:
      expect(device.calls).toContain('delete-remote-account')
      expect(servers.size).toBe(0)
      expect(accounts.all[0].deleted).toBe(true)
    }
  )

  it.each([false, true])(
    'has nothing to delete when the servers never made it (light: %s)',
    async light => {
      const device = new FakeDevice('one')
      faults = { 'create-account': { code: 'NETWORK_ERROR', exit: 6 } }
      await expect(accounts.make(device, { light })).rejects.toThrow()
      expect(await cleanUp()).toEqual([])
      expect(accounts.all[0].deleted).toBe(true)
      // Which it learned without a sign-in to a login that does not exist:
      expect(signIns(device)).toEqual([])
    }
  )

  it('tries the other ways in when it cannot ask for the name', async () => {
    const device = new FakeDevice('one')
    const account = await accounts.make(device)
    account.loginKey = loginKeyOf(account.loginId ?? '')
    await device.ok(['logout'])
    faults = { 'username-available': { code: 'NETWORK_ERROR', exit: 6 } }
    expect(await cleanUp()).toEqual([])
    expect(servers.size).toBe(0)
    expect(signIns(device)).toEqual(['login-with-key'])
  })

  it('still says why the deletion failed when that look fails too', async () => {
    const account = await accounts.make(new FakeDevice('one'))
    const offline = { code: 'NETWORK_ERROR', exit: 6 }
    faults = { 'delete-remote-account': offline, 'username-available': offline }
    const [problem] = await cleanUp()
    expect(problem).toContain('delete-remote-account answered exit 6')
    expect(problem).toContain('username-available must succeed')
    // Never taken as deleted:
    expect(account.deleted).toBe(false)
  })

  it('says each thing that kept it from deleting, and still stops', async () => {
    const device = new FakeDevice('one')
    const account = await accounts.make(device)
    change(account, { password: accounts.nextPassword(account) })
    faults = { 'delete-remote-account': { code: 'NETWORK_ERROR', exit: 6 } }
    expect(await cleanUp()).toEqual([
      'name-1 was not deleted: delete-remote-account answered exit 6, NETWORK_ERROR: refused; login-with-password answered exit 3, PASSWORD_ERROR: refused'
    ])
    expect(account.deleted).toBe(false)
    expect(device.stopped).toBe(true)
  })
})
