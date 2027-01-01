import type { EdgeE2eContext } from '../core/context'
import { ELEMENT_TIMEOUT_MS, hierarchyTexts } from '../core/device'
import { CheckpointFailure } from '../core/result'
import { readScreen } from './readHierarchy'
import { openSettingsRow, setSwitch, waitForValue } from './settings'
import { tapFirm, tapUnquoted } from './tap'

/** Settings' switch and the rows it brings. */
const DEVELOPER_MODE = 'Developer Mode'
const THEME = 'Theme'
export const DEBUG = 'Debug'

/** Turns Developer Mode on, which adds its rows at the foot of Settings. */
export async function turnDeveloperOn(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  await setSwitch(ctx.device(role), DEVELOPER_MODE, true)
}

/** Fails the app unless Settings' Theme row comes to show this theme. */
export async function requireTheme(
  ctx: EdgeE2eContext,
  theme: string,
  role?: string
): Promise<void> {
  const shown = await waitForValue(
    ctx.device(role),
    THEME,
    value => value === theme
  )
  if (shown !== theme) {
    throw new CheckpointFailure(
      `The ${THEME} row shows ${
        shown == null ? 'nothing' : `"${shown}"`
      }, not "${theme}"`
    )
  }
}

/** On Settings, picks a theme from the Theme row's list, and waits until the row shows it. */
export async function pickTheme(
  ctx: EdgeE2eContext,
  theme: string,
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  await openSettingsRow(device, THEME)
  // By its id: an iPhone joins the row's icon to its label.
  await tapFirm(device, { id: `radioListItem_${theme.toLowerCase()}` })
  await requireTheme(ctx, theme, role)
}

/**
 * On the Debug scene, opens a section by its header, and in it, with `wallet`,
 * the row of that wallet, waits until the scene shows `text`, and closes the
 * section again, so that the next one's rows are the only ones. No tap's
 * failure quotes the screen, which can have a wallet's whole dump on it.
 */
export async function requireInSection(
  ctx: EdgeE2eContext,
  header: string,
  { wallet, text }: { wallet?: string; text: string },
  role?: string
): Promise<void> {
  const device = ctx.device(role)
  const tapHeader = async (): Promise<void> => {
    await tapUnquoted(device, { text: header }, `the header "${header}"`)
  }
  await tapHeader()
  if (wallet != null) {
    await tapUnquoted(device, { text: wallet }, `the row of "${wallet}"`)
  }
  const shown = await readScreen(
    device,
    tree =>
      hierarchyTexts(tree).some(label => label.includes(text))
        ? true
        : undefined,
    { limitMs: 2 * ELEMENT_TIMEOUT_MS }
  )
  if (shown == null) {
    throw new CheckpointFailure(
      `The ${DEBUG} scene's "${header}" never showed "${text}"`
    )
  }
  await tapHeader()
}
