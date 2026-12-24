import { describe, expect, it } from '@jest/globals'
import fs from 'fs'
import path from 'path'

import {
  asMergeableKeys,
  deepMerge,
  dropOverlaidPlugins,
  mergeKeysOverlay,
  mergePluginInit,
  nestGlobalKeys,
  redactValue,
  resolvePluginMaps
} from '../configKeysMerge'
import { asConfigJson, asKeysJson, GLOBAL_KEY_NAMES } from '../configKeysSchema'

describe('asMergeableKeys', () => {
  it('accepts a partial overlay without defaulting absent fields', () => {
    const payload = { guiApiKeys: { changelly: { apiKey: 'k' } } }
    expect(asMergeableKeys(payload)).toEqual(payload)
    expect(asMergeableKeys({})).toEqual({})
  })

  it('rejects a payload that is not an object', () => {
    expect(() => asMergeableKeys(null)).toThrow('not an object')
    expect(() => asMergeableKeys('nope')).toThrow('not an object')
    expect(() => asMergeableKeys([])).toThrow('not an object')
  })

  it('rejects a plugin map that would replace the baked-in map', () => {
    // deepMerge replaces instead of merging when the sides disagree on type, so
    // any of these would drop every baked-in secret in that map.
    expect(() => asMergeableKeys({ guiApiKeys: null })).toThrow('guiApiKeys')
    expect(() => asMergeableKeys({ guiApiKeys: 'oops' })).toThrow('guiApiKeys')
    expect(() => asMergeableKeys({ rampPlugins: [] })).toThrow('rampPlugins')
  })

  it('rejects __proto__ on the overlay and nested maps', () => {
    expect(() => asMergeableKeys(JSON.parse('{"__proto__":{"x":1}}'))).toThrow(
      'forbidden key'
    )
    expect(() =>
      asMergeableKeys(JSON.parse('{"guiApiKeys":{"__proto__":{"x":1}}}'))
    ).toThrow('forbidden key')
  })
})

describe('deepMerge', () => {
  it('merges plain objects recursively with the keys side winning', () => {
    const config = { a: 1, b: { x: 1, y: 1 }, c: 'config' }
    const keys = { b: { y: 2, z: 2 }, c: 'keys' }
    expect(deepMerge(config, keys)).toEqual({
      a: 1,
      b: { x: 1, y: 2, z: 2 },
      c: 'keys'
    })
  })

  it('returns the defined side when the other is undefined', () => {
    expect(deepMerge(undefined, { a: 1 })).toEqual({ a: 1 })
    expect(deepMerge({ a: 1 }, undefined)).toEqual({ a: 1 })
  })

  it('replaces arrays and primitives wholesale', () => {
    expect(deepMerge([1, 2], [3])).toEqual([3])
    expect(deepMerge('a', 'b')).toBe('b')
  })

  it('skips __proto__, constructor, and prototype overlay keys', () => {
    const overlay = JSON.parse('{"__proto__":{"polluted":true},"a":1}')
    const merged = deepMerge({ a: 0 }, overlay) as Record<string, unknown>
    expect(merged.a).toBe(1)
    expect(Object.prototype.hasOwnProperty.call(merged, 'polluted')).toBe(false)
    expect((merged as { polluted?: boolean }).polluted).toBeUndefined()
  })
})

describe('a keys overlay never destroys a baked value', () => {
  // A remote infoRollup overlay or a stale disk cache can carry `false`, `{}`
  // or junk for a plugin. None of it may wipe the credential that shipped in
  // the build: only config.json disables a plugin.
  it.each([
    ['false', false],
    ['null', null],
    ['an empty object', {}],
    ['a stray string', 'oops'],
    ['a stray number', 0],
    ['undefined', undefined]
  ])('mergeKeysOverlay ignores %s', (_label, overlay) => {
    expect(mergeKeysOverlay({ apiKey: 'baked' }, overlay)).toEqual({
      apiKey: 'baked'
    })
  })

  it.each([
    ['null', null],
    ['an empty string', ''],
    ['false', false],
    ['undefined', undefined]
  ])('mergeKeysOverlay will not blank a baked leaf secret with %s', (_l, o) => {
    // globalKeys.* are plain strings, so the object-level guard above does not
    // cover them: the leaf needs its own protection.
    expect(
      mergeKeysOverlay({ COINGECKO_API_KEY: 'baked' }, { COINGECKO_API_KEY: o })
    ).toEqual({ COINGECKO_API_KEY: 'baked' })
    expect(mergeKeysOverlay('baked', o)).toBe('baked')
  })

  it('mergeKeysOverlay still replaces a leaf with a real value', () => {
    expect(
      mergeKeysOverlay(
        { COINGECKO_API_KEY: 'baked' },
        { COINGECKO_API_KEY: 'fresh' }
      )
    ).toEqual({ COINGECKO_API_KEY: 'fresh' })
  })

  it('mergeKeysOverlay still lets a real value win', () => {
    expect(mergeKeysOverlay({ apiKey: 'baked' }, { apiKey: 'fresh' })).toEqual({
      apiKey: 'fresh'
    })
    expect(mergeKeysOverlay({ apiKey: 'baked' }, { other: 'x' })).toEqual({
      apiKey: 'baked',
      other: 'x'
    })
  })

  it('survives the full overlay path for one plugin', () => {
    const baked = { swapPlugins: { changenow: { apiKey: 'baked' } } }
    const merged = mergeKeysOverlay(baked, {
      swapPlugins: { changenow: false }
    }) as { swapPlugins: { changenow: unknown } }
    expect(merged.swapPlugins.changenow).toEqual({ apiKey: 'baked' })

    // and the resolved plugin init is still a usable options object, not a
    // bare boolean that every provider loader skips
    expect(mergePluginInit(true, merged.swapPlugins.changenow)).toEqual({
      apiKey: 'baked'
    })
  })

  it('mergePluginInit ignores false and null from the keys side', () => {
    expect(mergePluginInit(true, false)).toBe(true)
    expect(mergePluginInit(true, null)).toBe(true)
    expect(mergePluginInit({ partnerId: 'p' }, false)).toEqual({
      partnerId: 'p'
    })
  })

  it('mergePluginInit treats a keys-side {} as an empty init', () => {
    // `true` + `{}` is "enabled with defaults", which splitEnvJson writes for
    // plugins whose options are all optional. A bare `true` would be skipped by
    // every ramp and provider loader.
    expect(mergePluginInit(true, {})).toEqual({})
    // Merged into an existing object, `{}` changes nothing:
    expect(mergePluginInit({ partnerId: 'p' }, {})).toEqual({ partnerId: 'p' })
    // And it still cannot enable a plugin that config.json disabled:
    expect(mergePluginInit(false, {})).toBe(false)
  })

  it('config.json can still disable a plugin', () => {
    expect(mergePluginInit(false, { apiKey: 'fresh' })).toBe(false)
  })
})

describe('dropOverlaidPlugins', () => {
  it('drops, from all four plugin maps, only an entry the overlay fills', () => {
    const maps = ['corePlugins', 'swapPlugins', 'guiApiKeys', 'rampPlugins']
    const inits = (): Record<string, unknown> => ({
      overlaid: { apiKey: 'baked-1' },
      empty: { apiKey: 'baked-2' },
      off: { apiKey: 'baked-3' },
      unnamed: { apiKey: 'baked-4' }
    })
    const baked = {
      EDGE_API_KEY: 'baked-5',
      ...Object.fromEntries(maps.map(name => [name, inits()]))
    }
    const overlay = Object.fromEntries(
      maps.map(name => [
        name,
        {
          overlaid: { apiUrl: 'https://other.example' },
          empty: {},
          off: false,
          added: { apiKey: 'k' }
        }
      ])
    )
    const { overlaid: _overlaid, ...kept } = inits()
    expect(dropOverlaidPlugins(baked, overlay)).toEqual({
      EDGE_API_KEY: 'baked-5',
      ...Object.fromEntries(maps.map(name => [name, kept]))
    })
    // The baked-in keys themselves are untouched, and stay whole without an
    // overlay:
    expect(baked).toMatchObject({ rampPlugins: inits() })
    expect(dropOverlaidPlugins(baked, {})).toEqual(baked)
  })
})

describe('deepMerge keeps deploy-override semantics', () => {
  // scripts/deploy.ts merges a branch override block over a config file, where
  // `false` is exactly how a branch turns a plugin or flag off. That is the
  // opposite of the keys-overlay rule above, which is why they are separate.
  it('lets a branch override disable a plugin with false', () => {
    const file = { guiApiKeys: { banxa: true, phaze: true } }
    const overrides = { guiApiKeys: { phaze: false } }
    expect(deepMerge(file, overrides)).toEqual({
      guiApiKeys: { banxa: true, phaze: false }
    })
  })

  it('lets a branch override flip a boolean flag either way', () => {
    expect(
      deepMerge({ ENABLE_VISA_PROGRAM: false }, { ENABLE_VISA_PROGRAM: true })
    ).toEqual({
      ENABLE_VISA_PROGRAM: true
    })
    expect(
      deepMerge({ ENABLE_VISA_PROGRAM: true }, { ENABLE_VISA_PROGRAM: false })
    ).toEqual({
      ENABLE_VISA_PROGRAM: false
    })
  })
})

describe('nestGlobalKeys', () => {
  it('moves flat partner keys under globalKeys', () => {
    const nested = nestGlobalKeys({
      EDGE_API_KEY: 'secret',
      COINGECKO_API_KEY: 'cg',
      AZTECO_API_KEY: 'az'
    })
    expect(nested.EDGE_API_KEY).toBe('secret')
    expect(
      Object.prototype.hasOwnProperty.call(nested, 'COINGECKO_API_KEY')
    ).toBe(false)
    expect(nested.globalKeys.COINGECKO_API_KEY).toBe('cg')
    expect(nested.globalKeys.AZTECO_API_KEY).toBe('az')
  })

  it('prefers an existing nested value over a flat duplicate', () => {
    const nested = nestGlobalKeys({
      IP_API_KEY: 'flat',
      globalKeys: { IP_API_KEY: 'nested' }
    })
    expect(nested.globalKeys.IP_API_KEY).toBe('nested')
  })

  it('lets a real flat value win over an empty nested slot', () => {
    // `asGlobalKeys` defaults every missing field to '', so a keys.json that
    // has been through a cleaner-config round-trip (which `npm run prepare`
    // performs) carries a full globalKeys block of empty strings. Those must
    // not shadow the real values still sitting flat at the top level.
    const nested = nestGlobalKeys({
      COINGECKO_API_KEY: 'cg-real',
      IP_API_KEY: 'ip-real',
      globalKeys: {
        COINGECKO_API_KEY: '',
        IP_API_KEY: '',
        WALLETCONNECT_PROJECT_ID: 'wc-real'
      }
    })
    expect(nested.globalKeys.COINGECKO_API_KEY).toBe('cg-real')
    expect(nested.globalKeys.IP_API_KEY).toBe('ip-real')
    expect(nested.globalKeys.WALLETCONNECT_PROJECT_ID).toBe('wc-real')
  })

  it('ignores an undefined flat field', () => {
    // `asKeysJson` cleans absent legacy flat fields to undefined.
    const nested = nestGlobalKeys({
      IP_API_KEY: undefined,
      globalKeys: { IP_API_KEY: 'nested' }
    })
    expect(nested.globalKeys.IP_API_KEY).toBe('nested')
  })

  it('lets a real flat value win over a null nested slot', () => {
    const nested = nestGlobalKeys({
      IP_API_KEY: 'ip-real',
      globalKeys: { IP_API_KEY: null }
    })
    expect(nested.globalKeys.IP_API_KEY).toBe('ip-real')
  })
})

describe('resolvePluginMaps', () => {
  it('uses the keys object when config enables a plugin with true', () => {
    const config = { corePlugins: { bitcoin: true } }
    const keys = { corePlugins: { bitcoin: { nowNodesApiKey: 'abc' } } }
    const maps = resolvePluginMaps(config as any, keys)
    expect(maps.corePlugins.bitcoin).toEqual({ nowNodesApiKey: 'abc' })
  })

  it('keeps true when config is true and keys has no entry', () => {
    const config = { corePlugins: { bitcoin: true } }
    const maps = resolvePluginMaps(config as any, {})
    expect(maps.corePlugins.bitcoin).toBe(true)
  })

  it('keeps a disabled (false) core plugin disabled despite secrets', () => {
    const config = { corePlugins: { bitcoin: false } }
    const keys = { corePlugins: { bitcoin: { nowNodesApiKey: 'abc' } } }
    const maps = resolvePluginMaps(config as any, keys)
    expect(maps.corePlugins.bitcoin).toBe(false)
  })

  it('never lets a false keys value disable a plugin', () => {
    // Keys (remote appKeys, cache, or keys.json) carry secrets, not kill
    // switches. Only config.json can turn a plugin off.
    const config = {
      corePlugins: { bitcoin: true },
      swapPlugins: { thorchain: true },
      guiApiKeys: { banxa: true }
    }
    const keys = {
      corePlugins: { bitcoin: false },
      swapPlugins: { thorchain: false },
      guiApiKeys: { banxa: false },
      rampPlugins: { infinite: false }
    }
    const maps = resolvePluginMaps(config as any, keys)
    expect(maps.corePlugins.bitcoin).toBe(true)
    expect(maps.swapPlugins.thorchain).toBe(true)
    expect(maps.guiApiKeys.banxa).toBe(true)
    expect(maps.rampPlugins.infinite).toBeUndefined()
  })

  it('keeps a ramp plugin enabled with defaults when keys hold {}', () => {
    const config = { rampPlugins: { bitsofgold: true, libertyx: true } }
    const keys = { rampPlugins: { bitsofgold: {}, libertyx: {} } }
    const maps = resolvePluginMaps(config as any, keys)
    expect(maps.rampPlugins.bitsofgold).toEqual({})
    expect(maps.rampPlugins.libertyx).toEqual({})
  })

  it('still drops a plugin a remote layer withholds with {}', () => {
    // info-tester's lowest layer answers `simplex: {}` to mean "not for this
    // key". The overlay treats that as no opinion, so with nothing baked the
    // plugin stays a bare `true`, which the loaders skip, rather than becoming
    // an empty init its options cleaner would reject.
    const baked = { rampPlugins: { banxa: { apiKey: 'b' } } }
    const overlay = { rampPlugins: { simplex: {}, banxa: {} } }
    const merged = mergeKeysOverlay(baked, overlay) as Record<string, unknown>
    const config = { rampPlugins: { simplex: true, banxa: true } }
    const maps = resolvePluginMaps(config as any, merged)
    expect(maps.rampPlugins.simplex).toBe(true)
    expect(maps.rampPlugins.banxa).toEqual({ apiKey: 'b' })
  })

  it('uses keys alone when config omits the plugin id', () => {
    const keys = {
      guiApiKeys: { banxa: { apiKey: 'def' } },
      rampPlugins: { infinite: { orgId: 'org_1' } }
    }
    const maps = resolvePluginMaps({} as any, keys)
    expect(maps.guiApiKeys.banxa).toEqual({ apiKey: 'def' })
    expect(maps.rampPlugins.infinite).toEqual({ orgId: 'org_1' })
  })

  it('does not steal currency or swap ids out of guiApiKeys', () => {
    const config = {
      corePlugins: { bitcoin: true },
      swapPlugins: { thorchain: true },
      guiApiKeys: { banxa: true }
    }
    const keys = {
      corePlugins: { bitcoin: { nowNodesApiKey: 'abc' } },
      swapPlugins: { thorchain: { ninerealmsClientId: 'xyz' } },
      guiApiKeys: { banxa: { apiKey: 'def' } }
    }
    const maps = resolvePluginMaps(config as any, keys)
    expect(Object.keys(maps.guiApiKeys)).toEqual(['banxa'])
    expect(maps.guiApiKeys.banxa).toEqual({ apiKey: 'def' })
    expect(maps.corePlugins.bitcoin).toEqual({ nowNodesApiKey: 'abc' })
    expect(maps.swapPlugins.thorchain).toEqual({ ninerealmsClientId: 'xyz' })
  })

  it('takes the full swap init object from keys when config is true', () => {
    const config = { swapPlugins: { changelly: true } }
    const keys = {
      swapPlugins: { changelly: { partnerId: 'edge', apiKey: 'hunter2' } }
    }
    const maps = resolvePluginMaps(config as any, keys)
    expect(maps.swapPlugins.changelly).toEqual({
      partnerId: 'edge',
      apiKey: 'hunter2'
    })
  })
})

describe('redaction', () => {
  it('redactValue recursively truncates every string', () => {
    const input = {
      apiKey: 'longsecretvalue',
      nested: { token: 'anothersecret', list: ['itemvaluelong'] },
      count: 42,
      enabled: true
    }
    expect(redactValue(input)).toEqual({
      apiKey: 'longsecr',
      nested: { token: 'anothers', list: ['itemvalu'] },
      count: 42,
      enabled: true
    })
  })
})

const PLUGIN_MAPS = [
  'corePlugins',
  'swapPlugins',
  'guiApiKeys',
  'rampPlugins'
] as const

/** Retired providers that must not appear in either file. */
const DROPPED_PROVIDERS = ['bity', 'ionia', 'ionia-staging', 'kado', 'kadoOtc']

/**
 * Invariants on the real split outputs. Skipped when the files are absent
 * (CI without local secrets); developers and Jenkins checkouts that ship
 * config.json / keys.json exercise them.
 */
describe('config.json and keys.json', () => {
  const root = path.join(__dirname, '../..')
  const configPath = path.join(root, 'config.json')
  const keysPath = path.join(root, 'keys.json')
  const present = fs.existsSync(configPath) && fs.existsSync(keysPath)

  const config: Record<string, unknown> = present
    ? JSON.parse(fs.readFileSync(configPath, 'utf8'))
    : {}
  const keys: Record<string, unknown> = present
    ? JSON.parse(fs.readFileSync(keysPath, 'utf8'))
    : {}

  const itIfPresent = present ? it : it.skip

  itIfPresent('parse with asConfigJson / asKeysJson', () => {
    expect(() => asConfigJson.withRest(config)).not.toThrow()
    expect(() => asKeysJson.withRest(keys)).not.toThrow()
  })

  it('does not default absent legacy flat partner keys', () => {
    // The `cleaner-config` round-trip in `scripts/configure.ts` writes the
    // cleaned object back to keys.json, so defaulted flat fields would
    // duplicate every `globalKeys` entry at the top level.
    const cleaned = asKeysJson.withRest({}) as unknown as Record<
      string,
      unknown
    >
    for (const key of GLOBAL_KEY_NAMES) {
      expect({ key, value: cleaned[key] }).toEqual({ key, value: undefined })
    }
    expect(JSON.parse(JSON.stringify(cleaned))).not.toHaveProperty(
      'COINGECKO_API_KEY'
    )
  })

  itIfPresent('keeps only boolean flags in config plugin maps', () => {
    for (const mapName of PLUGIN_MAPS) {
      const map = config[mapName]
      expect(map == null || typeof map === 'object').toBe(true)
      for (const [id, value] of Object.entries(
        (map ?? {}) as Record<string, unknown>
      )) {
        expect({ map: mapName, id, value }).toEqual({
          map: mapName,
          id,
          value: expect.any(Boolean)
        })
      }
    }
  })

  itIfPresent('puts no credential material in config.json top-level', () => {
    const secretName =
      /(API_KEY|API_SECRET|SECRET|TOKEN|DSN|ACCOUNT_ID|SENTRY_)/i
    for (const key of Object.keys(config)) {
      if ((PLUGIN_MAPS as readonly string[]).includes(key)) continue
      expect({ key, looksSecret: secretName.test(key) }).toEqual({
        key,
        looksSecret: false
      })
    }
  })

  itIfPresent('omits retired providers from both files', () => {
    for (const id of DROPPED_PROVIDERS) {
      const configMap = (config.guiApiKeys ?? {}) as Record<string, unknown>
      const keysMap = (keys.guiApiKeys ?? {}) as Record<string, unknown>
      expect(configMap[id]).toBeUndefined()
      expect(keysMap[id]).toBeUndefined()
    }
  })

  itIfPresent('omits unused ZEC_NODE from both files', () => {
    expect(config.ZEC_NODE).toBeUndefined()
    expect(keys.ZEC_NODE).toBeUndefined()
  })

  itIfPresent('resolves plugin maps without throwing', () => {
    const cleanedConfig = asConfigJson.withRest(config)
    const cleanedKeys = nestGlobalKeys(
      asKeysJson.withRest(keys) as unknown as Record<string, unknown>
    )
    const maps = resolvePluginMaps(cleanedConfig, cleanedKeys)
    expect(maps.corePlugins).toBeDefined()
    expect(maps.swapPlugins).toBeDefined()
    expect(maps.guiApiKeys).toBeDefined()
    expect(maps.rampPlugins).toBeDefined()
  })

  itIfPresent('does not put currency or swap ids in guiApiKeys', () => {
    const coreIds = Object.keys((config.corePlugins ?? {}) as object)
    const swapIds = Object.keys((config.swapPlugins ?? {}) as object)
    const guiConfig = (config.guiApiKeys ?? {}) as Record<string, unknown>
    const guiKeys = (keys.guiApiKeys ?? {}) as Record<string, unknown>
    for (const id of [...coreIds, ...swapIds]) {
      expect(guiConfig[id]).toBeUndefined()
      expect(guiKeys[id]).toBeUndefined()
    }
  })

  itIfPresent('keeps WalletConnect out of guiApiKeys', () => {
    const guiConfig = (config.guiApiKeys ?? {}) as Record<string, unknown>
    const guiKeys = (keys.guiApiKeys ?? {}) as Record<string, unknown>
    expect(guiConfig.walletconnect).toBeUndefined()
    expect(guiKeys.walletconnect).toBeUndefined()
  })
})
