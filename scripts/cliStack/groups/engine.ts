/** The engine a command starts, and that stops by itself. */
import {
  asArray,
  asNumber,
  asObject,
  asOptional,
  asString,
  asUnknown
} from 'cleaners'

import { EXIT } from '../../../src/cli/client/exitCodes'
import { stackServers } from '../../../src/cli/engine/stackServers'
import { asAvailable } from '../answers'
import { IDLE_STOP_MS } from '../device'
import type { Group } from '../groups'

const asConfig = asObject({
  plugins: asArray(asString),
  servers: asObject(asUnknown)
})
const asStatus = asObject({
  pid: asNumber,
  sessionCount: asNumber,
  socketPath: asString
})
const asSession = asObject({ username: asOptional(asString) })

export const group: Group = {
  name: 'engine',
  engines: 1,
  proves: [
    'currency-configs',
    'engine-config',
    'engine-sessions',
    'engine-status',
    'engine-stop',
    'help',
    'touch',
    'username-available'
  ],
  refuses: {},

  async run(ctx) {
    const { check, equal, refused, accounts, stack } = ctx
    const device = ctx.device('one')

    const { commands } = await device.read(
      ['help'],
      asObject({ commands: asArray(asString) })
    )
    check('help lists the commands', commands.includes('engine-status'))
    equal('help starts no engine', await device.enginePids(), [])

    // The engine a command starts:
    const username = accounts.freeName()
    equal(
      'A name nobody has is free',
      await device.read(
        ['username-available', `--username=${username}`],
        asAvailable
      ),
      { username, available: true }
    )
    const first = device.runFile()
    equal('The command started one engine', await device.enginePids(), [
      first?.pid
    ])

    const { plugins, servers } = await device.read(['engine-config'], asConfig)
    const { loginServer, infoServer, syncServer, changeServer } =
      stackServers(stack)
    equal('The engine knows this stack, and no other server', servers, {
      loginServer,
      infoServer,
      changeServer,
      syncServer: [syncServer]
    })
    const missing = (ids: string[]): string[] =>
      ['bitcoin', 'ethereum'].filter(id => !ids.includes(id))
    equal('Bitcoin and Ethereum are on', missing(plugins), [])
    const { pluginIds } = await device.read(
      ['currency-configs'],
      asObject({ pluginIds: asArray(asString) })
    )
    equal('Both can have wallets', missing(pluginIds), [])

    const status = await device.ok(['engine-status'])
    equal('engine-status agrees with the run file', asStatus(status.json), {
      pid: first?.pid,
      sessionCount: 0,
      socketPath: first?.socketPath
    })

    // Stopped by a command:
    await device.ok(['engine-stop'])
    check('engine-stop stops the engine', await device.engineGone())
    equal('It leaves no run file or socket', device.engineFiles(), [])
    refused(
      'With --no-spawn, a command needs an engine',
      await device.run(['engine-status'], { noSpawn: true }),
      'ENGINE_UNAVAILABLE',
      EXIT.ENGINE
    )

    // Stopped by itself, but never under a signed-in account. The next client
    // has to start within the window, which a slow computer needs longer for:
    const idleSeconds = Math.max(5, Math.ceil(5 * status.seconds))
    const pid = await device.startEngine([`--idle-timeout=${idleSeconds}`])
    const account = await accounts.make(device)
    equal(
      'The account is in the engine with the short window',
      await device.enginePids(),
      [pid]
    )
    const touched = await device.read(['touch'], asSession)
    equal('touch answers the session', touched, { username: account.username })
    equal(
      'engine-sessions lists the account',
      await device.read(['engine-sessions'], asArray(asSession)),
      [{ username: account.username }]
    )
    await ctx.sleep(3 * idleSeconds * 1000)
    equal('Alive after its window while signed in', await device.enginePids(), [
      pid
    ])
    await device.ok(['logout'])
    check(
      'It stops by itself once signed out',
      await device.engineGone(idleSeconds * 1000 + IDLE_STOP_MS)
    )
    equal('It too leaves no run file or socket', device.engineFiles(), [])

    // And another takes its place:
    const next = await device.read(['engine-status'], asStatus)
    check('The next command starts a new engine', next.pid !== pid, next.pid)
  }
}
