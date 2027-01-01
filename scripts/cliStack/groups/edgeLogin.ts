/** One device signed in by another, which approves its request. */
import { asBoolean, asEither, asNull, asObject, asString } from 'cleaners'

import { EXIT } from '../../../src/cli/client/exitCodes'
import {
  asPendingEdgeLogin,
  type PendingEdgeLogin
} from '../../../src/cli/engine/schemas'
import type { Group } from '../groups'

/** `edgeLogin` stays false after a login by request. */
const EDGE_LOGIN_BUG = 'https://github.com/EdgeApp/edge-react-gui/issues/6436'

const asInfo = asObject({
  username: asString,
  rootLoginId: asString,
  loginMethod: asString,
  edgeLogin: asBoolean
})
const asLobby = asObject({
  lobbyId: asString,
  loginRequest: asEither(asObject({ displayName: asString }), asNull)
})

export const group: Group = {
  name: 'edgeLogin',
  engines: 2,
  proves: [
    'approve-login-request',
    'cancel-request',
    'fetch-lobby',
    'poll-edge-login',
    'request-edge-login'
  ],
  refuses: {},

  async run(ctx) {
    const { equal, refused, poll, knownBug, accounts } = ctx
    const one = ctx.device('one')
    const account = await accounts.make(one)
    const two = ctx.device('two')

    const request = async (): Promise<PendingEdgeLogin> =>
      await two.read(['request-edge-login', '--no-wait'], asPendingEdgeLogin)
    const look = async (pendingId: string): Promise<PendingEdgeLogin> =>
      await two.read(['poll-edge-login', pendingId], asPendingEdgeLogin)

    const { lobbyId, pendingId } = await request()
    const waiting = await look(pendingId)
    equal(
      'A request waits for its approval',
      [waiting.state, waiting.session],
      ['pending', null]
    )
    const lobby = await one.read(['fetch-lobby', lobbyId], asLobby)
    equal('The other device finds the request', lobby.lobbyId, lobbyId)
    equal('It sees who asks', lobby.loginRequest, { displayName: 'Edge' })
    await one.ok(['approve-login-request', lobbyId])
    await poll(
      'Approved, the request is done',
      async () => await look(pendingId),
      ({ state, session }) =>
        state === 'done' && session != null ? session : undefined
    )
    const { edgeLogin, ...info } = await two.read(['account-info'], asInfo)
    equal('Its session is of the same account', info, {
      username: account.username,
      rootLoginId: account.loginId,
      loginMethod: 'edge'
    })
    await knownBug(EDGE_LOGIN_BUG, 'the CLI answered: false', async () => {
      equal('It says that it came by a request', edgeLogin, true)
    })

    const second = await request()
    await two.ok(['cancel-request', second.pendingId])
    refused(
      'A cancelled request is gone',
      await two.run(['poll-edge-login', second.pendingId]),
      'PENDING_LOGIN_NOT_FOUND',
      EXIT.NOT_FOUND
    )
    await two.done()
  }
}
