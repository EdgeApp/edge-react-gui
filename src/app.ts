/* global __DEV__ */

/**
 * Uncomment next line to get perfomance logging of component
 * rerenders
 */
// import './wdyr'
import NetInfo from '@react-native-community/netinfo'
import * as Sentry from '@sentry/react-native'
import { Buffer } from 'buffer'
import { asObject, asString } from 'cleaners'
import { Appearance, InteractionManager, LogBox } from 'react-native'
import { getVersion } from 'react-native-device-info'
import RNFS from 'react-native-fs'

import {
  getDeviceSettings,
  initDeviceSettings
} from './actions/DeviceSettingsActions'
import { showError } from './components/services/AirshipInstance'
import { changeTheme, getTheme } from './components/services/ThemeContext'
import { ENV } from './env'
import { config } from './theme/appConfig'
import type { NumberMap } from './types/types'
import { log, logToServer } from './util/logger'
import { initCoinrankList, initInfoServer } from './util/network'
import { stripBreadcrumbUrls } from './util/stripBreadcrumbUrls'

export type Environment = 'development' | 'testing' | 'production'

const appVersion = getVersion()
const environment: Environment =
  __DEV__ || appVersion === '99.99.99'
    ? 'development'
    : appVersion.includes('-')
    ? 'testing'
    : 'production'

if (ENV.SENTRY_ORGANIZATION_SLUG.includes('SENTRY_ORGANIZATION')) {
  console.log('Sentry keys not set. Sentry disabled.')
} else {
  Sentry.init({
    dsn: ENV.SENTRY_DSN_URL,
    tracesSampleRate:
      environment === 'production' || environment === 'testing' ? 0.2 : 1.0,
    maxBreadcrumbs: 25,
    environment,

    // Initialize Sentry within native iOS and Android code so we can catch crashes at
    // early app startup.
    autoInitializeNativeSdk: false,

    integrations: [
      Sentry.breadcrumbsIntegration({
        console: false
      })
    ],
    beforeBreadcrumb: stripBreadcrumbUrls
  })
}

// Set ENV.LOGBOX_DISABLE to remove popup warning/error boxes.
if (ENV.LOGBOX_DISABLE) {
  LogBox.ignoreAllLogs()
} else {
  LogBox.ignoreLogs([
    'Require cycle:',
    'Attempted to end a Span which has already ended.'
  ])
}

// Mute specific console output types.
// Useful for debugging using console output, i.e. mute everything but `debug`
for (const consoleOutputType of ENV.MUTE_CONSOLE_OUTPUT) {
  switch (consoleOutputType) {
    case 'log':
      console.log = () => {}
      break
    case 'info':
      console.info = () => {}
      break
    case 'warn':
      console.warn = () => {}
      break
    case 'error':
      console.error = () => {}
      break
    case 'debug':
      console.debug = () => {}
      break
    case 'trace':
      console.trace = () => {}
      break
    case 'group':
      console.group = () => {}
      break
    case 'groupCollapsed':
      console.groupCollapsed = () => {}
      break
    case 'groupEnd':
      console.groupEnd = () => {}
      break
  }
}

const asServerDetails = asObject({
  host: asString,
  port: asString
})

const ENABLE_PERF_LOGGING = false
const PERF_LOGGING_ONLY = false

const perfTimers = new Map<string, number>()
const perfCounters: NumberMap = {}
const perfTotals: NumberMap = {}

console.log('***********************')
console.log('App directory: ' + RNFS.DocumentDirectoryPath)
console.log('***********************')

// @ts-expect-error: clog is a debug global
global.clog = console.log

if (!__DEV__) {
  console.log = log
  console.info = log
  console.warn = log
  console.error = log
}

if (ENV.LOG_SERVER != null) {
  console.log = function () {
    logToServer(arguments)
  }

  console.info = console.log

  console.warn = console.log

  console.error = console.log
}

const clog = console.log

if (PERF_LOGGING_ONLY) {
  console.log = () => {}
}

if (ENABLE_PERF_LOGGING) {
  // @ts-expect-error: nativePerformanceNow is a debug global
  if (global.nativePerformanceNow == null && window?.performance != null) {
    // @ts-expect-error: nativePerformanceNow is a debug global
    global.nativePerformanceNow = () => window.performance.now()
  }
  const makeDate = (): string => {
    const d = new Date(Date.now())
    const h = ('0' + d.getHours().toString()).slice(-2)
    const m = ('0' + d.getMinutes().toString()).slice(-2)
    const s = ('0' + d.getSeconds().toString()).slice(-2)
    const ms = ('00' + d.getMilliseconds().toString()).slice(-3)
    return `${h}:${m}:${s}.${ms}`
  }

  // @ts-expect-error: pnow is a debug global
  global.pnow = function (label: string) {
    const d = makeDate()
    clog(`${d} PTIMER PNOW: ${label}`)
  }

  // @ts-expect-error: pstart is a debug global
  global.pstart = function (label: string) {
    const d = makeDate()
    if (perfTotals[label] == null) {
      perfTotals[label] = 0
      perfCounters[label] = 0
    }
    if (typeof perfTimers.get(label) === 'undefined') {
      // @ts-expect-error: nativePerformanceNow is a debug global
      perfTimers.set(label, global.nativePerformanceNow())
    } else {
      clog(`${d}: PTIMER Error: PTimer already started: ${label}`)
    }
  }

  // @ts-expect-error: pend is a debug global
  global.pend = function (label: string) {
    const d = makeDate()
    const timer = perfTimers.get(label)
    if (typeof timer === 'number') {
      // @ts-expect-error: nativePerformanceNow is a debug global
      const elapsed = global.nativePerformanceNow() - timer
      perfTotals[label] += elapsed
      perfCounters[label]++
      clog(
        `${d}: PTIMER ${label}:${elapsed}ms total:${perfTotals[label]}ms count:${perfCounters[label]}`
      )
      perfTimers.delete(label)
    } else {
      clog(`${d}: PTIMER Error: PTimer not started: ${label}`)
    }
  }

  // @ts-expect-error: pcount is a debug global
  global.pcount = function (label: string) {
    const d = makeDate()
    if (typeof perfCounters[label] === 'undefined') {
      perfCounters[label] = 1
    } else {
      perfCounters[label] = perfCounters[label] + 1
    }
    if (perfCounters[label] % 1 === 0) {
      clog(`${d}: PTIMER PCOUNT ${label}:${perfCounters[label]}`)
    }
  }
} else {
  // @ts-expect-error: pnow is a debug global
  global.pnow = function (label: string) {}
  // @ts-expect-error: pstart is a debug global
  global.pstart = function (label: string) {}
  // @ts-expect-error: pend is a debug global
  global.pend = function (label: string) {}
  // @ts-expect-error: pcount is a debug global
  global.pcount = function (label: string) {}
}

const realFetch = fetch
// @ts-expect-error: The wrapper takes any arguments
// eslint-disable-next-line no-global-assign
fetch = async (...args: any) => {
  // @ts-expect-error: The arguments are untyped
  return await realFetch(...args).catch((e: unknown) => {
    Sentry.addBreadcrumb({
      event_id: e instanceof Error ? e.name : undefined,
      message: e instanceof Error ? e.message : String(e),
      data: { url: args[0] instanceof Request ? args[0].url : String(args[0]) }
    })
    throw e
  })
}

if (ENV.DEBUG_THEME) {
  const themeFunc = async (): Promise<void> => {
    try {
      const oldTheme = getTheme()
      const { host, port } = asServerDetails(ENV.THEME_SERVER)
      const url = `${host}:${port}/theme`
      console.log('THEME:\n' + JSON.stringify(oldTheme, null, 2))
      const postOptions = {
        headers: {
          'Content-Type': 'application/json'
        },
        method: 'POST',
        body: JSON.stringify(oldTheme)
      }
      await realFetch(url, postOptions)
      const getOptions = {
        headers: {
          'Content-Type': 'application/json'
        },
        method: 'GET'
      }
      let themeJson = ''
      let isThemeServerDown = false
      const updateTheme = async (): Promise<void> => {
        try {
          const response = await realFetch(url, getOptions)
          const overrideTheme = await response.json()
          if (isThemeServerDown) {
            isThemeServerDown = false
            console.log('Theme server is back')
          }
          const newTheme = { ...oldTheme, ...overrideTheme }
          const newThemeJson = JSON.stringify(newTheme, null, 2)
          if (newThemeJson !== themeJson) {
            console.log('Theme changed!')
            changeTheme(newTheme)
            themeJson = newThemeJson
          }
        } catch (error: unknown) {
          // The poll repeats every few seconds, so log only the first failure:
          if (!isThemeServerDown) {
            isThemeServerDown = true
            console.log('Failed to get the theme:', String(error))
          }
        }
      }
      setInterval(() => {
        updateTheme().catch((error: unknown) => {
          showError(error)
        })
      }, 3000)
    } catch (error: unknown) {
      console.log(`Failed to access theme server`)
    }
  }
  themeFunc().catch((err: unknown) => {
    console.error(err)
  })
}

// Theme initialization and system theme listener
initDeviceSettings()
  .then(() => {
    const { themeMode } = getDeviceSettings()

    // Apply theme based on mode setting at startup
    let shouldUseLightTheme = false
    if (themeMode === 'light') {
      shouldUseLightTheme = true
    } else if (themeMode === 'system') {
      shouldUseLightTheme = Appearance.getColorScheme() !== 'dark'
    }
    // Only change theme if light mode is needed (dark is already the default)
    if (shouldUseLightTheme) {
      // Defer until after React render cycle completes
      InteractionManager.runAfterInteractions(() => {
        changeTheme(config.lightTheme)
      })
    }

    // Global listener for OS theme changes (active when themeMode is 'system')
    Appearance.addChangeListener(({ colorScheme }) => {
      const { themeMode: currentMode } = getDeviceSettings()
      if (currentMode === 'system') {
        InteractionManager.runAfterInteractions(() => {
          const newTheme =
            colorScheme === 'dark' ? config.darkTheme : config.lightTheme
          changeTheme(newTheme)
        })
      }
    })
  })
  .catch((err: unknown) => {
    console.warn('Failed to load the device settings:', err)
  })

// Set up network state change listener to refresh data when connectivity is restored
let previousConnectionState = false
NetInfo.addEventListener(state => {
  const currentConnectionState = state.isConnected ?? false
  if (!previousConnectionState && currentConnectionState) {
    if (ENV.DEBUG_VERBOSE_LOGGING) {
      console.log('Network connected, refreshing info and coinrank...')
    }
    initInfoServer().catch((err: unknown) => {
      console.warn('Failed to refresh the info server data:', err)
    })
    initCoinrankList().catch((err: unknown) => {
      console.warn('Failed to refresh the coin ranks:', err)
    })
  }
  previousConnectionState = currentConnectionState
})

global.Buffer ??= Buffer
