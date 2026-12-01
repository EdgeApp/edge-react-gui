import type { EdgeE2eContext, WorldAccount } from '../core/context'
import { tapFirm } from './tap'

/** From the welcome screen, signs in with an account's username and password. */
export async function signInWithPassword(
  ctx: EdgeE2eContext,
  account: Pick<WorldAccount, 'username' | 'password'>,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await tapFirm(device, { text: 'Already have an account? Sign in' })
  await tapFirm(device, { id: 'usernameFormField' })
  await device.inputText({ text: account.username })
  await tapFirm(device, { id: 'passwordFormField' })
  await device.inputText({ text: account.password })
  await device.pressKey({ key: 'Enter' })
}
