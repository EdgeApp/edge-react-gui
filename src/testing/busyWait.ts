/** Keeps the JavaScript thread busy for `ms`, as a slow render does. */
export function busyWait(ms: number): void {
  const end = Date.now() + ms
  while (Date.now() < end) {
    // Nothing else may run meanwhile.
  }
}
