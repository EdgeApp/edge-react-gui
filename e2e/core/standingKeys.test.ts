/**
 * @jest-environment node
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from '@jest/globals'

import { SPEND_COMMANDS } from './cliCalls'
import * as lint from './lint'
import { KEY_COMMANDS, lintStandingSpends } from './lint'
import { type Loaders, validateTree } from './validate'

const SPEC = 'tests/sync/crossDevice/standing.e2e.ts'

let dir: string
let spec: Record<string, unknown>

const loaders: Loaders = {
  spec: () => spec,
  world: () => ({
    accounts: [
      {
        role: 'user',
        ipValidation: 'bypass',
        wallets: [{ type: 'wallet:bitcoin', name: 'Coins' }]
      }
    ]
  })
}

function write(path: string, text: string): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true })
  writeFileSync(join(dir, path), text)
}

/** `validate --strict`'s lines under a rule. */
const hits = (rule: string): string[] =>
  validateTree(dir, true, loaders).problems.filter(line =>
    line.includes(`: ${rule}: `)
  )

/** The scenario's first line takes a standing key. */
const TAKES = `export const go = async (ctx: any) => {
  const wallet = await ctx.standingKeys('wallet:bitcoin')
  await ctx.cli(['get-transactions', \`--wallet-id=\${wallet.walletId}\`])
}
`

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'standing-keys-test-'))
  spec = {
    id: 'sync/crossDevice/standing',
    title: 'A standing wallet',
    kind: 'e2e',
    covers: ['src/thing.ts'],
    surfaces: {
      'ios-app': {
        devices: [
          { role: 'phone', needs: { class: 'ios-phone' }, simulator: 'never' }
        ]
      }
    },
    stack: 'isolated',
    world: 'fresh',
    cli: true,
    apps: ['edge-ios'],
    fixtures: [],
    minutes: 8,
    scenarios: { go: async () => {} }
  }
  write('rigs/tap.ts', 'export const tap = 1\n')
  write('rigs/sendBitcoin.ts', 'export const send = 1\n')
  write('rigs/pay.ts', "export * from './sendBitcoin'\n")
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('the standing-keys lint', () => {
  it('passes a spec that takes a standing key and only reads', () => {
    write(SPEC, `import { tap } from '../../../rigs/tap'\n${TAKES}`)
    expect(hits('standing-spend')).toEqual([])
    expect(hits('standing-keys')).toEqual([])
  })

  it('refuses a rig that sends, imported by the spec or reached through a rig or helper', () => {
    write(SPEC, `${TAKES}import { send } from '../../../rigs/sendBitcoin'\n`)
    expect(hits('standing-spend')).toEqual([
      `${SPEC}:5: standing-spend: imports sendBitcoin, a rig that sends`
    ])
    write(SPEC, `${TAKES}import { send } from '../../../rigs/pay'\n`)
    expect(hits('standing-spend')).toEqual([
      'rigs/pay.ts:1: standing-spend: imports sendBitcoin, a rig that sends'
    ])
    write('rigs/walletShare.ts', 'export const share = 1\n')
    write(SPEC, `${TAKES}import { share } from '../../../rigs/walletShare'\n`)
    expect(hits('standing-spend')).toEqual([
      `${SPEC}:5: standing-spend: imports walletShare, a rig that sends`
    ])
    write(SPEC, `${TAKES}import { go } from './helper'\n`)
    write(
      'tests/sync/crossDevice/helper.ts',
      "\nexport const go = (ctx: any) => ctx.cli(['spend-max'])\n"
    )
    expect(hits('standing-spend')).toEqual([
      'tests/sync/crossDevice/helper.ts:2: standing-spend: names the CLI command spend-max, which spends'
    ])
  })

  it('refuses each command that spends, and each that gives away keys, by file and line', () => {
    for (const command of SPEND_COMMANDS) {
      write(SPEC, `${TAKES}const COMMAND = '${command}'\n`)
      expect(hits('standing-spend')).toEqual([
        `${SPEC}:5: standing-spend: names the CLI command ${command}, which spends`
      ])
    }
    expect([...KEY_COMMANDS]).toEqual(
      expect.arrayContaining(['approve-wallet-share', 'offer-wallet-share'])
    )
    for (const command of KEY_COMMANDS) {
      write(SPEC, `${TAKES}ctx.cli(['${command}'])\n`)
      expect(hits('standing-keys')).toEqual([
        `${SPEC}:5: standing-keys: names the CLI command ${command}, which gives away keys`
      ])
      expect(hits('standing-spend')).toEqual([])
    }
  })

  it('leaves the same spec alone without the call', () => {
    write(
      SPEC,
      "import { send } from '../../../rigs/sendBitcoin'\nctx.cli(['sweep-private-keys'])\nctx.cli(['get-raw-private-key'])\nconst standing = 'standingKeys'\n"
    )
    expect(hits('standing-spend')).toEqual([])
    expect(hits('standing-keys')).toEqual([])
  })

  it('sees the call through any property access, optional chaining included', () => {
    write(SPEC, "ctx?.standingKeys('wallet:bitcoin')\nctx.cli(['spend'])\n")
    expect(hits('standing-spend')).toEqual([
      `${SPEC}:2: standing-spend: names the CLI command spend, which spends`
    ])
  })

  it.each([
    [
      'destructured',
      "const { standingKeys } = ctx\nstandingKeys('wallet:bitcoin')"
    ],
    [
      'destructured in the parameters',
      "export const go = async ({ standingKeys }: any) => standingKeys('wallet:bitcoin')"
    ],
    ['read as an element', "ctx['standingKeys']('wallet:bitcoin')"]
  ])('sees the call %s', (_, call) => {
    write(SPEC, `${call}\nctx.cli(['spend'])\n`)
    expect(hits('standing-spend')).toEqual([
      `${SPEC}:${
        call.split('\n').length + 1
      }: standing-spend: names the CLI command spend, which spends`
    ])
  })

  it('walks a spec whose call is made in a rig or helper it reaches', () => {
    write(
      'rigs/takeStanding.ts',
      "export const takeStanding = (ctx: any) => ctx.standingKeys('wallet:bitcoin')\n"
    )
    write(
      SPEC,
      "import { takeStanding } from '../../../rigs/takeStanding'\nimport { send } from '../../../rigs/sendBitcoin'\n"
    )
    expect(hits('standing-spend')).toEqual([
      `${SPEC}:2: standing-spend: imports sendBitcoin, a rig that sends`
    ])
    write(
      'tests/sync/crossDevice/take.ts',
      "export { takeStanding } from '../../../rigs/takeStanding'\n"
    )
    write(SPEC, "import { takeStanding } from './take'\nctx.cli(['spend'])\n")
    expect(hits('standing-spend')).toEqual([
      `${SPEC}:2: standing-spend: names the CLI command spend, which spends`
    ])
  })

  it('still refuses a spec on a secret world under the secret rules', () => {
    spec = { ...spec, world: 'secret', fixtures: ['secret-one'] }
    write('fixtures/worlds/secret-one/world.ts', '')
    write(
      'fixtures/worlds/secret-one/expected.json',
      '{"capturedAt":"2026-12-20T10:00:00.000Z"}'
    )
    write('fixtures/worlds/secret-one/pin.sha256', `${'ab'.repeat(32)}\n`)
    write(SPEC, `${TAKES}const COMMAND = 'spend'\n`)
    expect(hits('secret-spend')).toEqual([
      `${SPEC}:5: secret-spend: names the CLI command spend, which spends`
    ])
    expect(hits('standing-spend')).toEqual([
      `${SPEC}:5: standing-spend: names the CLI command spend, which spends`
    ])
  })

  it('passes over a spec file that is not there', () => {
    expect(
      lintStandingSpends(dir, [
        { file: join(dir, 'tests/gone.e2e.ts'), spec: spec as any }
      ])
    ).toEqual([])
  })

  it('keeps SPEND_COMMANDS where the lint and ctx.cli both read it', () => {
    expect(lint.SPEND_COMMANDS).toBe(SPEND_COMMANDS)
  })
})
