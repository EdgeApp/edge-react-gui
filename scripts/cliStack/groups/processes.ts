/** Two command lines at once, and an engine that is killed or frozen. */
import { asArray, asEither, asJSON, asNull, asObject, asString } from 'cleaners'

import { EXIT } from '../../../src/cli/client/exitCodes'
import { asWalletId } from '../answers'
import type { CliAnswer } from '../checks'
import type { Device, OpenCall } from '../device'
import type { Group, GroupContext } from '../groups'

const asWallets = asObject({ currencyWallets: asArray(asWalletId) })

const createWallet = (name: string, type = 'bitcoin'): string[] => [
  'create-currency-wallet',
  `--wallet-type=wallet:${type}`,
  `--name=${name}`
]

/** The ids of the wallets the device's session has loaded, in order. */
async function walletIds(device: Device): Promise<string[]> {
  await device.ok(['wait-for-all-wallets'])
  const { currencyWallets } = await device.read(['currency-wallets'], asWallets)
  return currencyWallets.map(wallet => wallet.walletId).sort()
}

/** Which of these wallets the device's session does not list. */
async function missingOn(device: Device, ids: string[]): Promise<string[]> {
  const listed = await walletIds(device)
  return ids.filter(id => !listed.includes(id))
}

const asSessions = asArray(asObject({ lastActivityAt: asString }))

/**
 * Starts a command of the device's one session, and answers once the engine
 * has begun it. Until then a kill would only meet a client still starting.
 */
async function startServed(
  ctx: GroupContext,
  device: Device,
  args: string[]
): Promise<OpenCall> {
  // The engine sets it as it begins a session's request, and `engine-sessions`
  // itself is none:
  const lastActivity = async (): Promise<string> => {
    const sessions = await device.read(['engine-sessions'], asSessions)
    if (sessions.length !== 1) {
      throw new Error(`The engine has ${sessions.length} sessions, not one`)
    }
    return sessions[0].lastActivityAt
  }
  const before = await lastActivity()
  const call = device.start(args)
  await ctx.poll(
    `The engine has begun ${args[0]}`,
    lastActivity,
    at => (at !== before ? true : undefined),
    { timeoutMs: 30_000, intervalMs: 100 }
  )
  return call
}

async function coldStarts(ctx: GroupContext): Promise<void> {
  const device = ctx.device('cold')
  await Promise.all([
    device.ok(['engine-status']),
    device.ok(['engine-status'])
  ])
  // The engine that lost the race takes a moment to leave:
  await ctx.poll(
    'Two commands at once leave one engine',
    async () => await device.enginePids(),
    pids => (pids.length === 1 ? pids : undefined),
    { timeoutMs: 15_000, intervalMs: 500 }
  )
  await device.done()
}

async function walletsOnTwoDevices(ctx: GroupContext): Promise<void> {
  const { equal, accounts } = ctx
  const device = ctx.device('wallets')
  const account = await accounts.make(device)
  const made: string[] = []
  for (const type of ['bitcoin', 'ethereum', 'bitcoin', 'ethereum']) {
    const wallet = await device.read(
      createWallet(`Wallet ${made.length + 1}`, type),
      asWalletId
    )
    made.push(wallet.walletId)
  }
  const ids = [...made].sort()

  // Two command lines read while a new device signs in:
  const other = ctx.device('wallets-other')
  const [first, second] = await Promise.all([
    walletIds(device),
    walletIds(device),
    accounts.signIn(other, account)
  ])
  equal('Two command lines at once list all four wallets', first, ids)
  equal('And answer the same', second, ids)
  equal('A new device lists them too', await walletIds(other), ids)
  await other.done()
  await device.done()
}

async function killedWhileWaiting(ctx: GroupContext): Promise<void> {
  const { check, equal, refused, accounts } = ctx
  const maker = ctx.device('killed-maker')
  const account = await accounts.make(maker)
  const { walletId } = await maker.read(createWallet('Before'), asWalletId)
  await maker.done()

  // A first sign-in brings the list of vouchers, which a session from
  // `create-account` does not have yet:
  const device = ctx.device('killed')
  await accounts.signIn(device, account)
  const pid = device.runFile()?.pid

  // An unknown voucher waits up to 35 s for a login sync:
  let ended = false
  const waiting = await startServed(ctx, device, [
    'approve-voucher',
    '--voucher-id=nobodys'
  ])
  const answer = waiting.answer.finally(() => {
    ended = true
  })
  await ctx.sleep(2000)
  await device.ok(['engine-status'])
  equal('approve-voucher is still waiting', ended, false)
  await device.killEngine()
  const lost = await answer
  refused(
    'A command whose engine is killed says so',
    lost,
    'CONNECTION_CLOSED',
    EXIT.NETWORK
  )
  check(
    'It says that the outcome is not known',
    lost.stderr.includes('may or may not have taken effect'),
    lost.stderr
  )

  equal('The kill left a stale run file', device.runFile()?.pid, pid)
  refused(
    'The old session is refused',
    await device.run(['account-info']),
    'INVALID_SESSION',
    EXIT.AUTH
  )
  const pids = await device.enginePids()
  check('One new engine serves it', pids.length === 1 && pids[0] !== pid, pids)
  await accounts.signIn(device, account)
  equal('Its wallet is there', await missingOn(device, [walletId]), [])

  const other = ctx.device('killed-other')
  await accounts.signIn(other, account)
  equal('And on a new device', await missingOn(other, [walletId]), [])
  await other.done()
  await device.done()
}

async function killedWhileCreating(ctx: GroupContext): Promise<void> {
  const { check, equal, refused, accounts } = ctx
  const device = ctx.device('creating')
  const account = await accounts.make(device)
  const before: string[] = []
  let seconds = 0
  for (const name of ['One', 'Two']) {
    const answer = await device.ok(createWallet(name))
    before.push(asWalletId(answer.json).walletId)
    seconds = answer.seconds
  }

  // Killed when about half the time the last one took is over, or at once when
  // the engine began this one later than that:
  const halfDone = Date.now() + seconds * 500
  const creating = await startServed(ctx, device, createWallet('Three'))
  await ctx.sleep(Math.max(0, halfDone - Date.now()))
  await device.killEngine()
  const answer = await creating.answer
  if (answer.code === EXIT.OK) {
    before.push(asWalletId(answer.json).walletId)
    check('The kill came too late to interrupt the creation', true)
  } else {
    refused(
      'A creation whose engine is killed says so',
      answer,
      'CONNECTION_CLOSED',
      EXIT.NETWORK
    )
  }

  // A device that never saw the account, so this sign-in is online:
  const other = ctx.device('creating-other')
  await accounts.signIn(other, account)
  equal('Every wallet made before is there', await missingOn(other, before), [])
  const next = await other.read(createWallet('Four'), asWalletId)
  check(
    'The account can make another',
    (await walletIds(other)).includes(next.walletId)
  )
  await other.done()
  await device.done()
}

async function frozen(ctx: GroupContext): Promise<void> {
  const { equal, refused } = ctx
  const device = ctx.device('frozen')
  await device.ok(['engine-status'])
  const pid = device.runFile()?.pid
  await device.freezeEngine()
  refused(
    '--timeout ends a call to an engine that does not answer',
    await device.run(['engine-status'], { timeout: 3 }),
    'REQUEST_TIMEOUT',
    EXIT.NETWORK
  )
  await device.thawEngine()
  await device.ok(['engine-status'])
  equal('The same engine serves the next command', await device.enginePids(), [
    pid
  ])
  await device.done()
}

async function subscribed(ctx: GroupContext): Promise<void> {
  const { check, equal, poll, accounts } = ctx
  const device = ctx.device('subscribed')
  await device.ok(['engine-status'])
  const stream = device.start(['subscribe', '--type=session.created'], {
    deadlineMs: 0
  })
  let ended: CliAnswer | undefined
  const answer = stream.answer.then(value => {
    ended = value
  })
  // Null while a subscriber holds the engine open:
  await poll(
    'subscribe holds the engine open',
    async () =>
      await device.read(
        ['engine-status'],
        asObject({ idleShutdownAt: asEither(asString, asNull) })
      ),
    status => (status.idleShutdownAt == null ? true : undefined)
  )
  const lines = (): string[] => stream.stdout().trim().split('\n')

  const account = await accounts.make(device)
  const asCreated = asJSON(
    asObject({
      type: asString,
      data: asObject({ username: asString, loginMethod: asString })
    })
  )
  const asEvent = asJSON(asObject({ type: asString }))
  await poll(
    'subscribe prints an event',
    async () => stream.stdout(),
    text => (text.includes('\n') ? true : undefined)
  )
  equal('It is what the other command line did', lines().map(asCreated), [
    {
      type: 'session.created',
      data: { username: account.username, loginMethod: 'create' }
    }
  ])

  await device.ok(['engine-stop'])
  const last = await poll(
    'subscribe ends when the engine stops',
    async () => ended,
    seen => seen
  )
  await answer
  equal('With the exit code of an engine gone', last.code, EXIT.ENGINE)
  check(
    'And says so',
    lines().some(line => asEvent(line).type === 'subscription.ended')
  )
  ctx.proved('subscribe')
  await device.done()
}

export const group: Group = {
  name: 'processes',
  engines: 2,
  proves: ['subscribe'],
  refuses: {},

  async run(ctx) {
    await coldStarts(ctx)
    await walletsOnTwoDevices(ctx)
    await killedWhileWaiting(ctx)
    await killedWhileCreating(ctx)
    await frozen(ctx)
    await subscribed(ctx)
  }
}
