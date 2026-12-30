import { type HierarchyNode, hierarchyTexts } from './device'
import { fromNode, userAgentOf } from './serverChecks'

/** Texts Edge shows only when something went wrong: error modals and banners. */
const ERROR_TEXTS = [/\bError\b/, /^Oops!/]

/** The button an error's dropdown carries (`AlertDropdown.tsx`). */
export const REPORT_ERROR = 'Report Error'

/**
 * How a dropdown's message starts (`alert_dropdown_alert`,
 * `alert_dropdown_warning`): at the start of a label, or after the ", "
 * with which an iPhone joins the labels of one element (the dropdown's
 * icon, then its message). A message can have several lines.
 */
const DROPDOWN_MESSAGE = /(?:^|, )((?:Alert|Warning)! .*)$/s

/**
 * What the dropdowns on a screen say: each label's text from its message
 * prefix on. Empty when no label holds one.
 */
export function dropdownMessages(tree: HierarchyNode): string[] {
  return hierarchyTexts(tree).flatMap(text => {
    const match = DROPDOWN_MESSAGE.exec(text)
    return match == null ? [] : [match[1]]
  })
}

type Bounds = NonNullable<HierarchyNode['bounds']>

const overlap = (a: Bounds, b: Bounds): boolean =>
  a.x < b.x + b.width &&
  b.x < a.x + a.width &&
  a.y < b.y + b.height &&
  b.y < a.y + a.height

/**
 * What is wrong with a screen that must show one error dropdown, whose message
 * holds `expected`. Android lists a button's text on its row and again on its
 * label, so buttons whose bounds overlap are one. Every dropdown opens in the
 * same place, so two with the same message pass as one: `closeErrorDropdown`
 * (rigs/links.ts) closes both.
 */
export function expectedErrorProblems(
  hierarchy: HierarchyNode,
  expected: string
): string[] {
  const problems: string[] = []
  const messages = dropdownMessages(hierarchy)
  if (!messages.some(message => message.includes(expected))) {
    problems.push(`no error dropdown says ${JSON.stringify(expected)}`)
  }
  for (const message of new Set(messages)) {
    if (!message.includes(expected))
      problems.push(`another error dropdown: ${JSON.stringify(message)}`)
  }
  const buttons: Bounds[] = []
  const walk = (node: HierarchyNode): void => {
    if (node.text === REPORT_ERROR && node.bounds != null) {
      const { bounds } = node
      if (!buttons.some(seen => overlap(seen, bounds))) buttons.push(bounds)
    }
    for (const child of node.children ?? []) walk(child)
  }
  walk(hierarchy)
  if (buttons.length > 1) {
    problems.push(`${buttons.length} "${REPORT_ERROR}" buttons on screen`)
  }
  for (const text of errorTexts(hierarchy)) {
    if (text === REPORT_ERROR || text.includes(expected)) continue
    problems.push(`error text on screen: ${JSON.stringify(text)}`)
  }
  return problems
}

/** Every error text on screen. */
export function errorTexts(hierarchy: HierarchyNode): string[] {
  return hierarchyTexts(hierarchy).filter(text =>
    ERROR_TEXTS.some(pattern => pattern.test(text))
  )
}

/**
 * Whether the app is in front. With the device's foreground app id, that
 * id must be the app's. Without it, only an empty screen counts against it:
 * a launcher or home screen shows text too, so that fallback is weak, and
 * the checkpoint's expected selectors are what pin the screen to the app.
 */
export function appInFront(
  hierarchy: HierarchyNode,
  foreground: string | undefined,
  appId: string
): boolean {
  if (foreground != null) return foreground === appId
  return hierarchyTexts(hierarchy).length > 0
}

/**
 * Whether Caddy's access log, read from the offset taken before the app
 * launched, holds a request from the app to any of the stack's servers:
 * login, info or sync. A cleared app talks to info first, before any
 * sign-in. A build that ignored the stack link talks to production instead,
 * and fails here at once. Requests from Node never count: the harness's,
 * and the CLI engine's, which keeps syncing a signed-in account with the
 * stack long after the call that signed it in.
 */
export function pointedAt(accessLog: string, stackUrls: string[]): boolean {
  const hosts = stackUrls.map(url => new URL(url).hostname)
  return accessLog.split('\n').some(line => {
    try {
      const { request } = JSON.parse(line)
      return (
        typeof request?.host === 'string' &&
        hosts.includes(request.host) &&
        !fromNode(userAgentOf(request))
      )
    } catch {
      return false
    }
  })
}
