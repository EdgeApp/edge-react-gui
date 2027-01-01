import type { EdgeE2eContext } from '../core/context'
import { ELEMENT_TIMEOUT_MS } from '../core/device'
import { CheckpointFailure } from '../core/result'
import { goBack } from './navigation'
import { elementsIn, readScreen, type ReadTiming } from './readHierarchy'
import { tapFirm } from './tap'
import type { NamedWallet } from './walletList'
import { buttonNamed, openWallet, RECEIVE } from './walletMenu'

/** The title of what the Receive scene says first of a chain with a least balance. */
export const MINIMUM_BALANCE = 'Minimum Balance Required'

export interface ReceiveCheck extends ReadTiming {
  /** Whether a text is the address the wallet must have. */
  isAddress: (text: string) => boolean
  /** The chain keeps a least balance, which the scene says of an empty wallet first. */
  hasMinimum?: boolean
}

/**
 * From the wallet list, opens a wallet's Receive scene, checks the address it
 * shows, and goes back to the list. The scene is read and never pictured, and
 * a failure quotes nothing of it.
 */
export async function checkReceive(
  ctx: EdgeE2eContext,
  wallet: NamedWallet,
  check: ReceiveCheck,
  role?: string
): Promise<void> {
  const { isAddress, hasMinimum = false, ...timing } = check
  const device = ctx.device(role)
  await openWallet(ctx, wallet, role)
  await tapFirm(device, buttonNamed(ctx, RECEIVE, role))
  if (hasMinimum) {
    await device.assertVisible({
      text: MINIMUM_BALANCE,
      timeout: ELEMENT_TIMEOUT_MS
    })
    await tapFirm(device, buttonNamed(ctx, 'OK', role))
  }
  const shown = await readScreen(
    device,
    screen =>
      // An iPhone may join a scene's texts into one:
      elementsIn(screen).some(({ text = '' }) =>
        text.split(/[\s,]+/).some(isAddress)
      )
        ? true
        : undefined,
    { ...timing, limitMs: ELEMENT_TIMEOUT_MS }
  )
  if (shown == null) {
    throw new CheckpointFailure(
      `The Receive scene of ${wallet.name} did not show the address its key gives`
    )
  }
  await goBack(ctx, role)
  await goBack(ctx, role)
}
