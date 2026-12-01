import { type HierarchyNode, hierarchyTexts } from './device'

/** Texts Edge shows only when something went wrong: error modals and banners. */
const ERROR_TEXTS = [/\bError\b/, /^Oops!/]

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
 * launched, holds a request to the stack's login host. A build that ignored
 * the stack link talks to production instead, and fails here at once.
 */
export function pointedAt(accessLog: string, loginUrl: string): boolean {
  const host = new URL(loginUrl).hostname
  return accessLog
    .split('\n')
    .some(
      line => line.includes(`"host":"${host}"`) || line.includes(` ${host} `)
    )
}
