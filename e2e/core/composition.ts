/**
 * How result.json and `ctx.composition` name a module pinned from npm:
 * `npm:<version>`. Any other value is the commit the module was built from.
 */
export const NPM_PIN = 'npm:'

/**
 * Whether the app was built with `module` from npm: named `npm:<version>`,
 * or absent, which leaves it on the release this checkout's package.json
 * pins.
 */
export function npmPinned(
  composition: Record<string, string>,
  module: string
): boolean {
  const pin = composition[module]
  return pin == null || pin.startsWith(NPM_PIN)
}
