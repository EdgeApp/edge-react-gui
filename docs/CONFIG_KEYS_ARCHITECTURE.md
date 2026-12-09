# Edge React GUI - Config & Keys Architecture

## Overview

Historically the app was configured through a single, gitignored `env.json`
file that mixed non-secret settings (feature flags, hosts, debug options,
plugin enablement) with real credential material (API keys, secrets, tokens) in
one flat, `ALLCAPS_*_INIT`-keyed blob.

This refactor splits that single file into three gitignored inputs and reshapes
the schema so that plugin configuration is keyed by real plugin ID:

- **`config.json`**: non-secret app/debug settings and the non-secret halves of
  each plugin's init options. Safe to commit to a private build-config repo.
- **`keys.json`**: every secret (API keys, tokens, credentials), including the
  secret halves of plugin init options, **except** the Edge login HMAC
  credentials when using the native signer.
- **`edgeKey.json`**: `{ apiKey, apiSecret }` for Edge login HMAC. Build-time
  only: `scripts/makeApiSigner.ts` embeds XOR-split native shards from it and
  `scripts/makeNativeHeaders.ts` reads the public `apiKey`. The Metro bundle
  never loads it, so `KEYS.EDGE_API_KEY` / `KEYS.EDGE_API_SECRET` are absent in
  native-signer builds and every consumer must handle that (native
  `EdgeApiSigner` or JS fallback).

HMAC request signing (login-server via core, and info-server signed
infoRollup) is documented in [HMAC_SIGNING.md](./HMAC_SIGNING.md).

At runtime the config/keys files stay separate accessors rather than flattening into one
`ENV` singleton:

- **`CONFIG`** (`src/config.ts`): immutable cleaned `config.json`. Never updated
  by remote appKeys overlays.
- **`KEYS`** / **`globalKeys`** (`src/keys.ts`): mutable cleaned keys. Partner
  secrets live only under `KEYS.globalKeys`; `globalKeys` is a live alias of that
  same object (no top-level flatten onto `KEYS`).
- **`pluginMaps`** (`src/pluginMaps.ts`): the four resolved plugin init maps,
  produced by `resolvePluginMaps(CONFIG, KEYS)` and rebuilt in place when keys
  overlays apply.

The split is about _where a field lives_ and _which accessor a consumer imports_.
A golden-equivalence test still proves the merged plugin maps are
behavior-identical to the legacy `env.json` shape for plugin inits.

## Data flow

```mermaid
flowchart LR
  configJson["config.json (non-secret)"] --> cleanC["asConfigJson.withRest"]
  keysJson["keys.json (secret)"] --> cleanK["asKeysJson.withRest"]
  cleanC --> CONFIG["CONFIG (immutable)"]
  cleanK --> nest["nestGlobalKeys"]
  nest --> baked["bakedKeys"]
  baked --> KEYS["KEYS + globalKeys alias (mutable)"]
  CONFIG --> resolve["resolvePluginMaps"]
  KEYS --> resolve
  resolve --> maps["pluginMaps"]
  maps --> core["corePlugins.ts -> allPlugins -> edge-core"]
  maps --> ramps["useRampPlugins.ts"]
  maps --> gui["gift-card / revolut / walletconnect / stake consumers"]
  CONFIG --> configConsumers["feature flags / hosts / PostHog host / YOLO_*"]
  KEYS --> keyConsumers["EDGE_API_* / SENTRY_* / POSTHOG_API_KEY"]
  globalKeys["globalKeys"] --> partner["CoinGecko / Kiln / StakeKit / …"]
```

Each file is validated and cleaned by its own cleaner exactly once. There is no
union `asEnvConfig` pass over a merged blob: that would re-run single-shot codecs
such as `EDGE_API_SECRET`'s `asBase16` transform (string ⇄ `Uint8Array`) a second
time and fail. Runtime types are `ConfigJson`, `KeysJson`, and `RuntimeKeys`
(after flat partner fields have been nested under `globalKeys`).

### Plugin inits are no longer validated field-by-field

The plugin maps hold each plugin's init options as-is. The legacy flat cleaner
declared a cleaner per `*_INIT` field, which also meant it supplied defaults for
fields a config file left out: `thorname: 'ej'`, `affiliateFeeBasis: '50'`,
`appId: 'edge'`, FIO's `tpid`, and so on.

Those defaults were duplicates: every plugin cleans its own init options and
declares the same default itself, so an omitted field still ends up with the
same value. The one exception was `guiApiKeys.paybis.partnerUrl`, whose
consumer required the field outright, so that default now lives in
`paybisProvider.ts` where it is used.

The remaining difference is Rango: it applies a referral only when
`referrerAddress` and `referrerFee` are both set, and no longer invents a
`referrerFee` of `'0.75'` for a config that sets an address but no fee. Such a
config was always ambiguous; it now takes no referral rather than a rate nobody
wrote down.

## Key modules

| File                                    | Responsibility                                                                                                                                                                                   |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/config.ts`                         | Cleans `config.json` with `asConfigJson.withRest` and exports immutable `CONFIG`.                                                                                                                |
| `src/keys.ts`                           | Cleans `keys.json`, nests flat partner secrets via `nestGlobalKeys`, exports immutable merge-base `bakedKeys`, mutable `KEYS`, live `globalKeys` alias, and `applyRuntimeKeys`.                  |
| `src/pluginMaps.ts`                     | Builds `pluginMaps` via `resolvePluginMaps(CONFIG, KEYS)` and exports `rebuildPluginMaps` for in-place updates after key overlays.                                                               |
| `src/util/keysStore.ts`                 | Tier selection, the remote/cache/baked-in resolution promise, the local-only strip list, and `applyKeys` (mutates `KEYS`/`globalKeys`, then `rebuildPluginMaps` + `rebuildAllPlugins`). Prefers native `apiSigner` for signed infoRollup when linked. |
| `src/util/keysServer.ts`                | Signs and issues `GET /v1/infoRollup/:appId` (JS HMAC or `apiSigner`), extracts `appKeys`, and validates the overlay shape.                                                                                                                              |
| `src/util/edgeApiSigner.ts`             | Detects the native `EdgeApiSigner` module, builds the core's `apiSigner`, and caches the public `apiKey` for push / notification callers.                                                                                                     |
| `src/configKeysMerge.ts`                | Runtime merge layer: `deepMerge`, `mergePluginInit`, `nestGlobalKeys`, `resolvePluginMaps`, and `asMergeableKeys`. Also holds redaction helpers for unit tests.                                  |
| `src/configKeysSchema.ts`               | Per-file cleaners `asConfigJson` (non-secret) and `asKeysJson` (secret), `globalKeysShape` / `asGlobalKeys`, and the `ConfigJson` / `KeysJson` / `RuntimeKeys` / `GlobalKeys` types.             |
| `scripts/splitEnvJson.ts`               | Migration-only CLI (`npm run split-env-json`) that classifies a legacy `env.json` and writes `config.json` + `keys.json` + `edgeKey.json`. Never prints secrets; `--force` to overwrite. Not imported by the app. |
| `src/__tests__/configKeysMerge.test.ts` | Golden-equivalence + deep-merge + redaction unit tests.                                                                                                                                          |
| `scripts/configure.ts`                  | Runs `makeConfig(asConfigJson.withRest, 'config.json')` and `makeConfig(asKeysJson.withRest, 'keys.json')` so `prepare` can bootstrap both files without writing secrets into `config.json`.     |

## Debug logging

Which tier of keys won, and whether the native signer was used, is reported
through `debugLog('keys', ...)` rather than a bare `console.log`, so nothing is
printed in a normal build. Turn it on in `config.json`:

```json
"LOG_CONFIG": { "enabledCategories": ["keys"] }
```

That covers `logTier` in `src/util/keysStore.ts` (tier, assurance level, and
the `LAYER-*` sentinels of a matched overlay) and the signer summary in
`src/components/services/EdgeCoreManager.tsx`. Neither prints key material.

## The CONFIG / KEYS / pluginMaps schema

`asConfigJson` and `asKeysJson` (`src/configKeysSchema.ts`) define the two
on-disk shapes. Only plugin-owned data was re-keyed; everything else keeps its
historical name and shape (`ACTION_QUEUE`, `LOG_CONFIG`, `LOG_SERVER`,
`THEME_SERVER`, `DEBUG_*`, `APP_CONFIG`, `EDGE_API_KEY`, `SENTRY_*`, `KILN_*`,
`YOLO_*`, etc.), but consumers now import the accessor that owns the field.

**Schema is not the same as a data file.** Each cleaner validates one file.
A secret field such as `EDGE_API_KEY` or `SENTRY_DSN_URL` appearing in
`asKeysJson` does **not** mean its value lives in `config.json`: the value comes
from `keys.json`; the cleaner only types that file.

There is no runtime union cleaner that splat-merges both shapes into one object.
Ownership is enforced by keeping the accessors separate:

```ts
export const asConfigJson = asObject({
  corePlugins, swapPlugins, guiApiKeys, rampPlugins, // shared plugin maps
  ...non-secret config fields
})

export const asKeysJson = asObject({
  corePlugins, swapPlugins, guiApiKeys, rampPlugins, // secret-bearing plugin maps
  globalKeys: asOptional(asGlobalKeys, () => ({})),
  ...globalKeysShape, // legacy flat partner keys still accepted on disk
  ...secret fields // EDGE_API_*, SENTRY_*, POSTHOG_API_KEY, …
})

// RuntimeKeys = KeysJson without flat partner fields, with nested globalKeys
```

(`.withRest` on each cleaner preserves legacy/extra keys and the JSON "comment"
separators the files carry.)

Both per-file cleaners are actually used:

- `src/config.ts` runs `asConfigJson.withRest(CONFIG_JSON)` at startup.
- `src/keys.ts` runs `asKeysJson.withRest(KEYS_JSON)`, then `nestGlobalKeys`, so
  **each file is validated on its own** (a malformed `keys.json`, or a secret
  misfiled into `config.json`, fails loudly) before runtime nesting / map
  resolution.
- `scripts/configure.ts` runs `makeConfig` with the same cleaners for both
  files, so `makeConfig` can never default or write a secret field into
  `config.json`.

The four plugin maps, each `Record<pluginId, init>`, live on `pluginMaps` after
`resolvePluginMaps`:

- **`corePlugins`**: edge-core currency plugin inits keyed by real edge-core
  plugin ID (`bitcoin`, `ethereum`, `binancesmartchain`, `thorchainrune`, ...).
  Each value is the same `object | true | false` union as before.
- **`swapPlugins`**: swap plugin inits keyed by real swap plugin ID
  (`changehero`, `thorchain`, `0xgasless`, ...).
- **`guiApiKeys`**: GUI fiat / gift-card provider credentials (formerly
  `PLUGIN_API_KEYS`: banxa, paybis, phaze, revolut, simplex, …). WalletConnect
  is **not** in this map; its `projectId` is `globalKeys.WALLETCONNECT_PROJECT_ID`.
- **`rampPlugins`**: ramp plugin inits (formerly `RAMP_PLUGIN_INITS`). Kept
  distinct from `guiApiKeys` on purpose: `banxa` exists in both maps with
  different shapes, so merging them would collide.

There are **no `*_INIT` fields** left in the schema or in any consumer. The dead
`WYRE_CLIENT_INIT` (0 consumers) and unmapped legacy `*_INIT` fields were dropped.

## File ownership rule

- **`config.json`** holds non-secret app/debug fields and the non-secret plugin
  fields: `enabled` flags, `appId`, `affiliateFeeBasis`, `integrator`,
  `thorname`, `apiHost`, `apiUrl`, `widgetUrl`, `partnerUrl`, `referralId`,
  `feePercentage`, `feeReceiveAddress`, `host`, `port`, and the like.
- **`keys.json`** holds all credential material: `apiKey`, `nowNodesApiKey`,
  `evmScanApiKey`, `ninerealmsClientId`, `thorswapApiKey`, `privateKeyB64`,
  `hmacUser`, `jwtTokenProvider`, `clientSecret`, `heliusApiKey`,
  `alchemyApiKey`, `blockfrostProjectId`, `glifApiKey`, `subscanApiKey`,
  `WALLETCONNECT_PROJECT_ID` (from `WALLET_CONNECT_INIT.projectId`), auth/telemetry top-level
  fields (`EDGE_API_KEY`/`EDGE_API_SECRET`, `SENTRY_*`, `BUGSNAG_API_KEY`,
  `POSTHOG_API_KEY`), and the partner secrets, the "global keys". On disk those
  partner secrets may still appear **flat** at the top level for legacy files;
  load and overlay paths run `nestGlobalKeys` so the runtime `KEYS` object keeps
  them only under `KEYS.globalKeys` (`AZTECO_API_KEY`, `COINGECKO_API_KEY`,
  `IP_API_KEY`, `STAKEKIT_API_KEY`, `UNSTOPPABLE_DOMAINS_API_KEY`,
  `WALLETCONNECT_PROJECT_ID`, `KILN_*`, …).
  A signed infoRollup `appKeys` overlay delivers the same partner secrets nested
  under a `globalKeys` section; the client keeps that nesting (no top-level
  flatten onto `KEYS`). `YOLO_*` and `POSTHOG_API_HOST` live in `config.json`
  (local-only developer / host wiring, never served).

Both files are gitignored (`.gitignore` lists `/config.json` and `/keys.json`
alongside the retained `/env.json`).

## Merge semantics (`resolvePluginMaps` / `nestGlobalKeys`)

`src/configKeysMerge.ts` combines config enablement with keys secrets into the
resolved `pluginMaps`, and normalizes partner secrets under `globalKeys`:

1. **`CONFIG` top-level fields** stay on `CONFIG` only. They are never overwritten
   by appKeys overlays (`keysStore` also drops non-`asKeysJson` fields from
   overlays via `keepKeysFields`).
2. **`KEYS` top-level secret fields** (`EDGE_API_*`, `SENTRY_*`, `POSTHOG_API_KEY`,
   plugin maps, …) live on `KEYS`. Remote/cache overlays deep-merge onto
   `bakedKeys` with keys winning on collision.
3. **Partner `globalKeys`**: flat on-disk partner fields and any nested
   `globalKeys` section are normalized by `nestGlobalKeys`. Consumers read
   `globalKeys.COINGECKO_API_KEY` (or `KEYS.globalKeys.…`); there is no
   top-level `KEYS.COINGECKO_API_KEY` after nesting.
4. **Currency & swap plugins**: for each ID present in config or keys
   `corePlugins` / `swapPlugins` (union), the non-secret config value is
   combined with the matching secret from `KEYS.corePlugins[id]` /
   `KEYS.swapPlugins[id]` via `mergePluginInit`:
   - a `false` config value keeps the plugin disabled (secrets ignored);
   - a `false` keys value is ignored: keys carry secrets, never kill
     switches, so a remote/cache overlay cannot turn a plugin off;
   - a `true`/absent config value with an object secret becomes the secret
     object (an object always wins over a bare boolean enablement flag);
   - otherwise the two are deep-merged with the keys side winning.
   Extra remote IDs on `pluginMaps.corePlugins` do **not** register a new
   engine: `corePlugins.ts` is a hardcoded table.
5. **GUI provider keys (`guiApiKeys`)**: union of config and keys IDs, merged
   per ID. Currency/swap secrets do not live here.
6. **Ramp plugins (`rampPlugins`)**: `CONFIG.rampPlugins[id]` deep-merged with
   `KEYS.rampPlugins[id]` per ID.

Objects are merged field-by-field; arrays and primitives replace wholesale;
`undefined` on either side yields the other side.

## How the legacy file was split (`scripts/splitEnvJson.ts`)

`splitEnv` converts a flat legacy `env.json` object into `{ config, keys }`:

- `CURRENCY_INIT_MAP` / `SWAP_INIT_MAP` map each `*_INIT` field name to its real
  edge-core plugin ID (e.g. `THORCHAIN_INIT` → `thorchainrune` for currency and
  `thorchain` for swap).
- `isSecretField` (a field-name regex) and `isSecretTopLevel` classify each
  field. Secret-looking fields go to `keys.json`; the rest go to `config.json`.
- `PLUGIN_API_KEYS` → `guiApiKeys`, `RAMP_PLUGIN_INITS` → `rampPlugins`.
- `POSTHOG_INIT` → `config.POSTHOG_API_HOST` + a flat `keys.POSTHOG_API_KEY`
  (PostHog is not a plugin; the api key stays top-level on `KEYS` at runtime).
- `WALLET_CONNECT_INIT.projectId` → flat `keys.WALLETCONNECT_PROJECT_ID` (then
  nested under `globalKeys` at load). No config flag; disable = omit the key.
- Loose partner secrets (`AZTECO_*`, `KILN_*`, CoinGecko, …) → flat top-level
  fields in `keys.json` (nested under `globalKeys` at runtime load).
- `YOLO_*` stays in `config.json`.
- `WYRE_CLIENT_INIT` and any remaining unmapped `*_INIT` fields are dropped.

This same function is what the golden test uses to synthesize `config`/`keys`
in memory from the historical `env.json`, and what
`scripts/splitEnvJson.ts` (`npm run split-env-json`) uses to write the real
files on disk, guaranteeing the split is value-preserving.

## Consumers

Every reader was re-pointed from the old flat `ENV` / `*_INIT` /
`PLUGIN_API_KEYS` / `RAMP_PLUGIN_INITS` surface to the matching accessor:

- Import **`CONFIG`** for non-secret settings (`APP_CONFIG`, `DEBUG_*`,
  `LOG_SERVER`, `POSTHOG_API_HOST`, `YOLO_*`, feature flags, …).
- Import **`KEYS`** for top-level secrets (`EDGE_API_KEY`, `EDGE_API_SECRET`,
  `SENTRY_*`, `POSTHOG_API_KEY`, …).
- Import **`globalKeys`** for partner secrets (`COINGECKO_API_KEY`, `KILN_*`,
  `STAKEKIT_API_KEY`, …).
- Import **`pluginMaps`** for resolved plugin inits:
  - `src/util/corePlugins.ts`: maps each edge-core plugin ID to
    `pluginMaps.corePlugins[id]` / `pluginMaps.swapPlugins[id]`, preserving the
    existing `true`/`false` hardcodes. Note `thorchainrune` and
    `thorchainrunestagenet` both read `corePlugins.thorchainrune`.
  - `src/hooks/useRampPlugins.ts`: `pluginMaps.rampPlugins[pluginId]`.
  - `src/plugins/gui/util/initializeProviders.ts`, `fetchRevolut.ts`, and the
    gift-card paths: `pluginMaps.guiApiKeys.*`.
  - Inner-field readers: `FioAddressUtils.ts` (`pluginMaps.corePlugins.fio`),
    `thorchainYield.ts` + `stakePlugins.ts` (`pluginMaps.swapPlugins.thorchain`),
    `fantomEcosystem.ts` (`pluginMaps.corePlugins.fantom`),
    `WalletConnectService.tsx` (`globalKeys.WALLETCONNECT_PROJECT_ID`),
    `tracking.ts` (`KEYS.POSTHOG_API_KEY` + `CONFIG.POSTHOG_API_HOST`).

## Scripts

All build/deploy scripts were retargeted from `env.json` to the new files:
`secretFiles.ts` (copies `config.json` + `keys.json` + `edgeKey.json`),
`makeNativeHeaders.ts` (reads `{apiKey, apiSecret}` from `edgeKey.json`),
`patchFiles.ts` (`SENTRY_*` from `keys.json`), `loggingServer.ts` + `themeServer.ts` (point at `config.json`),
`configure.ts` (config- and keys-scoped cleaners), and `deploy.ts` + `cleaners.ts`
(`configJson` / `keysJson` branch-override fields, already shaped like the
files they patch).

After `npm run split-env-json`, `npm run split-baked-and-server-keys` rewrites
`keys.json` to the local-only keep-list (`slimKeysJson` / `localOnlyKeys`) and
writes `appKeys.json` for the info-server Couch default layer: `corePlugins`,
`swapPlugins`, `guiApiKeys`, `rampPlugins`, and nested `globalKeys`. It never
prints secret values.

---

## Status of remaining Env config code

The following pieces still reference the old configuration world. Each is
listed with why it remains.

### 1. `env.json` on disk: retained intentionally

`env.json` is still present in the worktree and still gitignored
(`.gitignore` and `.cursorignore`). **No active runtime code reads it.** It is
kept as the migration source and a historical copy, per the plan's locked
decision. The golden-equivalence test reads it opportunistically (guarded by an
existence check) to prove parity, but the app itself does not depend on it.

### 2. `scripts/splitEnvJson.ts`: committed legacy bridge

The CLI deliberately contains the legacy `*_INIT` maps and the `splitEnv`
classifier. It remains because it is the bridge that:

- powers the golden-equivalence test (`src/__tests__/configKeysMerge.test.ts`),
  and
- regenerates local `config.json` / `keys.json` from an `env.json`
  (`npm run split-env-json`).

It references legacy names by design; it is the one place that is _supposed_ to
know about the old shape. If `env.json` is ever fully retired, this module, the
CLI script, and the golden test can be removed together.

### 3. Temporary `[pipe]` runtime-verification logging: removed

The temporary `[pipe]` harness (`logPipe` and its call sites) has been removed.
`redactKey` / `redactValue` remain in `src/configKeysMerge.ts` for unit tests
only.

### 4. Comment / documentation references to `env.json`

Non-functional mentions of `env.json` still exist in `README.md`,
`ios/Sentry.swift`, `android/.../MainApplication.kt`, and `CHANGELOG.md`. These
are comments/docs, not runtime code, so they do not affect behavior. They are
reasonable follow-up cleanup (update README setup instructions and native
comments to reference `config.json` / `keys.json`) but were out of the strict
refactor scope.

## Verification status

- **Static:** deep-merge, nest/global-keys, and redaction unit tests pass;
  `tsc --noEmit` and lint are clean across the edited files. Local
  `config.json` / `keys.json` golden checks in `configKeysMerge.test.ts` are
  skipped when those files are absent (typical CI), so they do not substitute
  for a built-in fixture: run them on a developer machine that has real local
  files when validating a split.
- **Cross-repo:** the HMAC signing vector is asserted from both sides,
  `src/__tests__/util/hmacAuth.test.ts` here and `src/__tests__/hmacAuth.test.ts`
  in edge-info-server assert the same base64 digest, so the canonical signed
  string cannot drift on one side unnoticed.
- **Runtime pipe comparison:** abandoned; temporary logging removed.

## Follow-up notes

- Temporary `[pipe]` logging and the iOS/Android runtime pipe comparison are
  removed.
- Private build-config repos must ship `config.json` + `keys.json` instead of
  `env.json` before release builds use this branch.
- Deploy deep-merges explicit `configJson` / `keysJson` per-branch overrides into
  the matching files and does not run overrides through `splitEnv`. Outer keys
  are **git branch names** (`develop`, `beta`, `yolo`, …). Inner `keysJson[branch]`
  is the same overlay as `info_keys` layer `keys` / signed rollup `appKeys`
  (four maps + `globalKeys.WALLETCONNECT_PROJECT_ID`). Inner `configJson[branch]`
  is enablement / non-secret init. See `deploy-config.sample.json`. Never-serve
  fields (`POSTHOG_API_KEY`, `EDGE_API_*`, `SENTRY_*`, `YOLO_*`) do not belong
  in `keysJson`. Legacy `envJson` is ignored (with a migration error when a
  branch block exists only there) so the same file can still serve older GUI
  builds that read it.
- Optional: update `README.md` and native comments to reference the new files;
  eventually retire `env.json` + `scripts/splitEnvJson.ts` together.

## Remote keys via the info server (signed `infoRollup` `appKeys`)

Client support for remote keys is implemented on this branch (`keysStore`,
`keysServer`, DeviceSettings `keysCache`, EdgeCoreManager gate). The design
notes below remain the source of truth for layering and fallbacks.

The goal is to move the secrets in `keys.json` onto the Edge info server, which
serves them from a new authenticated endpoint. `config.json` / `CONFIG` are
unaffected: they hold no secrets and stay local, synchronous, and immutable.

### Resolution order

Keys resolve through three tiers, and `getKeysTier()` reports which one won so a
runtime check can prove the remote path was exercised:

| Tier       | Source                               | When it applies                                                     |
| ---------- | ------------------------------------ | ------------------------------------------------------------------- |
| `cache`    | `keysCache` in `DeviceSettings.json` | Any launch with a mergeable on-disk cache (does not expire)         |
| `remote`   | Signed `GET /v1/infoRollup/:appId` `appKeys` | Cold start (no usable cache), fetch succeeded within budget         |
| `baked-in` | `keys.json` compiled into the binary | Cold start where the fetch failed/missed budget and no usable cache |

The cache takes precedence over the network rather than the other way round.
That is deliberate and follows from "never hot-swap a running core" (see
[Launch sequencing](#launch-sequencing)): a launch that already has keys must not
stall on the network, so it serves the cache and refreshes in the background for
the _next_ launch. Only a cold start with no cache has anything to wait for.

A cache whose payload will not merge counts as no cache at all, so that launch
takes the cold-start path and pays its budget. The alternative (keeping the
cache's fast launch and skipping the fetch) would strand the app on baked-in
keys for as long as the bad payload sits on disk, since only a successful fetch
overwrites it. Paying the budget once repairs it.

Both tiers are held to the same definition of "will not merge", `asMergeableKeys`
in `configKeysMerge.ts`: a top-level object whose `corePlugins`, `swapPlugins`,
`guiApiKeys`, `rampPlugins`, and `globalKeys` are objects if present. It is checked in `applyKeys`, which
every tier passes through, and again at the fetch so a bad response never reaches
disk. Validating only the fetch would leave the cache unguarded, and because
`deepMerge` replaces rather than merges when the two sides disagree on type, a
map that came back as a string or `null` would overwrite the whole baked-in map
and strip every secret in it while the launch still reported tier `cache`.

A cold start that falls through to `baked-in` because the budget expired keeps
waiting on that fetch in the background and caches whatever it returns. The gate
closing does not cancel the request, so without this the answer would be
discarded and every later launch would pay the full budget again. The late
payload is only written to disk, never folded into the running `KEYS` /
`pluginMaps`, which is the same rule the warm path follows. A fetch that failed
outright has nothing to wait for and simply does nothing.

The on-disk cache does **not** expire. Any mergeable `keysCache` is used as a
warm start so later launches never block on the network; a background refresh
updates the cache for the _next_ launch. `fetchedAt` does not gate the warm
path, and there is no TTL. Its one use is to bound how long an attested entry is
kept over an unattested answer (see
[Which answer the cache keeps](#which-answer-the-cache-keeps)).

The baked-in file is the **base layer** of a `deepMerge`, not a wholesale
replacement, so a partial remote payload degrades gracefully instead of blanking
fields the build already knew. Boot never blocks on the network and never shows
an error scene for key retrieval; a failed fetch falls to the next tier and
retries in the background.

Two consequences worth stating plainly:

- **`keys.json` does not go away.** It keeps its full schema with every field
  optional. `EDGE_API_KEY` / `EDGE_API_SECRET` authenticate signed infoRollup and login
  when the native signer is **not** linked. Native-signer builds embed those
  credentials at compile time from `edgeKey.json` and omit them from the Metro
  bundle; see [HMAC signing](HMAC_SIGNING.md).
- **A shipped binary may therefore still contain partner secrets.** This work
  _reduces_ secret exposure and enables server-side rotation; it does not make
  the IPA/APK secret-free.

### Authentication

The endpoint uses HMAC `Authorization` plus a required `X-Timestamp`. That is
the existing login-server scheme (`with-api-key.ts`) with one extra signed line.
Canonical server behavior, layer matching, and the Couch schema live in
[edge-info-server `docs/INFO_ROLLUP.md`](https://github.com/EdgeApp/edge-info-server/blob/master/docs/INFO_ROLLUP.md).

```
GET /v1/infoRollup/{appId}?os={ios|android}&osVersion={x.y.z}&appVersion={semver}
Authorization:       HMAC {edgeApiKey} {base64(hmacSha256(signedString, secret))}
X-Timestamp:         {unix seconds}
x-attestation-token: {ES256 JWT}   // optional; invalid token → HTTP 401
```

Signed string (empty GET body):

```
GET\n/v1/infoRollup/{appId}?os=…&osVersion=…&appVersion=…\n\n{timestamp}
```

The client signs that path **including** `/v1` (`keysServer.ts` `signPath`).
The info server verifies `req.originalUrl`. Login-server HMAC has **no**
timestamp line and **no** freshness window.

`appId` in the path is the info-rollup partner id (`config.appId ?? 'edge'`).
It must match `info_keys` document `_id`. The attested bundle id is a different
field: the JWT `appId` claim (`co.edgesecure.app`).

Disk cache holds the **`appKeys` overlay only** (`DeviceSettings.keysCache`).
The public rollup (promo/APY/…) stays **in-memory** on `infoServerData.rollup`.
A 5-minute / NetInfo unsigned poll may live-update those public fields; KEYS
never hot-swap this session. Boot is a single signed infoRollup when HMAC
credentials exist (no parallel unsigned fetch at t=0).

Native `apiSigner` is preferred when `EdgeApiSigner` is linked; otherwise JS
HMAC uses `KEYS.EDGE_API_KEY` / `KEYS.EDGE_API_SECRET`.

### Attestation-level layering

Payloads are **not** a named ladder (`default` then `debug` then `hardware`)
nested under each app. The info server walks an ordered `layers` array and
deep-merges every row that independently matches:

1. Layer `apiKeys` lists the **memo name** of the HMAC that signed the request
   (not the presented public id).
2. Token assurance ≥ `minAssurance` (`default` is unattested, below `debug`).
3. `bundleIds` is `"*"` (only legal at `minAssurance: default`) **or** the JWT
   `appId` is in the layer’s bundle list. Unattested callers never match a
   non-wildcard bundle list.

Unknown bundles are not a 403; they receive only wildcard/`default` rows.
A present-but-invalid attestation token is HTTP 401: the GUI must not treat
that as “unattested floor.”

**Invariant:** anything on a `"bundleIds": "*"` / `minAssurance: default` row is
reachable by any holder of a listed HMAC. App-scoped credentials belong on rows
that list real bundle IDs and `minAssurance` of `debug` or above.

### `info_keys` document shape

Couch `info_keys/<appId>` (`_id` is the rollup app ID: `edge`,
`com.testy.wallet`, …). Lookup is the presented HMAC public id via
`_design/api-key`. Secrets live here, not on login-server Couch (rotate both
when minting a pair).

```
apiKeys:
  <memo name>:
    type: hmac
    key: <HMAC public id in Authorization>
    secret: <base64 HMAC secret>
    enabled: true | false | returningOnly
layers:
  - comment, bundleIds, apiKeys: [<memo name>, ...], minAssurance, keys: { ... }
```

See the sample document and compile-error rules in the info-server INFO_ROLLUP
doc. The GUI `LAYER-*` launch log (`[keys] … markers=…`) is how e2e confirms
which overlay rows fired.

### Never served

The endpoint strips these even if an operator pastes them into a document:

- `EDGE_API_KEY` and `EDGE_API_SECRET`: they _are_ the credentials.
- All telemetry keys: `SENTRY_*`, `BUGSNAG_API_KEY`, and `POSTHOG_API_KEY`
  (stripped from the payload's top-level and any `globalKeys` section; legacy
  `pluginApiKeys.posthog` is also stripped). These stay permanently local
  because `Sentry.init`
  (`src/app.ts`) and the PostHog setup (`src/util/tracking.ts`) both run at
  module scope, before any gate can exist, and crash reporting must cover the
  launch path that fetches the keys. The consequence is that rotating a Sentry DSN
  requires an app update.
- Any pasted `YOLO_*` / `SENTRY_*` top-level fields (matched by prefix). YOLO
  credentials themselves live in `config.json` on the client and are not part of
  the keys payload.

Partner globals such as `KILN_*`, `STAKEKIT_API_KEY`, and `COINGECKO_API_KEY`
**are** served in the payload's `globalKeys` section. The client keeps them
nested under `KEYS.globalKeys` / the exported `globalKeys` alias (no top-level
flatten).

### Impact on this document's architecture

The one structural change to what is described above: secrets on `KEYS` /
`globalKeys` / `pluginMaps` cannot be assumed final at module-evaluation time,
because the remote fetch is asynchronous. `CONFIG` reads stay synchronous and
immutable, while secrets move behind an awaited keys store that must be
populated before `EdgeCoreManager` builds `allPlugins`.

#### Consumers must read secrets lazily

`applyKeys` mutates `KEYS` / `globalKeys` in place and then rebuilds
`pluginMaps` (and `allPlugins`), so a consumer that reads
`KEYS.SOME_SECRET`, `globalKeys.SOME_SECRET`, or `pluginMaps.…` **inside a
function** picks up the remote value, while one that copies it into a
module-scope constant does not. Metro evaluates the whole static import graph
synchronously during bundle load, which is strictly before any network fetch can
resolve, so a module-scope copy is always the baked-in value, permanently, and
silently.

This is a real constraint, not a theoretical one: `stakeKitUtils.ts`,
`cardanoKilnPool.ts`, `ethereumKilnPool.ts`, `thorchainYield.ts`, and
`fantomEcosystem.ts` all originally captured secrets this way and had to be
converted to functions or property getters. `corePlugins.ts` is the one case that
does not need this for the compiled plugin table, because `applyKeys` calls
`rebuildAllPlugins()` and the `allPlugins` export is a live binding.

When adding a consumer of a remotely-servable secret, read it at the point of
use. Anything that genuinely must be read at module scope belongs in the
never-served set below, alongside `SENTRY_*` and PostHog.

### Launch sequencing

Cold start (no cache) blocks on the network fetch before core plugins are built.
Every later launch blocks only on the cache read and refreshes keys in the
background, writing the result for the _next_ launch; refreshed keys are never
hot-swapped into a running core.

The resolution promise starts at module scope in
`src/components/services/EdgeCoreManager.tsx`, which Metro evaluates during the
initial bundle load, so the disk read and the signed infoRollup fetch overlap
the rest of
startup. The WebView is gated behind keys and does **not** overlap that work.
The component's effect then awaits the same single-flighted promise, which has
usually already resolved, making the warm-start gate approximately free. The
native splash is still up at that point, so the gate is not visible.

`initializeKeys()` is idempotent and **never rejects**. Both properties matter:
it has two callers, and `EdgeCoreManager` renders `LoadingSplashScreen` until it
resolves, so a rejection cached in the memoized promise would leave the app on
the splash screen with no way to recover. Every failure inside it simply selects
a lower tier.

Cold-start budget, worst case:

| Stage                      | Budget | Constant (`keysStore.ts`)     | Enforced          |
| -------------------------- | ------ | ----------------------------- | ----------------- |
| Wait for a first token     | 5 s    | `ATTESTATION_BUDGET_MS`       | yes, inside fetch |
| Signed infoRollup          | 8 s    | `COLD_FETCH_TIMEOUT_MS`       | no, share only    |
| **Deadline raced**         | 13 s   | `COLD_TOTAL_TIMEOUT_MS`       | yes, the gate     |
| Settings read (warm path)  | 2 s    | `SETTINGS_READ_TIMEOUT_MS`    | yes, first cap    |
| Settings salvage (cold)    | 2 s    | `SETTINGS_SALVAGE_TIMEOUT_MS` | yes, second cap   |

Only two things are actually timed: the attestation wait, and the combined
deadline the app waits on. The two stages share that one deadline rather than
being timed separately, because attestation happens inside the promise being
raced, and the deadline is their sum so that a slow first attestation cannot
spend the fetch's share and abandon a request that was about to answer. The
fetch's 8 s is therefore a share used to size the total, not a timer of its own:
whatever is left of the 13 s once attestation settles is what the fetch gets.

The network call uses `FETCH_TIMEOUT_MS` (5 s) in `keysServer.ts` as the
`asyncWaterfall` per-server stagger (same as the helper's default), not as a
hard ceiling on the whole signed infoRollup call. With more than one server configured the
waterfall can outlast the 8 s share, which is why the 13 s gate (not the
stagger) is what bounds the launch.

These are ceilings on a first install with no network, not typical cost. The
cache write is deliberately left outside the race and not awaited: a slow disk
must not be able to discard keys already in hand, and losing the write costs one
refetch on the next launch.

#### Settings read vs salvage

`SETTINGS_READ_TIMEOUT_MS` and `SETTINGS_SALVAGE_TIMEOUT_MS` are two separate
2-second waits on the **same** `DeviceSettings.json` load, at different points
in boot. They have the same duration. Salvage does **not** start a second disk
read.

**Settings read** is the first cap. At the start of `initializeKeys`, the store
races `awaitDeviceSettingsDisk()` against 2 seconds.

- Disk wins in time and the cache is mergeable → **warm start**: apply cache
  now, refresh in the background, never enter the cold network gate.
- 2 seconds elapse first → boot **continues without cache**. The disk read is
  still in flight; in-memory `keysCache` may still be empty.

That first timeout exists so a hung or slow settings file cannot stall the
splash on every launch.

**Settings salvage** is a **second** 2-second wait, only on the cold path,
**after** the network race has settled (fetch failed, hit
`COLD_TOTAL_TIMEOUT_MS`, or returned keys). `applyCacheFallback` races that
same in-flight `settingsLoad` against another 2 seconds, then reads
`getKeysCache()`.

That exists because the first timeout can fire while the file is only a little
late. Without salvage, a fast network failure right after the settings timeout
left **no** remaining disk budget, and boot fell through to baked-in even
though cache was about to appear. Salvage gives that late read another chance
to win **this** launch:

- Fetch failed or timed out → prefer late cache over baked-in.
- Fetch succeeded → still prefer late cache for this launch (warm-start rule),
  and write the remote payload for the **next** launch.

If attestation finishes inside its budget the fetch goes out attested and
receives the full payload immediately; otherwise it goes out unattested and takes
the `default` tier. A token that arrives later in the launch refreshes the
cache for the next one and the ramp plugin keys of this one (see below).

#### A token that arrives after the fetch

The handshake can still produce a token later in the same launch: it ran past
`ATTESTATION_BUDGET_MS`, or it failed and a retry succeeded after its backoff.
Without a second request the `default` payload would stay in the cache, and the
next launch would warm-start on it with no partner keys from the attested
layers.

So a request that goes out with no token arms `refreshWhenAttested`, which
subscribes to the attestation engine (`onAttestationToken`). When a token
arrives it fetches again and writes the answer to the cache for the next launch.
The rules it follows:

- The running `KEYS`, core plugins and swap plugins keep the payload the launch
  started on, the same rule as every other background refresh.
- The GUI's own maps take the attested answer at once. The `default` layer
  leaves out partner keys some ramp providers need (Banxa and Paybis among
  them). The GUI builds ramp plugins and GUI providers each time a scene asks
  for them, and nothing running holds the old keys. When this launch booted on
  keys without a token behind them (a `default` answer, an unattested cache
  entry, or the baked-in file), `applyAttestedGuiMaps` rebuilds
  `pluginMaps.rampPlugins` and `pluginMaps.guiApiKeys` from the attested answer
  and `applyGuiPluginMaps` notifies `onGuiPluginMapsChange` subscribers;
  `useRampPlugins` reloads its plugin list. An answer that lands before boot has
  applied its own keys waits for boot, because boot's rebuild would otherwise
  overwrite it. The same handoff runs for the background refresh of a launch
  that started on an unattested cache entry.
- It subscribes at most once per launch and stays subscribed until the answer to
  a request that carried a token is in the cache. The engine reports every new
  token, so a refetch that fails (network error, 5xx) is tried again at the
  engine's next token instead of leaving the cache on `default` for the rest of
  the launch.
- One refetch runs at a time. A token that arrives while a refetch is in flight
  does not start a second one.

#### Which answer the cache keeps

The cache entry records whether its request carried a token (`attested`) next to
`fetchedAt`. `cacheKeys` reads the entry before every write and applies one
rule: the answer to a request without a token does not replace an attested
entry that is younger than `ATTESTED_CACHE_HOLD_MS` (3 days) and still merges.

That rule covers three cases:

- **A launch that misses the budget on a device that still attests.** The
  handshake was slow, failed, or was rate limited (a 429 backs off for at least
  60 seconds and up to 30 minutes), and the user may close the app before the
  retry lands. Without the rule the `default` answer would be cached at once and
  the next launch would start without the attested partner keys.
- **Two requests in flight at once.** The first request and the late-token
  refetch can overlap. `writeKeysCache` updates the in-memory entry before it
  touches disk, so whichever answer lands second sees the first, and the
  attested one is kept in either order.
- **A device that can no longer attest.** Only an attested answer renews
  `fetchedAt`, so once the entry is 3 days old the `default` answer replaces
  it. Old attested keys are not served from disk indefinitely.

An entry written before the `attested` field existed counts as unattested, and
so does one that no longer merges, so any answer replaces either. The age is
measured in both directions: an entry stamped later than the current clock by
more than the hold (the clock has since been set back) is not kept.

### Where the cache lives

The cache is a `keysCache` field inside **`DeviceSettings.json`**. That file is
already read for theme setup in `src/app.ts`; the keys promise itself starts in
`EdgeCoreManager.tsx` and awaits the same single-flighted `initDeviceSettings`
load.

The other three launch-window files (`remoteConfigSticky.json`, `firstOpen3.json`,
`utilityServer.json`) are deliberately **left untouched**. Folding them in was
considered and rejected for two reasons:

- Two of them silently regenerate sticky data when their read fails.
  `experimentConfig` re-randomizes the A/B variant, and `firstOpen` mints a new
  `deviceId`, resets `firstOpenEpoch`, and reports `isFirstOpen: 'true'`, making an
  existing install look brand new. Leaving them alone removes that failure mode
  instead of mitigating it.
- There is no latency to gain. `firstOpen3.json` and `utilityServer.json` are read
  from a `Providers` effect after the core already exists, and the
  `experimentConfig` read fires during initial bundle evaluation through a fully
  static import chain, so it has long resolved before `Main` checks its gate. That
  gate therefore stays as-is.

`logins/*` and `fingerprint.json` are read by `edge-core-js` and
`edge-login-ui-rn` respectively, and are outside this repo's control.

The tradeoff of hosting the cache here is write amplification rather than read
cost. `DeviceSettings.json` is the most frequently written of the four, and
`writeDefaultScreen` fires on every tap of the Home or Assets tab, so writes are
**serialized immediately** (not debounced) and `DeviceSettingsActions.ts` is the
single owner of the file, holding the authoritative in-memory copy and chaining
writes so concurrent patches cannot interleave `setText` calls. The keys store
mutates the cache through that owner rather than writing the file itself.

`readDeviceSettings` collapses any read failure into `asDeviceSettings({})`, so a
corrupt file already resets user preferences today. Since the payload is now larger
and rewritten more often, `keysCache` is cleaned with `asMaybe` so a malformed
cache degrades to a miss instead of wiping preferences, and a malformed preference
does not discard the cache. Losing the cache is recoverable by refetching or
falling back to the baked-in file, which is precisely why this file is a safe host
and the sticky files are not.

Migration is additive: an existing `DeviceSettings.json` simply lacks `keysCache`,
which reads as a miss and triggers a fetch.

`initDeviceSettings` is single-flighted, because it now has two callers: the
existing fire-and-forget theme setup in `app.ts` and the awaited call in the
keys store. Without that, the read that resolved last would replace the whole
in-memory settings object and could discard a `keysCache` written in between.
The theme setup itself is still fire-and-forget, so the pre-existing `themeMode`
flash on first render is unchanged by this work.
