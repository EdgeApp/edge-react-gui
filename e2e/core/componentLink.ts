/**
 * The link that launches the app with one component on screen,
 * `edge://e2e/component?name=<name>`, the only place it is spelled. The names
 * are `componentFixtures`' in `src/testing/fixtures/index.ts`. The app reads
 * it only as it launches, so `launchComponent` closes the app first.
 */
export function componentLinkOf(name: string): string {
  return `edge://e2e/component?name=${encodeURIComponent(name)}`
}

/** The title `ComponentTestScreen` shows above a fixture, once it has mounted. */
export function componentTitleOf(name: string): string {
  return `Component test: ${name}`
}
