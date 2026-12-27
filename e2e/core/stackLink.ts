/**
 * The link that points the app at a stack, `edge://e2e/stack?name=<name>`,
 * the only place it is spelled: the runner's `pointAtStack` opens it as it
 * prepares the app, and a scenario that opens it again takes it from here,
 * since specs may not spell a link. The app saves the stack, says so
 * ("Test stack set: <name>"), and uses it from the next launch.
 */
export function stackLinkOf(name: string): string {
  return `edge://e2e/stack?name=${encodeURIComponent(name)}`
}
