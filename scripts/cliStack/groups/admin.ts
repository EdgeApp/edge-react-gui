/** The raw commands, against the real login and sync servers. */
import { asArray, asObject, asString, asUnknown } from 'cleaners'
import { ethers } from 'ethers'
import { base64 } from 'rfc4648'

import { asAddressesAnswer } from '../../../e2e/rigs/peerWallets'
import { EXIT } from '../../../src/cli/client/exitCodes'
import { asWalletId } from '../answers'
import type { CliAnswer } from '../checks'
import { type Device, mustSucceed } from '../device'
import type { Group, GroupContext } from '../groups'

const FETCH_CHALLENGE = 'https://github.com/EdgeApp/edge-core-js/issues/767'
const APP_ID = 'clistack'
const FILE = 'clistack/note.txt'

const asLobby = asObject({
  objectId: asString,
  lobbyId: asString,
  replies: asArray(asUnknown)
})
const asLobbyRequest = asObject({
  loginRequest: asObject({ appId: asString })
})
const asText = asObject({ text: asString })
const asListing = asObject({ listing: asObject(asString) })

async function hashes(
  ctx: GroupContext,
  one: Device,
  two: Device
): Promise<void> {
  const { check, equal, accounts } = ctx
  const name = accounts.freeName()
  const hashOf = async (device: Device, username: string): Promise<string> => {
    const { userId } = await device.read(
      ['admin-hash-username', `--username=${username}`],
      asObject({ userId: asString })
    )
    return userId
  }
  const hash = await hashOf(one, name)
  equal('Two devices hash a name alike', await hashOf(two, name), hash)
  check(
    'Two names have two hashes',
    hash !== (await hashOf(one, accounts.freeName()))
  )
}

async function challenges(ctx: GroupContext, one: Device): Promise<void> {
  const { check, refused, knownBug } = ctx
  const challenge = await one.run(['fetch-challenge'])
  await knownBug(FETCH_CHALLENGE, 'challengeUri', async () => {
    const { json } = mustSucceed(challenge)
    const { challengeId } = asObject({ challengeId: asString })(json)
    check('The login server gives a challenge', challengeId !== '')
  })
  refused(
    'The core cannot read a challenge that needs no CAPTCHA',
    challenge,
    'INTERNAL_ERROR',
    EXIT.GENERIC,
    'challengeUri'
  )
}

async function lobbies(
  ctx: GroupContext,
  one: Device,
  two: Device
): Promise<void> {
  const { equal, refused } = ctx
  const lobby = await one.read(
    [
      'admin-make-lobby',
      `--lobby-request=${JSON.stringify({ loginRequest: { appId: APP_ID } })}`
    ],
    asLobby
  )
  equal('A new lobby has no replies', lobby.replies, [])

  const request = await two.ok(['admin-fetch-lobby-request', lobby.lobbyId])
  equal(
    'Another device reads the lobby',
    asLobbyRequest(request.json).loginRequest,
    { appId: APP_ID }
  )
  await two.ok([
    'admin-send-lobby-reply',
    lobby.lobbyId,
    `--lobby-request=${JSON.stringify(request.json)}`,
    `--reply-data=${JSON.stringify({ hello: 'lobby' })}`
  ])
  // No command reads a lobby's replies again, so the raw call does:
  // https://github.com/EdgeApp/edge-react-gui/issues/6437
  // It is a GET, because `admin-auth-request` cannot send base64 fields in a
  // body: https://github.com/EdgeApp/edge-react-gui/issues/6438
  // The replies are encrypted, so only their number can be checked.
  const { replies } = await one.read(
    ['admin-auth-request', '--method=GET', `--path=/v2/lobby/${lobby.lobbyId}`],
    asObject({ replies: asArray(asUnknown) })
  )
  equal('The login server has the reply', replies.length, 1)

  await one.ok(['admin-lobby-handle-delete', lobby.objectId])
  refused(
    'A closed lobby is gone',
    await one.run(['admin-lobby-handle-delete', lobby.objectId]),
    'OBJECT_NOT_FOUND',
    EXIT.NOT_FOUND
  )
}

/** Answers the id of the wallet whose repo it used. */
async function repos(
  ctx: GroupContext,
  one: Device,
  two: Device
): Promise<string> {
  const { equal, refused } = ctx
  const { walletId } = await one.read(
    ['create-currency-wallet', '--wallet-type=wallet:ethereum'],
    asWalletId
  )
  const { dataKey, syncKey } = await one.read(
    ['get-raw-private-key', `--wallet-id=${walletId}`],
    asObject({ dataKey: asString, syncKey: asString })
  )

  const text = `Written by ${walletId}`

  // The sync key has no variable, so these go by the prompt:
  const repo = async (
    device: Device,
    command: string,
    ...args: string[]
  ): Promise<CliAnswer> =>
    await device.prompt([command, syncKey, ...args], {
      env: { EDGE_CLI_DATA_KEY: dataKey, EDGE_CLI_REPO_TEXT: text }
    })
  const sync = async (device: Device): Promise<void> => {
    mustSucceed(await device.prompt(['admin-sync-repo', syncKey]))
  }
  const read = async (device: Device): Promise<ReturnType<typeof asText>> =>
    asText(
      mustSucceed(await repo(device, 'admin-repo-get', `--path=${FILE}`)).json
    )

  mustSucceed(
    await repo(one, 'admin-repo-set', `--path=${FILE}`, '--text=@env')
  )
  equal('The repo has the file', await read(one), { text })
  equal(
    'And lists it',
    asListing(
      mustSucceed(await repo(one, 'admin-repo-list', '--path=clistack')).json
    ),
    { listing: { [FILE]: 'file' } }
  )
  await sync(one)
  await sync(two)
  equal('Another device reads the text', await read(two), { text })

  mustSucceed(await repo(two, 'admin-repo-delete', `--path=${FILE}`))
  refused(
    'A deleted file is gone',
    await repo(two, 'admin-repo-get', `--path=${FILE}`),
    'NOT_FOUND',
    EXIT.NOT_FOUND
  )

  return walletId
}

/** Signs with the throwaway wallet's key. Nothing is sent. */
async function signs(
  ctx: GroupContext,
  one: Device,
  walletId: string
): Promise<void> {
  const message = ethers.utils.toUtf8Bytes('Edge CLI stack suite')
  const { signature } = await one.read(
    [
      'sign-bytes',
      `--wallet-id=${walletId}`,
      `--bytes=${base64.stringify(message)}`
    ],
    asObject({ signature: asString })
  )
  const { addresses } = await one.read(
    ['get-addresses', `--wallet-id=${walletId}`],
    asAddressesAnswer
  )
  ctx.equal(
    "The signature is the wallet's own",
    ethers.utils.verifyMessage(message, signature).toLowerCase(),
    addresses[0]?.publicAddress.toLowerCase()
  )
}

export const group: Group = {
  name: 'admin',
  engines: 2,
  proves: [
    'admin-auth-request',
    'admin-fetch-lobby-request',
    'admin-hash-username',
    'admin-lobby-handle-delete',
    'admin-make-lobby',
    'admin-repo-delete',
    'admin-repo-get',
    'admin-repo-list',
    'admin-repo-set',
    'admin-send-lobby-reply',
    'admin-sync-repo',
    'sign-bytes'
  ],
  refuses: {
    'fetch-challenge': `the core cannot read the answer of a server that needs no CAPTCHA, ${FETCH_CHALLENGE}`
  },

  async run(ctx) {
    const one = ctx.device('one')
    const two = ctx.device('two')
    await hashes(ctx, one, two)
    await challenges(ctx, one)
    await ctx.accounts.make(one)
    await lobbies(ctx, one, two)
    const walletId = await repos(ctx, one, two)
    await signs(ctx, one, walletId)
    await two.done()
  }
}
