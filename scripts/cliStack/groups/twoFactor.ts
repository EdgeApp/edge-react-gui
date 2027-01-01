/**
 * 2FA across devices: refused without the key, then let in by a voucher or by
 * the key. One run leaves about three vouchers that count against the stack's
 * limit; see README.md.
 */
import {
  asArray,
  asBoolean,
  asEither,
  asNull,
  asObject,
  asString
} from 'cleaners'
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { base16, base32 } from 'rfc4648'

import { EXIT } from '../../../src/cli/client/exitCodes'
import { type CliAnswer, refusalDetails } from '../checks'
import type { Device } from '../device'
import type { Group } from '../groups'

const asOtpKey = asObject({ otpKey: asEither(asString, asNull) })
const asInfo = asObject({ username: asString, otpEnabled: asBoolean })
const asVouchers = asObject({
  pendingVouchers: asArray(asObject({ voucherId: asString }))
})
const asVoucher = asObject({ voucherId: asString, voucherAuth: asString })

export const group: Group = {
  name: 'twoFactor',
  engines: 2,
  proves: [
    'approve-voucher',
    'cancel-otp-reset',
    'disable-otp',
    'enable-otp',
    'otp-key',
    'pending-vouchers',
    'reject-voucher',
    'repair-otp'
  ],
  refuses: {
    'request-otp-reset':
      'the login server has no timed 2FA reset any more, https://github.com/EdgeApp/edge-react-gui/issues/6435'
  },

  async run(ctx) {
    const { check, equal, succeeded, refused, poll, accounts } = ctx
    const one = ctx.device('one')
    const account = await accounts.make(one)
    const username = account.username ?? ''

    /** A password sign-in with no 2FA key, whether or not the account has one. */
    const signIn = async (device: Device): Promise<CliAnswer> =>
      await device.run(['login-with-password', `--username=${username}`], {
        env: { EDGE_CLI_PASSWORD: account.passwords[0] }
      })
    const needsCode = (label: string, answer: CliAnswer): void => {
      refused(label, answer, 'OTP_REQUIRED', EXIT.AUTH)
      // A new address is refused with the same code, for the reason `ip`:
      equal(`${label}, for its 2FA`, refusalDetails(answer).reason, 'otp')
    }
    /** The voucher a refused sign-in made, once its secret is checked. */
    const voucherOf = (device: Device, refusal: CliAnswer): string => {
      const { voucherId, voucherAuth } = asVoucher(refusalDetails(refusal))
      // No failure here shows what it found:
      check(
        `The output on ${device.name} shows no voucher secret`,
        voucherAuth.startsWith('[redacted'),
        'one, in voucherAuth'
      )
      check(
        `Nothing on ${device.name} says a 2FA reset can start`,
        !/reset-?token/i.test(refusal.stderr) &&
          !fs.existsSync(path.join(device.home, '.edge-cli/otp-reset-token')),
        'it does'
      )
      return voucherId
    }
    const pendingVouchers = async (): Promise<string[]> =>
      (await one.read(['pending-vouchers'], asVouchers)).pendingVouchers.map(
        voucher => voucher.voucherId
      )
    const listed = async (voucherId: string): Promise<void> => {
      await poll('The first device lists the voucher', pendingVouchers, ids =>
        ids.find(id => id === voucherId)
      )
    }
    const readKey = async (): Promise<string | null> =>
      (await one.read(['otp-key'], asOtpKey)).otpKey

    // Turned on:
    check('A new account has no 2FA', (await readKey()) == null)
    const { otpKey } = await one.read(
      ['enable-otp'],
      asObject({ otpKey: asString })
    )
    check('enable-otp answers a key', otpKey !== '')
    account.otpKey = otpKey
    check('otp-key answers the same key', (await readKey()) === otpKey)

    // Approved:
    const two = ctx.device('two')
    const blocked = await signIn(two)
    needsCode('Another device needs a code', blocked)
    const approved = voucherOf(two, blocked)
    await listed(approved)
    await one.ok(['approve-voucher', `--voucher-id=${approved}`])
    succeeded('Approved, it signs in', await signIn(two))
    equal(
      'To the account, with its 2FA on',
      await two.read(['account-info'], asInfo),
      { username, otpEnabled: true }
    )
    await two.done()

    // Rejected:
    const three = ctx.device('three')
    const denied = await signIn(three)
    needsCode('A third device needs a code too', denied)
    const rejected = voucherOf(three, denied)
    await listed(rejected)
    await one.ok(['reject-voucher', `--voucher-id=${rejected}`])
    check(
      'A rejected voucher is no longer listed',
      !(await pendingVouchers()).includes(rejected)
    )
    needsCode('The rejected device is still refused', await signIn(three))

    // The reset this server no longer has:
    refused(
      'A 2FA reset cannot be requested',
      await three.run(['request-otp-reset', `--username=${username}`], {
        env: {
          EDGE_CLI_OTP_RESET_TOKEN: base16.stringify(crypto.randomBytes(16))
        }
      }),
      'INTERNAL_ERROR',
      EXIT.GENERIC,
      'Server error: deleteOtp: Authentication required'
    )
    await one.ok(['cancel-otp-reset'])
    check('cancel-otp-reset keeps the key', (await readKey()) === otpKey)
    needsCode('And keeps 2FA on', await signIn(three))
    await three.done()

    // By the key:
    const four = ctx.device('four')
    await accounts.signIn(four, account)
    equal('The 2FA key signs in', await four.read(['account-info'], asInfo), {
      username,
      otpEnabled: true
    })
    await four.done()

    const repair = async (key: string): Promise<CliAnswer> =>
      await one.run(['repair-otp'], { env: { EDGE_CLI_OTP_KEY: key } })
    needsCode(
      'repair-otp refuses a wrong key',
      await repair(base32.stringify(crypto.randomBytes(10), { pad: false }))
    )
    succeeded('It takes the right one', await repair(otpKey))
    check('Which is still the key', (await readKey()) === otpKey)

    // Turned off:
    await one.ok(['disable-otp'])
    account.otpKey = undefined
    check('disable-otp leaves no key', (await readKey()) == null)
    const five = ctx.device('five')
    succeeded('Then a new device needs no code', await signIn(five))
    await five.done()
  }
}
