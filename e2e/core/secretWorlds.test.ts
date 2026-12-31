/**
 * @jest-environment node
 */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from '@jest/globals'

import { KEY_COMMANDS, lintSecretSpends, SPEND_COMMANDS } from './lint'
import { findSpecFiles, type Loaders, validateTree } from './validate'
import { isUtcTime, readWorldPin } from './worlds'

const SHA = 'ab'.repeat(32)
const SPEC = 'tests/cat/feature/thing.e2e.ts'
const PREFIX = `${SPEC}: `

let dir: string
let spec: Record<string, unknown>
/** World → what its `world.ts` exports. */
let declared: Record<string, unknown>

const loaders: Loaders = {
  spec: () => spec,
  world: path => declared[path.split('/').at(-2) ?? '']
}

function write(path: string, text: string): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true })
  writeFileSync(join(dir, path), text)
}

const account = (over: object = {}): object => ({
  role: 'user',
  ipValidation: 'bypass',
  wallets: [{ type: 'wallet:bitcoin', name: 'Coins' }],
  ...over
})

/** Writes a secret world as `world capture` and its author leave it. */
function writeSecret(world: string, accounts = [account()]): string {
  const at = `fixtures/worlds/${world}`
  declared[world] = { accounts }
  write(`${at}/world.ts`, '')
  write(`${at}/expected.json`, '{"capturedAt":"2026-12-20T10:00:00.000Z"}')
  write(`${at}/pin.sha256`, `${SHA}\n`)
  return at
}

const problems = (): string[] => validateTree(dir, false, loaders).problems
/** The lint's hits on the fixture spec and its rigs. */
const spends = (): string[] =>
  validateTree(dir, true, loaders).problems.filter(line =>
    line.includes('secret-spend')
  )

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'secret-worlds-test-'))
  declared = {}
  spec = {
    id: 'cat/feature/thing',
    title: 'A thing',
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
    world: 'secret',
    cli: true,
    apps: ['edge-ios'],
    fixtures: ['secret-one'],
    minutes: 2,
    scenarios: { go: async () => {} }
  }
  write(SPEC, '')
  writeSecret('secret-one')
  // A public world, as `hello` is:
  declared.open = { accounts: [account({ username: 'u', password: 'p' })] }
  write('fixtures/worlds/open/world.ts', '')
  write('fixtures/worlds/open/accounts.json', '{}')
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('validate, on a secret world', () => {
  it('accepts its declaration, expectations and pin', () => {
    expect(problems()).toEqual([])
    // Finder's own file is git's to ignore:
    write('fixtures/worlds/secret-one/.DS_Store', '')
    expect(problems()).toEqual([])
  })

  it('refuses any other file or directory, by name', () => {
    const at = 'fixtures/worlds/secret-one'
    write(`${at}/accounts.json`, '{}')
    write(`${at}/couch/login-logins.jsonl`, '')
    write(`${at}/notes.md`, '')
    expect(problems()).toEqual(
      ['accounts.json', 'couch/', 'notes.md'].map(
        name =>
          `${PREFIX}fixture secret-one is secret, so ${name} may not be in the checkout`
      )
    )
    rmSync(join(dir, at), { recursive: true })
    writeSecret('secret-one')
    rmSync(join(dir, at, 'pin.sha256'))
    write(`${at}/pin.sha256/x`, '')
    expect(() => problems()).not.toThrow()
    expect(problems()[0]).toContain('pin.sha256/ may not be in the checkout')
  })

  it('refuses credentials and an enforce account in world.ts', () => {
    writeSecret('secret-one', [
      account({ username: 'u', password: 'hunter2', pin: '1234' }),
      account({ ipValidation: 'enforce' })
    ])
    const where = `${PREFIX}fixture secret-one's world.ts`
    const found = problems()
    expect(found).toEqual([
      `${where} accounts[0] is secret, so it may not give a username`,
      `${where} accounts[0] is secret, so it may not give a password`,
      `${where} accounts[0] is secret, so it may not give a pin`,
      `${where} accounts[1] needs ipValidation: 'bypass'`
    ])
    writeSecret('secret-one', [
      account({ role: '', wallets: [{ type: 'wallet:bitcoin' }] })
    ])
    expect(problems()).toEqual([
      `${where} accounts[0] needs a role`,
      `${where} accounts[0] needs wallets, each with a type and a name`
    ])
    expect(found.join()).not.toContain('hunter2')
    declared['secret-one'] = {}
    expect(problems()).toEqual([`${where} declares no accounts`])
  })

  it('refuses an expected.json with no capturedAt, or a bad one', () => {
    const path = 'fixtures/worlds/secret-one/expected.json'
    const needs = [
      `${PREFIX}fixture secret-one has an expected.json without capturedAt, an ISO UTC time`
    ]
    for (const text of [
      '{}',
      'null',
      '{"capturedAt":"2026-12-20"}',
      '{"capturedAt":"2026-12-20T10:00:00+02:00"}',
      '{"capturedAt":"2026-13-40T10:00:00Z"}'
    ]) {
      write(path, text)
      expect(problems()).toEqual(needs)
    }
    write(path, '{')
    expect(problems()).toEqual([
      `${PREFIX}fixture secret-one has an expected.json that is not JSON`
    ])
    rmSync(join(dir, path))
    expect(problems()).toEqual([
      `${PREFIX}fixture secret-one has no expected.json`
    ])
    expect(isUtcTime('2026-12-20T10:00:00Z')).toBe(true)
  })

  it('refuses a missing pin, or one that is no SHA-256', () => {
    const path = 'fixtures/worlds/secret-one/pin.sha256'
    const needs = [
      `${PREFIX}fixture secret-one's pin.sha256 holds no SHA-256: run world capture`
    ]
    for (const text of ['', 'abc\n', `${SHA.toUpperCase()}\n`, `${SHA}\n\n`]) {
      write(path, text)
      expect(problems()).toEqual(needs)
    }
    rmSync(join(dir, path))
    expect(problems()).toEqual(needs)
    write(path, SHA)
    expect(readWorldPin(join(dir, 'fixtures/worlds/secret-one'))).toBe(SHA)
  })

  it('holds a secret directory that no spec names to the same refusal', () => {
    // Only a pin: a capture whose author has not written it up.
    write('fixtures/worlds/secret-two/pin.sha256', `${SHA}\n`)
    expect(problems()).toEqual([])
    write('fixtures/worlds/secret-two/couch/sync_store.jsonl', '')
    write('fixtures/worlds/secret-three/accounts.json', '{}')
    writeSecret('secret-four', [account({ password: 'hunter2' })])
    expect(problems()).toEqual([
      "fixture secret-four's world.ts accounts[0] is secret, so it may not give a password",
      'fixture secret-three is secret, so accounts.json may not be in the checkout',
      'fixture secret-two is secret, so couch/ may not be in the checkout'
    ])
    rmSync(join(dir, 'fixtures'), { recursive: true })
    spec = { ...spec, world: 'fresh', fixtures: [] }
    expect(problems()).toEqual([])
  })

  it('says so when an unnamed world.ts does not load', () => {
    writeSecret('secret-two')
    const report = validateTree(dir, false, {
      ...loaders,
      world: path => {
        if (path.includes('secret-two')) throw new Error('bad world')
        return loaders.world(path)
      }
    })
    expect(report.problems).toEqual([
      'fixture secret-two: world.ts does not load: Error: bad world'
    ])
  })

  it("needs world: 'secret' exactly when the fixtures are secret worlds", () => {
    const needs = `${PREFIX}world 'secret' needs fixtures that name secret worlds, and no other world`
    for (const fixtures of [undefined, [], ['open'], ['secret-one', 'open']]) {
      spec = { ...spec, fixtures }
      expect(problems()).toEqual([needs])
    }
    spec = { ...spec, world: 'fixture', fixtures: ['open', 'secret-one'] }
    expect(problems()).toEqual([
      `${PREFIX}fixture secret-one needs world: 'secret'`
    ])
    spec = { ...spec, fixtures: ['open'] }
    expect(problems()).toEqual([])
  })
})

describe('the no-spend lint', () => {
  beforeEach(() => {
    write('rigs/launch.ts', "import { tap } from './tap'\nexport { tap }\n")
    write('rigs/tap.ts', 'export const tap = 1\n')
    write('rigs/swap.ts', 'export const swap = 1\n')
    write('rigs/sendBitcoin.ts', 'export const send = 1\n')
    write(
      'rigs/pay.ts',
      "import { tap } from './tap'\n\nexport * from './sendBitcoin'\nexport { tap }\n"
    )
  })

  const READS = `import { tap } from '../../../rigs/launch'
export const go = async (ctx: any) => {
  await ctx.cli(['get-transactions', '--limit=0'])
  await ctx.device('phone').tapOn({ text: 'Spend' })
  return 'a, b'.split(',').concat(String(tap))
}
`

  it('passes a spec that only reads a secret world', () => {
    write(SPEC, READS)
    expect(spends()).toEqual([])
  })

  it('refuses a fixture spec with a send step, through any rig that sends', () => {
    const imports: Array<[string, string]> = [
      ["import { swap } from '../../../rigs/swap'", 'swap'],
      ["import { send } from '../../../rigs/sendBitcoin'", 'sendBitcoin'],
      ["export * from '../../../rigs/sendBitcoin.ts'", 'sendBitcoin.ts'],
      ["const { swap } = require('../../../rigs/swap')", 'swap'],
      ["const rig = import('../../../rigs/swap')", 'swap'],
      ["import rig = require('../../../rigs/stakeAll')", 'stakeAll'],
      ["import { all } from '../../../rigs/sweep/all'", 'all'],
      ["import { share } from '../../../rigs/walletShare'", 'walletShare']
    ]
    for (const [line, rig] of imports) {
      write(SPEC, `${READS}${line}\n`)
      expect(spends()).toEqual([
        `${SPEC}:7: secret-spend: imports ${rig}, a rig that sends`
      ])
    }
  })

  it('refuses a rig, or a helper beside the spec, that reaches one', () => {
    write(SPEC, "import { send } from '../../../rigs/pay'\n")
    expect(spends()).toEqual([
      'rigs/pay.ts:3: secret-spend: imports sendBitcoin, a rig that sends'
    ])
    write(SPEC, "import { go } from './helper'\n")
    write(
      'tests/cat/feature/helper.ts',
      "import { swap } from '../../../rigs/swap'\n"
    )
    expect(spends()).toEqual([
      'tests/cat/feature/helper.ts:1: secret-spend: imports swap, a rig that sends'
    ])
  })

  it('refuses each CLI command that spends, wherever its name is', () => {
    for (const command of SPEND_COMMANDS) {
      const hit = (line: number): string =>
        `${SPEC}:${line}: secret-spend: names the CLI command ${command}, which spends`
      write(SPEC, `\nexport const go = (ctx: any) => ctx.cli(['${command}'])\n`)
      expect(spends()).toEqual([hit(2)])
      write(SPEC, `cliOk(ctx, [\`${command}\`, '--x'], asAny)\n`)
      expect(spends()).toEqual([hit(1)])
      write(SPEC, `const COMMAND = '${command}'\nctx.cli([COMMAND])\n`)
      expect(spends()).toEqual([hit(1)])
    }
  })

  it('refuses each CLI command that gives away keys, under its own rule', () => {
    const keyHits = (): string[] =>
      validateTree(dir, true, loaders).problems.filter(line =>
        line.includes('secret-keys')
      )
    for (const command of [
      'get-display-private-key',
      'get-raw-private-key',
      'all-keys',
      'get-wallet-info',
      'get-login-key',
      'otp-key',
      'approve-login-request',
      'approve-wallet-share',
      'offer-wallet-share'
    ]) {
      expect(KEY_COMMANDS.has(command)).toBe(true)
    }
    for (const command of KEY_COMMANDS) {
      const hit = (line: number): string =>
        `${SPEC}:${line}: secret-keys: names the CLI command ${command}, which gives away keys`
      write(SPEC, `\nexport const go = (ctx: any) => ctx.cli(['${command}'])\n`)
      expect(keyHits()).toEqual([hit(2)])
      expect(spends()).toEqual([])
      write(SPEC, `const COMMAND = '${command}'\nctx.cli([COMMAND])\n`)
      expect(keyHits()).toEqual([hit(1)])
    }
    spec = { ...spec, world: 'fixture', fixtures: ['open'] }
    write(SPEC, "ctx.cli(['get-raw-private-key'])\n")
    expect(keyHits()).toEqual([])
  })

  it('leaves the same spec on a public world alone', () => {
    spec = { ...spec, world: 'fixture', fixtures: ['open'] }
    write(SPEC, "import '../../../rigs/swap'\nctx.cli(['spend'])\n")
    expect(spends()).toEqual([])
  })

  it('passes over a module it cannot find, and core/', () => {
    write('core/steps.ts', "export const COMMAND = 'spend'\n")
    write(
      SPEC,
      "import { COMMAND } from '../../../core/steps'\nimport './gone'\n"
    )
    expect(spends()).toEqual([])
  })
})

describe('this checkout', () => {
  const e2eDir = join(__dirname, '..')

  it('has a swap rig that the lint refuses a secret spec', () => {
    const file = findSpecFiles(e2eDir).find(path =>
      readFileSync(path, 'utf8').includes("rigs/swap'")
    )
    expect(file).toBeDefined()
    const hits = lintSecretSpends(e2eDir, [
      { file: file ?? '', spec: { ...spec, fixtures: ['secret-one'] } as any }
    ])
    expect(hits.map(({ text }) => text)).toContain(
      'imports swap, a rig that sends'
    )
  })

  it("names only the CLI's own commands as ones that spend or give away keys", () => {
    const { commands } = require('../../src/cli/generated/commands.json')
    const names = commands.map(({ command }: { command: string }) => command)
    expect(names).toEqual(expect.arrayContaining([...SPEND_COMMANDS]))
    expect(names).toEqual(expect.arrayContaining([...KEY_COMMANDS]))
  })
})
