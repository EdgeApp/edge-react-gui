import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { goldenPinPath } from '../core/goldens'
import { type Handoff, HARNESS_VERSION } from '../core/harness'

/** The stack's info host, whose request in the access log shows a launch reached the stack. */
export const INFO_HOST = 'info.p01.example.com'

/**
 * A handoff for one iPhone on iOS 26, role `phone`, on stack `p01`, with both apps,
 * the `hello` world restored into `<dir>/hello` and the run in `<dir>/run`.
 */
export function makeHandoff(dir: string, over: Partial<Handoff> = {}): Handoff {
  return {
    version: HARNESS_VERSION,
    devices: {
      phone: {
        id: 'device-1',
        deviceClass: 'ios-phone',
        lease: 'lease-1',
        os: 'ios',
        osMajor: 26
      }
    },
    apps: { 'edge-ios': 'test.edge.ios', 'edge-android': 'test.edge.android' },
    stack: {
      name: 'p01',
      hosts: {
        login: 'https://login.p01.example.com',
        sync: 'https://sync.p01.example.com',
        info: `https://${INFO_HOST}`,
        control: 'https://control.p01.example.com'
      },
      control: { url: 'https://control.p01.example.com', token: 'tok' },
      commits: {}
    },
    composition: {},
    fixtures: { hello: join(dir, 'hello') },
    runDir: join(dir, 'run'),
    ...over
  }
}

/** An `e2e` directory at `<dir>/e2e` with a `goldens.json` and no pins yet. */
export function makeE2eDir(dir: string): string {
  const e2eDir = join(dir, 'e2e')
  mkdirSync(e2eDir, { recursive: true })
  writeFileSync(
    join(e2eDir, 'goldens.json'),
    JSON.stringify({ directory: 'edge', parents: {} })
  )
  return e2eDir
}

/** Commits a golden's pin: the SHA-256 of `bytes`, in `<e2eDir>/goldens/edge/`. */
export function writePin(e2eDir: string, key: string, bytes: Uint8Array): void {
  const path = join(e2eDir, goldenPinPath('edge', key))
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, createHash('sha256').update(bytes).digest('hex') + '\n')
}

/** Hands a golden's image as the runner would: `<goldensDir>/<key>.png`. */
export function writeGolden(
  goldensDir: string,
  key: string,
  bytes: Uint8Array
): string {
  const path = join(goldensDir, `${key}.png`)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, bytes)
  return path
}
