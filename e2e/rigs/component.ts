import { componentLinkOf, componentTitleOf } from '../core/componentLink'
import type { EdgeE2eContext } from '../core/context'
import { findInHierarchy } from '../core/device'
import { pointedAt } from '../core/invariants'
import { poll, type PollOptions } from '../core/serverChecks'

/** How long a component launch may take to show the fixture. */
export const COMPONENT_LAUNCH_MS = 30000

type Sleep = PollOptions['sleep']

/**
 * Closes the app the runner prepared and launches it with one component on
 * screen: a fixture of `src/testing/fixtures`, by its name. The launch must
 * reach the stack itself, so its requests are read from an offset taken once
 * the app is closed: one from an earlier launch does not count.
 */
export async function launchComponent(
  ctx: EdgeE2eContext,
  name: string,
  role?: string,
  sleep?: Sleep
): Promise<void> {
  const device = ctx.device(role)
  const { control, hosts } = ctx.stack
  await device.killApp({ appId: ctx.app(role) })
  const offset = (await control.serverLog('caddy', 'end')).to
  await device.openLink({ link: componentLinkOf(name) })
  // Android asks which app to use when another one takes edge:// links too:
  await device.tapOn({
    text: 'Just once',
    optional: true,
    platform: 'android',
    timeout: 5000
  })
  await device.assertVisible({
    text: componentTitleOf(name),
    timeout: COMPONENT_LAUNCH_MS
  })
  // Reads two seconds apart, for 30 seconds:
  await poll(
    'request to the stack from the component launch',
    async () => {
      const { text } = await control.serverLog('caddy', offset)
      return pointedAt(text, [hosts.login, hosts.info, hosts.sync])
        ? true
        : undefined
    },
    { tries: 16, sleep }
  )
}

/**
 * Waits until a section of the `text-inputs` fixture shows `text` both in its
 * field and as the text the app holds.
 */
export async function waitForFieldText(
  ctx: EdgeE2eContext,
  section: string,
  text: string,
  role?: string,
  sleep?: Sleep
): Promise<void> {
  const device = ctx.device(role)
  let seen = ''
  await poll(
    `${section} with the text ${JSON.stringify(text)}`,
    async () => {
      const screen = await device.hierarchy()
      const textOf = (id: string): string | undefined =>
        findInHierarchy(screen, { id })?.text
      const field = textOf(`${section}.textInput`)
      const held = textOf(`${section}.held`)
      seen = `the field shows ${JSON.stringify(
        field
      )} and the app holds ${JSON.stringify(held)}`
      return field === text && held === `[${text}]` ? true : undefined
    },
    { tries: 8, why: () => seen, sleep }
  )
}
