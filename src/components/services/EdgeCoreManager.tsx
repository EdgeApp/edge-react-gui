import { addBreadcrumb, captureException } from '@sentry/react-native'
import detectBundler from 'detect-bundler'
import {
  type EdgeContext,
  type EdgeContextOptions,
  type EdgeCrashReporter,
  type EdgeFakeWorld,
  type EdgeNativeIo,
  MakeEdgeContext,
  MakeFakeEdgeWorld
} from 'edge-core-js'
import {
  debugUri as accountbasedDebugUri,
  makePluginIo as makeAccountbasedIo,
  pluginUri as accountbasedUri
} from 'edge-currency-accountbased/rn'
import { makeMoneroIo } from 'edge-currency-accountbased/rn-monero'
import { makePiratechainIo } from 'edge-currency-accountbased/rn-piratechain'
import { makeZanoIo } from 'edge-currency-accountbased/rn-zano'
import { makeZcashIo } from 'edge-currency-accountbased/rn-zcash'
import {
  debugUri as currencyPluginsDebugUri,
  makePluginIo as makeCurrencyPluginsIo,
  pluginUri as currencyPluginsUri
} from 'edge-currency-plugins'
import {
  debugUri as exchangeDebugUri,
  pluginUri as exchangeUri
} from 'edge-exchange-plugins'
import * as React from 'react'
import { Platform, Text, View } from 'react-native'
import BootSplash from 'react-native-bootsplash'
import { getBrand, getDeviceId, getVersion } from 'react-native-device-info'
import { sprintf } from 'sprintf-js'

import { CONFIG } from '../../config'
import { useAsyncEffect } from '../../hooks/useAsyncEffect'
import { useHandler } from '../../hooks/useHandler'
import { useIsAppForeground } from '../../hooks/useIsAppForeground'
import { KEYS } from '../../keys'
import { lstrings } from '../../locales/strings'
import { addMetadataToContext } from '../../util/addMetadataToContext'
import { onAttestationToken } from '../../util/attestation'
import { allPlugins, rebuildAllPlugins } from '../../util/corePlugins'
import {
  chooseCoreServers,
  e2eStackName,
  loadE2eStack
} from '../../util/e2eStack'
import { getNativeApiSigner, isUsableApiKey } from '../../util/edgeApiSigner'
import { fakeUser } from '../../util/fake-user'
import { initializeKeys } from '../../util/keysStore'
import { debugLog } from '../../util/logger'
import { getOsVersion } from '../../util/rnUtils'
import { LoadingSplashScreen } from '../progress-indicators/LoadingSplashScreen'
import { showError } from './AirshipInstance'
import { Providers } from './Providers'
import { cacheStyles, type Theme, useTheme } from './ThemeContext'

// Start the disk reads and signed infoRollup fetch during bundle evaluation so
// they overlap the rest of startup. The WebView is gated behind keys and does
// not overlap. The warm-up is two single-flighted steps, the saved test stack
// and then the keys, because the keys step reads the loaded stack without
// waiting for it: the keys cache is used only when its stack tag matches
// (`cacheFitsStack`), a fresh cache is tagged with it (`cacheStackTag`),
// and the plugins it rebuilds take the stack's servers (`stackSwapInit`).
// The effect below awaits the same two promises in turn, which by then have
// usually already resolved.
//
// So initializeKeys() waits for loadE2eStack(): run first, it would read the
// keys cache before the stack is known, so the production servers' cached keys
// would serve a stack's launch and that stack's own cache would be refused.
// Without ENABLE_E2E_STACKS the wait is a few
// microtasks; in an e2e build a hung stack read holds the keys, and the
// splash screen with them, for at most E2E_STACK_READ_TIMEOUT_MS.
loadE2eStack()
  .then(async () => {
    await initializeKeys()
  })
  .catch((error: unknown) => {
    console.warn('EdgeCoreManager: keys warm-up failed', String(error))
  })

interface Props {}

const nativeIo: EdgeNativeIo = detectBundler.isReactNative
  ? {
      'edge-currency-accountbased': makeAccountbasedIo(),
      'edge-currency-plugins': makeCurrencyPluginsIo({
        memletConfig: {
          maxMemoryUsage: 50 * 1024 * 1024 // 50MB
        }
      }),
      monero: makeMoneroIo(),
      piratechain: makePiratechainIo(),
      zano: makeZanoIo(),
      zcash: makeZcashIo()
    }
  : {}

const crashReporter: EdgeCrashReporter = {
  logBreadcrumb(event) {
    addBreadcrumb({
      type: event.source,
      message: event.message,
      data: event.metadata,
      timestamp: event.time.getTime() / 1000
    })
  },
  logCrash(event) {
    // Index the crash error by the source and original error name:
    const error = new Error(String(event.error))
    // All of these crash errors are grouped together using this error name:
    error.name = 'EdgeCrashEvent'

    captureException(error, scope => {
      scope.setLevel('fatal')
      scope.setTags({ crashSource: event.source })

      const metadataContext: Record<string, unknown> = {}
      addMetadataToContext(metadataContext, event.metadata)
      scope.setContext('EdgeCrashEvent Metadata', metadataContext)

      const detailsContext: Record<string, unknown> = {}
      addMetadataToContext(detailsContext, {
        source: event.source,
        time: event.time
      })
      scope.setContext('EdgeCrashEvent Details', detailsContext)

      return scope
    })
  }
}

async function buildContextOptions(): Promise<EdgeContextOptions> {
  const { EDGE_API_KEY: apiKey, EDGE_API_SECRET: apiSecret } = KEYS
  const nativeApiSigner = await getNativeApiSigner()
  // A key with no secret is still worth sending: core falls back to the legacy
  // `Token {apiKey}` header, which the login server accepts for `type: token`
  // rows. Dropping it would silently downgrade that partner to core's built-in
  // public key instead.
  const hasSecret = apiSecret != null && apiSecret.byteLength > 0
  const jsPair = !isUsableApiKey(apiKey)
    ? undefined
    : hasSecret
    ? { apiKey, apiSecret }
    : { apiKey }
  debugLog(
    'keys',
    `apiSigner native=${nativeApiSigner != null} keysFallback=${jsPair != null}`
  )
  if (nativeApiSigner == null && jsPair == null) {
    // A context with no credentials still boots: core substitutes its own
    // built-in public API key, which is shared and rate limited. Requests do
    // not fail outright, they just stop being attributable to this app, so say
    // plainly what is missing.
    console.error(
      'EdgeCoreManager: no usable native EdgeApiSigner and no KEYS.EDGE_API_KEY; falling back to the built-in public API key, which is rate limited'
    )
  }
  // The plugins were first built at module load, before the saved test stack
  // was read, and only a remote or cached keys payload rebuilds them. With a
  // stack, build them again now, after loadE2eStack(), so that on every keys
  // tier, the baked-in one included, the swap plugins get its servers, and
  // the currency plugins and the swap plugins whose hosts its info server can
  // name drop their keys. Without one, the module-load build stands:
  if (e2eStackName() != null) rebuildAllPlugins()
  return {
    ...(nativeApiSigner != null
      ? { apiSigner: nativeApiSigner }
      : jsPair ?? {}),
    appId: '',
    appVersion: getVersion(),
    deviceDescription: `${getBrand()} ${getDeviceId()}`,
    osType: Platform.OS,
    osVersion: getOsVersion(),

    // Use this to adjust logging verbosity on a plugin-by-plugin basis:
    logSettings: {
      defaultLogLevel: 'warn',
      sources: {
        'edge-core': 'warn'
      }
    },

    plugins: allPlugins,
    skipBlockHeight: true,

    // A saved test stack, the tester hosts or config.json's servers:
    ...chooseCoreServers()
  }
}

/**
 * Mounts the edge-core-js WebView, and then mounts the rest of the app
 * once the core context is ready.
 */
export const EdgeCoreManager: React.FC<Props> = props => {
  // Null until the keys store has resolved. `buildContextOptions` reads secrets
  // and plugin inits out of KEYS / pluginMaps, which the keys store mutates in
  // place, so the options can only be built once that has settled.
  const [contextOptions, setContextOptions] =
    React.useState<EdgeContextOptions | null>(null)
  const [context, setContext] = React.useState<EdgeContext | null>(null)
  const [bootFatalError, setBootFatalError] = React.useState<string | null>(
    null
  )

  // Scratchpad values that should not trigger re-renders:
  const counter = React.useRef<number>(0)
  const splashHidden = React.useRef<boolean>(false)

  // Get the application state:
  const isAppForeground = useIsAppForeground()
  const theme = useTheme()
  const styles = getStyles(theme)

  function hideSplash(): void {
    if (!splashHidden.current) {
      setTimeout(() => {
        BootSplash.hide({ fade: true }).catch((err: unknown) => {
          showError(err)
        })
      }, 200)
      splashHidden.current = true
    }
  }

  useAsyncEffect(
    async () => {
      try {
        await loadE2eStack()
        await initializeKeys()
        setContextOptions(await buildContextOptions())
      } catch (error: unknown) {
        // initializeKeys itself never rejects, but buildContextOptions can.
        // It reads only module state, so retrying it with identical input
        // would fail the same way. Without this, contextOptions stays null,
        // Providers/Airship never mount, and native BootSplash never hides.
        hideSplash()
        setBootFatalError(String(error))
      }
    },
    [],
    'EdgeCoreManager'
  )

  // Keep the core in sync with the application state:
  useAsyncEffect(
    async () => {
      if (context == null) return
      await context.changePaused(!isAppForeground, {
        secondsDelay: !isAppForeground ? 20 : 0
      })
    },
    [context, isAppForeground],
    'EdgeCoreManager'
  )

  const handleContext = useHandler((context: EdgeContext) => {
    console.log('EdgeContext opened')
    let active = true
    const pushToken = (token: string | undefined): void => {
      if (!active) return
      context.setAttestationToken(token).catch((error: unknown) => {
        if (!active) return
        console.warn('[attestation] setAttestationToken failed', error)
      })
    }
    const unsubscribeToken = onAttestationToken(pushToken)
    // onAttestationToken sync-replays the current servable token on subscribe.
    context.on('close', () => {
      console.log('EdgeContext closed')
      active = false
      unsubscribeToken()
      setContext(null)
    })
    ++counter.current
    setContext(context)
    hideSplash()
  })

  const handleError = useHandler((error: Error) => {
    console.log('EdgeContext failed', error)
    hideSplash()
    // Providers (Airship host) mounts only after context is set. A core load
    // failure must use the same pre-Providers surface as buildContextOptions.
    setBootFatalError(String(error))
  })

  const handleFakeEdgeWorld = useHandler((world: EdgeFakeWorld) => {
    if (contextOptions == null) return
    // `world` is already a yaob proxy, so anything passed through it is packed
    // as plain data. `MakeEdgeContext` bridgifies `apiSigner` on the real path,
    // but here `signMessage` would be packed as a bare function and blow up
    // inside the WebView with "Unsupported value of type function". The fake
    // core never reaches the login server, so it does not need a signer.
    const { apiSigner, ...fakeOptions } = contextOptions
    world.makeEdgeContext({ ...fakeOptions }).then(handleContext, handleError)
  })

  const pluginUris = [
    CONFIG.DEBUG_ACCOUNTBASED ? accountbasedDebugUri : accountbasedUri,
    CONFIG.DEBUG_CURRENCY_PLUGINS
      ? currencyPluginsDebugUri
      : currencyPluginsUri,
    CONFIG.DEBUG_EXCHANGES ? exchangeDebugUri : exchangeUri
  ]

  if (bootFatalError != null) {
    return (
      <View style={styles.bootErrorContainer}>
        <Text style={styles.bootErrorText}>
          {sprintf(lstrings.boot_failed_message_1s, bootFatalError)}
        </Text>
      </View>
    )
  }

  if (contextOptions == null) {
    return <LoadingSplashScreen />
  }

  return (
    <>
      {CONFIG.USE_FAKE_CORE ? (
        <MakeFakeEdgeWorld
          crashReporter={crashReporter}
          debug={CONFIG.DEBUG_CORE}
          nativeIo={nativeIo}
          pluginUris={pluginUris}
          users={[fakeUser]}
          onLoad={handleFakeEdgeWorld}
          onError={handleError}
        />
      ) : (
        <MakeEdgeContext
          {...contextOptions}
          crashReporter={crashReporter}
          debug={CONFIG.DEBUG_CORE}
          allowDebugging={
            CONFIG.DEBUG_ACCOUNTBASED ||
            CONFIG.DEBUG_CORE ||
            CONFIG.DEBUG_CURRENCY_PLUGINS
          }
          nativeIo={nativeIo}
          pluginUris={pluginUris}
          onLoad={handleContext}
          onError={handleError}
        />
      )}
      {context == null ? (
        <LoadingSplashScreen />
      ) : (
        <Providers key={`redux${counter.current}`} context={context} />
      )}
    </>
  )
}

// This screen renders before the rest of the app exists, so it takes its
// colors straight from the theme rather than the usual scene wrappers.
// Without an explicit background it flashes white on a dark device.
const getStyles = cacheStyles((theme: Theme) => ({
  bootErrorContainer: {
    backgroundColor: theme.modal,
    flex: 1,
    justifyContent: 'center',
    padding: theme.rem(1.5)
  },
  bootErrorText: {
    color: theme.primaryText,
    fontFamily: theme.fontFaceDefault,
    fontSize: theme.rem(1),
    textAlign: 'center'
  }
}))
