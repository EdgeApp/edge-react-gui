/**
 * One refusal of each kind, in one place. Only here: a wallet and a token
 * that do not exist, and that the CLI forgets a session that is dead.
 */
import crypto from 'crypto'
import fs from 'fs'

import { EXIT } from '../../../src/cli/client/exitCodes'
import { base58 } from '../../../src/util/encoding'
import { asWalletId } from '../answers'
import type { Group } from '../groups'

const NOBODYS_TOKEN = '00000000000000000000000000000000000000aa'

export const group: Group = {
  name: 'refusals',
  engines: 1,
  proves: [],
  refuses: {},

  async run(ctx) {
    const { equal, refused, accounts } = ctx
    const device = ctx.device('one')

    refused(
      'An account command needs a session',
      await device.run(['account-info']),
      'USAGE',
      EXIT.USAGE
    )
    refused(
      'A pending login nobody asked for is not found',
      await device.run(['poll-edge-login', 'login_nobody']),
      'PENDING_LOGIN_NOT_FOUND',
      EXIT.NOT_FOUND
    )

    const { username } = await accounts.make(device)
    const { walletId } = await device.read(
      ['create-currency-wallet', '--wallet-type=wallet:ethereum'],
      asWalletId
    )
    refused(
      'A wallet the account does not have is not found',
      await device.run(['wallet-info', '--wallet-id=nobodys-wallet']),
      'WALLET_NOT_FOUND',
      EXIT.NOT_FOUND
    )
    refused(
      'A token the chain does not have is not found',
      await device.run([
        'change-enabled-token-ids',
        `--wallet-id=${walletId}`,
        `--token-ids=${NOBODYS_TOKEN}`
      ]),
      'TOKEN_NOT_FOUND',
      EXIT.NOT_FOUND
    )

    // The login server refuses this one, for a key it never gave:
    refused(
      'Recovery that nobody set up is refused',
      await device.run(
        ['fetch-recovery-questions', `--username=${username ?? ''}`],
        {
          env: {
            EDGE_CLI_RECOVERY_KEY: base58.stringify(crypto.randomBytes(32))
          }
        }
      ),
      'USERNAME_ERROR',
      EXIT.VALIDATION
    )

    // A session that ended while its id stayed on disk, as an auto-logout
    // leaves it. `logout` removes the file, so it is put back:
    const sessionFile = device.runDirFile('session.json')
    const saved = fs.readFileSync(sessionFile, 'utf8')
    await device.ok(['logout'])
    fs.writeFileSync(sessionFile, saved, { mode: 0o600 })
    refused(
      'A dead session is refused',
      await device.run(['account-info']),
      'INVALID_SESSION',
      EXIT.AUTH
    )
    equal('The CLI forgets it', fs.existsSync(sessionFile), false)
    refused(
      'The next command asks for a sign-in',
      await device.run(['account-info']),
      'USAGE',
      EXIT.USAGE
    )
  }
}
