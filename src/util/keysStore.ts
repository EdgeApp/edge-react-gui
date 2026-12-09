import { asMaybe } from 'cleaners'
import { asInfoRollup } from 'edge-info-server'
import { Platform } from 'react-native'
import { getVersion } from 'react-native-device-info'

import {
  awaitDeviceSettingsDisk,
  getKeysCache,
  writeKeysCache
} from '../actions/DeviceSettingsActions'
import { CONFIG } from '../config'
import {
  asMergeableKeys,
  isPlainObject,
  mergeKeysOverlay,
  nestGlobalKeys,
  resolvePluginMaps
} from '../configKeysMerge'
import { asKeysJson, type RuntimeKeys } from '../configKeysSchema'
import { applyRuntimeKeys, bakedKeys, globalKeys, KEYS } from '../keys'
import { LOCAL_ONLY_PREFIXES, LOCAL_ONLY_TOP_LEVEL } from '../localOnlyKeys'
import { applyGuiPluginMaps, rebuildPluginMaps } from '../pluginMaps'
import { config } from '../theme/appConfig'
import {
  getAttestationToken,
  maybeWarnClockSkew,
  onAttestationToken
} from './attestation'
import { rebuildAllPlugins } from './corePlugins'
import { getNativeApiSigner, isUsableApiKey } from './edgeApiSigner'
import {
  type FetchCredentials,
  fetchRemoteKeys,
  RemoteKeysError
} from './keysServer'
import { debugLog } from './logger'
import { fetchPublicRollup, infoServerData, notifyInfoRollup } from './network'
import { raceTimeout, TIMED_OUT } from './raceTimeout'
import { runOnce } from './runOnce'
import { getOsVersion } from './utils'
import { checkAppVersion } from './versionCheck'

export type KeysTier = 'remote' | 'cache' | 'baked-in'

/** Wait up to this long for an attestation token before fetching unattested. */
const ATTESTATION_BUDGET_MS = 5000
/**
 * The fetch's share of the cold-start budget. Not a timer of its own: it only
 * sizes the combined deadline below. The network call's per-server stagger is
 * `FETCH_TIMEOUT_MS` in `keysServer.ts` (asyncWaterfall delay, not a ceiling),
 * and the whole gate is bounded by `COLD_TOTAL_TIMEOUT_MS`.
 */
const COLD_FETCH_TIMEOUT_MS = 8000
/**
 * Deadline for the whole cold-start gate, which is what the app actually waits
 * on. It is the sum of attestation budget and fetch share. The DeviceSettings
 * read is timed separately (see `SETTINGS_READ_TIMEOUT_MS`).
 */
const COLD_TOTAL_TIMEOUT_MS = ATTESTATION_BUDGET_MS + COLD_FETCH_TIMEOUT_MS
/** Cap on waiting for `DeviceSettings.json` before continuing without cache. */
const SETTINGS_READ_TIMEOUT_MS = 2000
/**
 * Extra wait when salvaging cache after a failed or slow-overlapping fetch.
 * Must stay bounded so a hung disk cannot wedge the boot gate, but must be
 * long enough that a DeviceSettings read slightly past the initial timeout can
 * still win over baked-in / remote for this launch.
 */
const SETTINGS_SALVAGE_TIMEOUT_MS = SETTINGS_READ_TIMEOUT_MS
/** Cap on a hung background refresh so it does not linger forever. */
const BACKGROUND_CACHE_TIMEOUT_MS = COLD_TOTAL_TIMEOUT_MS
/**
 * How long a cached answer to a request that carried an attestation token is
 * kept over the answer to a request without one. Long enough to ride out
 * launches where the handshake is slow, failing, or rate limited; short enough
 * that a device which can no longer attest stops serving old attested keys.
 */
const ATTESTED_CACHE_HOLD_MS = 3 * 24 * 60 * 60 * 1000

/**
 * Secrets the info server must never serve, so a remote payload can never
 * replace them. Shared with `scripts/slimKeysJson.ts` via `localOnlyKeys.ts`.
 * The server strips these too; stripping again here means a misconfigured or
 * hostile server cannot rotate the credentials used to authenticate the fetch,
 * nor the telemetry keys that are read at module scope before any of this runs
 * (see `docs/CONFIG_KEYS_ARCHITECTURE.md`).
 */
const LOCAL_ONLY_TOP_LEVEL_SET = new Set<string>(LOCAL_ONLY_TOP_LEVEL)

/** Fields that belong in keys.json; config-only names are dropped from overlays. */
const KEYS_JSON_FIELDS = new Set(Object.keys(asKeysJson.shape))

let keysTier: KeysTier = 'baked-in'
let initPromise: Promise<void> | undefined
/** True once this launch has subscribed for its late-token refresh. */
let lateTokenRefreshArmed = false
/**
 * Whether the plugin maps the GUI reads came from the answer to a request that
 * carried an attestation token. Unset until boot applies its keys. See
 * `applyAttestedGuiMaps`.
 */
let guiMapsAttested: boolean | undefined
/** Overlay of the latest attested answer this launch has fetched. */
let attestedOverlay: Record<string, unknown> | undefined

function isLocalOnlyTopLevel(key: string): boolean {
  return (
    LOCAL_ONLY_TOP_LEVEL_SET.has(key) ||
    LOCAL_ONLY_PREFIXES.some(prefix => key.startsWith(prefix))
  )
}

/**
 * Drop config-only fields from a remote/cache overlay so a hostile payload
 * cannot flip non-secret settings (e.g. `USE_FAKE_CORE`) via appKeys.
 */
function keepKeysFields(
  keys: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(keys)) {
    if (!KEYS_JSON_FIELDS.has(key)) continue
    out[key] = value
  }
  return out
}

function stripLocalOnlyFields(
  keys: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(keys)) {
    if (isLocalOnlyTopLevel(key)) continue
    if (key === 'globalKeys' && isPlainObject(value)) {
      const nested: Record<string, unknown> = {}
      for (const [gk, gv] of Object.entries(value)) {
        if (isLocalOnlyTopLevel(gk)) continue
        nested[gk] = gv
      }
      out.globalKeys = nested
      continue
    }
    out[key] = value
  }
  return out
}

/** Test-only access to overlay filters used before merging into KEYS. */
export const keysStoreInternalsForTests = {
  keepKeysFields,
  stripLocalOnlyFields,
  nestGlobalKeys
}

export function getKeysTier(): KeysTier {
  return keysTier
}

/**
 * Fold a remote payload into the live KEYS object, keeping the baked-in
 * `keys.json` as the merge base so a partial payload degrades to the shipped
 * value rather than blanking the field.
 *
 * KEYS / globalKeys are mutated in place because consumers hold those objects.
 * Readers that copy a secret out at module-evaluation time therefore never see
 * this update; see the "Consumers must read lazily" note in the architecture
 * doc.
 *
 * Returns false when the payload is not mergeable.
 */
function applyKeys(keys: unknown): boolean {
  let mergeable: Record<string, unknown>
  try {
    mergeable = asMergeableKeys(keys)
  } catch (error: unknown) {
    console.warn('initializeKeys: unusable keys payload', String(error))
    return false
  }

  const nestedOverlay = nestGlobalKeys(
    stripLocalOnlyFields(keepKeysFields(mergeable))
  )
  const mergedKeys = mergeKeysOverlay(bakedKeys, nestedOverlay) as RuntimeKeys
  applyRuntimeKeys(
    nestGlobalKeys(mergedKeys as unknown as Record<string, unknown>)
  )
  rebuildPluginMaps()
  rebuildAllPlugins()
  return true
}

interface FetchedKeys {
  keys: unknown
  assuranceLevel: string
  /** Whether the request carried an attestation token. */
  attested: boolean
}

function applyPublicRollup(raw: unknown): void {
  if (infoServerData.rollup != null) return
  const cleaned = asMaybe(asInfoRollup)(raw)
  if (cleaned == null) {
    console.warn('initializeKeys: signed infoRollup failed to clean')
    return
  }
  infoServerData.rollup = cleaned
  // Consumers that read fields `asInfoRollup` does not model (giftCardInfo,
  // for one) take them off `rollupRaw`. The unsigned path sets it in
  // `fetchPublicRollup`; a signed launch skips that call, so set it here too
  // or those fields stay missing until the next unsigned poll.
  infoServerData.rollupRaw = raw
  notifyInfoRollup()
  // `queryInfo` runs this on the unsigned path. Without it here, builds that
  // take the signed path would defer the force-upgrade check by up to one
  // INFO_FETCH_INTERVAL on every launch.
  runOnce('checkAppVersion', checkAppVersion).catch(() => {
    // checkAppVersion reports its own failures.
  })
}

/**
 * Wraps `fetchKeysInner` so every signed attempt (cold-start gate or the warm
 * `cacheForNextLaunch` refresh) falls back to the unsigned public rollup when
 * nothing populated `infoServerData`.
 *
 * `initInfoServer` cannot make this call itself: at the point it runs, the
 * signed fetch is normally still in flight rather than failed, so it cannot
 * distinguish the two. Attaching only to the cold-start path would miss the
 * warm launch, which is the common case on every launch after the first.
 */
async function fetchKeys(): Promise<FetchedKeys | null> {
  const result = await fetchKeysInner()
  // Deliberately not awaited: the cold-start gate races this promise against
  // COLD_TOTAL_TIMEOUT_MS, so blocking on a second network call here would
  // spend the keys budget on the public rollup and push boot past the gate.
  if (infoServerData.rollup == null) {
    fetchPublicRollup().catch(() => {
      // fetchPublicRollup reports its own failures.
    })
  }
  return result
}

/**
 * Wait up to the attestation budget, then fetch. Resolves `null` instead of
 * rejecting on any failure: the caller races this promise, so a rejection that
 * lands after the race would surface as an unhandled rejection, and every
 * failure mode here simply means falling through to the next tier.
 */
async function fetchKeysInner(): Promise<FetchedKeys | null> {
  const nativeApiSigner = await getNativeApiSigner()
  let credentials: FetchCredentials | null =
    nativeApiSigner != null ? { apiSigner: nativeApiSigner } : null
  if (credentials == null) {
    const { EDGE_API_KEY: apiKey, EDGE_API_SECRET: secret } = KEYS
    if (isUsableApiKey(apiKey) && secret != null && secret.byteLength > 0) {
      credentials = { apiKey, secret }
    }
  }
  if (credentials == null) {
    console.warn(
      'initializeKeys: no usable native EdgeApiSigner and no JS apiKey/apiSecret in KEYS'
    )
    return null
  }

  try {
    const attestationToken = await getAttestationToken(ATTESTATION_BUDGET_MS)
    const attested = attestationToken != null && attestationToken !== ''
    if (!attested) refreshWhenAttested()
    const result = await fetchRemoteKeys({
      ...credentials,
      appId: config.appId ?? 'edge',
      os: Platform.OS === 'android' ? 'android' : 'ios',
      osVersion: getOsVersion(),
      appVersion: getVersion(),
      attestationToken
    })
    if (result.rollup != null) applyPublicRollup(result.rollup)
    return {
      keys: result.keys,
      // The server reports the layer it actually served; fall back to what we
      // asked for when talking to an older server that omits the field.
      assuranceLevel:
        result.assuranceLevel ?? (attested ? 'attested' : 'unattested'),
      attested
    }
  } catch (error: unknown) {
    // The server signs off on a request only when its timestamp is inside a
    // few minutes of server time, so a wrong device clock fails every launch
    // here with a 401. An error response is never served from an HTTP cache,
    // which makes its `Date` header a current reading of the server clock.
    if (error instanceof RemoteKeysError && error.status === 401) {
      maybeWarnClockSkew(error.serverDate)
    }
    console.warn('initializeKeys: remote keys fetch failed', String(error))
    return null
  }
}

/**
 * A request that went out with no attestation token is answered from the
 * `default` layer, which lacks the partner keys an attested device is served.
 * The handshake can still deliver a token later in the same launch: it ran past
 * the budget, or it failed and a retry succeeded. Fetch once more when that
 * happens and cache the answer, so the next launch starts on the full payload
 * instead of the reduced one.
 *
 * Subscribes at most once per launch, and stays subscribed until the answer to
 * a request that carried a token is in the cache: a refetch that fails is tried
 * again when the engine next hands out a token. Besides the cache, only the
 * GUI's ramp and provider maps take the answer (see `applyAttestedGuiMaps`):
 * the keys a running core was built with are never swapped.
 */
function refreshWhenAttested(): void {
  if (lateTokenRefreshArmed) return
  lateTokenRefreshArmed = true

  const subscription: { busy: boolean; stop?: () => void } = { busy: false }
  const refresh = async (): Promise<void> => {
    const result = await fetchKeysInner()
    if (result == null) return
    const cached = await cacheKeys(result)
    // The token can be gone again by the time the request is built, so only an
    // answer to a request that carried one ends the wait:
    if (cached && result.attested) subscription.stop?.()
  }
  const handleToken = (token: string | undefined): void => {
    if (token == null || token === '') return
    // One refetch at a time. The engine can hand out its next token while the
    // request for this one is still in flight:
    if (subscription.busy) return
    subscription.busy = true
    refresh()
      .catch((error: unknown) => {
        console.warn('initializeKeys: attested refresh failed', String(error))
      })
      .finally(() => {
        subscription.busy = false
      })
  }
  // The subscription replays the current token before it returns, so a token
  // that landed since the wait above gave up starts a refetch from in here:
  subscription.stop = onAttestationToken(handleToken)
}

/**
 * True when the cache holds a usable answer to a request that carried a token,
 * recent enough to be kept over the answer to a request without one.
 */
function isHoldingAttestedCache(): boolean {
  const cache = getKeysCache()
  if (cache?.attested !== true) return false
  // Measured in both directions, so a stamp left by a clock that has since
  // been set back is not held until the clock catches up with it:
  const age = Math.abs(Date.now() - cache.fetchedAt)
  if (age >= ATTESTED_CACHE_HOLD_MS) return false
  // An entry that will not merge counts as no cache, and any answer repairs it:
  return asMaybe(asMergeableKeys)(cache.keys) != null
}

/**
 * Write a fetched payload to the cache for the next launch, and hand an
 * attested payload to the GUI right away when this launch booted without one
 * (see `applyAttestedGuiMaps`). Resolves `true` when the payload was written.
 */
async function cacheKeys(result: FetchedKeys): Promise<boolean> {
  // The cached entry decides whether the answer to a request without a token
  // may replace it. A launch can miss the attestation budget while the device
  // is still good (slow handshake, rate limit), and the `default` layer that
  // request is answered from would strip the partner keys from the next
  // launch. Two requests can also be in flight at once (see
  // `refreshWhenAttested`): `writeKeysCache` updates the entry in memory before
  // it touches disk, so this check sees the other answer as soon as it is
  // written, whichever order the two land in.
  if (!result.attested && isHoldingAttestedCache()) return false

  let overlay: Record<string, unknown>
  try {
    overlay = nestGlobalKeys(
      stripLocalOnlyFields(keepKeysFields(asMergeableKeys(result.keys)))
    )
  } catch (error: unknown) {
    console.warn(
      'initializeKeys: refusing to cache unusable keys payload',
      String(error)
    )
    return false
  }
  if (result.attested) {
    attestedOverlay = overlay
    applyAttestedGuiMaps()
  }
  await writeKeysCache({
    keys: overlay,
    fetchedAt: Date.now(),
    assuranceLevel: result.assuranceLevel,
    attested: result.attested
  })
  return true
}

/**
 * The `default` layer that answers a request without a token leaves out the
 * partner keys some ramp providers need (Banxa and Paybis among them), so a
 * launch that booted on such an answer, or on an unattested cache entry or the
 * baked-in file, has no such providers until the next launch reads the
 * attested answer from the cache. Ramp plugins and GUI providers are built by
 * the GUI each time a scene asks for them rather than held by the core, so
 * their maps take the attested answer as soon as it lands. KEYS and the core
 * and swap maps keep what the core was built with.
 */
function applyAttestedGuiMaps(): void {
  // Boot rebuilds every map when it applies its keys, so an attested answer
  // that lands first waits for it rather than being overwritten:
  if (guiMapsAttested !== false || attestedOverlay == null) return
  guiMapsAttested = true
  const mergedKeys = mergeKeysOverlay(bakedKeys, attestedOverlay) as RuntimeKeys
  applyGuiPluginMaps(resolvePluginMaps(CONFIG, mergedKeys))
  debugLog('keys', 'gui maps updated from a late attested answer')
}

/** Record what boot applied, and catch up on an attested answer if needed. */
function setBootKeysAttested(attested: boolean): void {
  guiMapsAttested = attested
  applyAttestedGuiMaps()
}

/**
 * Resolve KEYS secrets from the highest tier available, and record which one
 * won so a runtime check can prove the remote path was exercised.
 *
 * Warm start (any mergeable cache) unblocks on the cache and refreshes in the
 * background for the *next* launch, so keys are never hot-swapped underneath a
 * running core and later launches do not stall on the network. The cache does
 * not expire. Cold start (first launch / no usable cache) blocks for at most
 * `COLD_TOTAL_TIMEOUT_MS`, then falls through to the baked-in file.
 */
async function doInitializeKeys(): Promise<void> {
  const settingsLoad = awaitDeviceSettingsDisk().catch((error: unknown) => {
    console.warn(
      'initializeKeys: awaitDeviceSettingsDisk failed',
      String(error)
    )
  })
  // Writers-only init settles on timeout; warm-cache / salvage still need the
  // disk apply, so race the full disk wait against the boot budget.
  const settingsResult = await raceTimeout(
    settingsLoad,
    SETTINGS_READ_TIMEOUT_MS
  )
  if (settingsResult === TIMED_OUT) {
    console.warn(
      `initializeKeys: DeviceSettings disk timed out after ${SETTINGS_READ_TIMEOUT_MS}ms`
    )
  }

  // An unmergeable cache is treated as no warm cache, so the fetch below still
  // runs. Reporting `cache` for a payload that never reached KEYS would claim a
  // tier the app is not actually on. After a settings timeout the in-memory
  // copy may still be empty even though a valid cache is on disk, so we still
  // race the network, then await `settingsLoad` before accepting baked-in so a
  // late disk read can still win.
  let cache = getKeysCache()
  if (cache?.keys != null && applyKeys(cache.keys)) {
    keysTier = 'cache'
    setBootKeysAttested(cache.attested === true)
    logTier(cache.assuranceLevel)
    cacheForNextLaunch()
    return
  }

  // Held outside the race so a fetch that answers after the gate closes can
  // still be observed and cached, rather than being ignored once boot proceeds.
  const pendingFetch = fetchKeys()
  // Only the fetch is raced. Folding the cache write in would let a slow disk
  // discard keys we already hold, and the write is not worth blocking boot
  // for: losing it costs one refetch on the next launch. A timeout reads the
  // same as a fetch that got nothing.
  const raced = await raceTimeout(pendingFetch, COLD_TOTAL_TIMEOUT_MS)
  const result: FetchedKeys | null = raced === TIMED_OUT ? null : raced

  const applyCacheFallback = async (
    pending?: Promise<FetchedKeys | null>
  ): Promise<boolean> => {
    // Always allow a bounded salvage wait after the fetch settles. Measuring
    // from boot start left zero budget when the network failed quickly after
    // the initial settings timeout, so a slightly slower disk never got a
    // chance to deliver keysCache.
    await raceTimeout(settingsLoad, SETTINGS_SALVAGE_TIMEOUT_MS)
    cache = getKeysCache()
    if (cache?.keys == null) return false
    if (!applyKeys(cache.keys)) return false
    keysTier = 'cache'
    setBootKeysAttested(cache.attested === true)
    logTier(cache.assuranceLevel)
    if (pending != null) cacheForNextLaunch(pending)
    return true
  }

  if (result == null) {
    // Fetch failed or the gate closed. Prefer any cache the settings read can
    // still deliver over baked-in, then keep waiting on the in-flight fetch so
    // a late answer still warms the next launch.
    if (await applyCacheFallback(pendingFetch)) return
    keysTier = 'baked-in'
    setBootKeysAttested(false)
    logTier()
    cacheForNextLaunch(pendingFetch)
    return
  }

  // Late disk may have delivered a warm cache while we were fetching. Prefer
  // it for this launch (documented warm-start rule); still cache the remote
  // payload for the next launch.
  if (await applyCacheFallback()) {
    cacheKeys(result).catch((error: unknown) => {
      console.warn('initializeKeys: caching keys failed', String(error))
    })
    return
  }

  if (!applyKeys(result.keys)) {
    // Caching a payload KEYS just rejected would only make the next launch fall
    // through the cache tier as well.
    keysTier = 'baked-in'
    setBootKeysAttested(false)
    logTier()
    return
  }
  keysTier = 'remote'
  setBootKeysAttested(result.attested)
  logTier(result.assuranceLevel)
  cacheKeys(result).catch((error: unknown) => {
    console.warn('initializeKeys: caching keys failed', String(error))
  })
}

/**
 * Announce which tier won. LAYER-* sentinel values from the local info_keys
 * seed are printed so a device run can tell which overlays matched. Any other
 * key material is shown as (none).
 */
function logTier(assuranceLevel?: string): void {
  const marker = (value: unknown): string =>
    typeof value === 'string' && value.startsWith('LAYER-') ? value : '(none)'
  debugLog(
    'keys',
    `tier=${keysTier} assurance=${assuranceLevel ?? 'none'} ` +
      `markers=COINGECKO:${marker(globalKeys.COINGECKO_API_KEY)},` +
      `UNSTOPPABLE:${marker(globalKeys.UNSTOPPABLE_DOMAINS_API_KEY)},` +
      `IP:${marker(globalKeys.IP_API_KEY)},` +
      `STAKEKIT:${marker(globalKeys.STAKEKIT_API_KEY)},` +
      `KILN:${marker(globalKeys.KILN_MAINNET_API_KEY)}`
  )
}

/**
 * Populate the cache for the *next* launch. Never folds the payload into KEYS,
 * so keys are not hot-swapped underneath a running core.
 *
 * Pass an in-flight fetch to reuse it; omit it to start a new one. A fetch that
 * already failed resolves `null` here and does nothing. Raced against a timeout
 * so a hung network call cannot linger forever.
 */
function cacheForNextLaunch(pending?: Promise<FetchedKeys | null>): void {
  const promise = pending ?? fetchKeys()
  raceTimeout(promise, BACKGROUND_CACHE_TIMEOUT_MS)
    .then(async result => {
      if (result === TIMED_OUT) {
        console.warn(
          `initializeKeys: background refresh timed out after ${BACKGROUND_CACHE_TIMEOUT_MS}ms`
        )
        // Timeout only stops waiting: still cache a late success for next launch.
        promise
          .then(async late => {
            if (late != null) await cacheKeys(late)
          })
          .catch((error: unknown) => {
            console.warn(
              'initializeKeys: late background refresh failed',
              String(error)
            )
          })
        return
      }
      if (result != null) await cacheKeys(result)
    })
    .catch((error: unknown) => {
      console.warn('initializeKeys: background refresh failed', String(error))
    })
}

/**
 * Populate KEYS secrets. Idempotent, and never rejects: every tier below the
 * one that failed is still usable, and the caller is the boot gate, which would
 * otherwise leave the app on the splash screen with no way to recover.
 */
export async function initializeKeys(): Promise<void> {
  initPromise ??= doInitializeKeys().catch((error: unknown) => {
    console.warn('initializeKeys: falling back to baked-in keys', String(error))
  })
  await initPromise
}
