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
 * Whether the app is in front. The normalized hierarchy holds only the
 * foreground app's elements, so an empty one means the app is not showing:
 * it crashed, or the device is on its home screen.
 */
export function appInFront(hierarchy: HierarchyNode): boolean {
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
