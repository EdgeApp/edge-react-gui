import type { FakeCouch } from './fakeCouch'

/** A login server's `settings` document, with keys and a field no route may touch. */
export const settingsFixture = (): {
  _id: string
  [field: string]: unknown
} => ({
  _id: 'settings',
  syncApiKey: 'test-sync-key',
  ipApiKey: 'test-ip-key',
  somethingNew: { kept: true }
})

/** The stored `settings` document, without its revision. */
export function storedSettings(couch: FakeCouch): Record<string, unknown> {
  const { _rev, ...doc } = couch.winner('login-settings', 'settings') ?? {
    _id: 'none'
  }
  return doc
}
