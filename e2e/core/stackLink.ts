/**
 * The link that points the app at a stack, `edge://e2e/stack?name=<name>`:
 * the one the runner opens as it prepares the app (`stackLink` in
 * e2e/runner/apps.ts, which core may not import). The app saves the stack,
 * says so ("Test stack set: <name>"), and uses it from the next launch.
 * Specs may not spell a link, so a scenario that opens it again takes it
 * from here.
 */
export function stackLinkOf(name: string): string {
  return `edge://e2e/stack?name=${encodeURIComponent(name)}`
}
