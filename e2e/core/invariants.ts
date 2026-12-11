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
 * launched, holds a request to any of the stack's servers: login, info or
 * sync. A cleared app talks to info first, before any sign-in. A build that
 * ignored the stack link talks to production instead, and fails here at once.
 */
export function pointedAt(accessLog: string, stackUrls: string[]): boolean {
  const hosts = stackUrls.map(url => new URL(url).hostname)
  return accessLog
    .split('\n')
    .some(line =>
      hosts.some(
        host => line.includes(`"host":"${host}"`) || line.includes(` ${host} `)
      )
    )
}
