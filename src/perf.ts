import type { PerfEvent } from 'edge-login-ui-rn'
import performance, {
  type PerformanceEntry,
  PerformanceObserver
} from 'react-native-performance'

//
// Logging
//

/**
 * Log the 'measure' performance entries observed throughout the app.
 *
 * This is a single logging location for all performance measurements, so that
 * way the app can just use the performance API and not worry about logging, and
 * the destination for these logs can be trivially changed and managed for all
 * performance related logging needs.
 */
new PerformanceObserver(list => {
  const entries = list.getEntries()
  const measureEntries = entries.filter(entry => entry.entryType === 'measure')

  // Log the measure entries:
  measureEntries.forEach(entry => {
    const detail = 'detail' in entry && entry.detail != null ? entry.detail : ''
    console.log(`PERF:`, entry.name, `${entry.duration}ms`, detail)
  })

  // Clear measure entries:
  const names = measureEntries.map(entries => entries.name)
  for (const name of names) {
    performance.clearMeasures(name)
  }
}).observe({ entryTypes: ['measure'] })

//
// Native Measurements
//

const LAUNCH_MARK_NAMES = [
  'nativeLaunchStart',
  'nativeLaunchEnd',
  'runJsBundleStart',
  'runJsBundleEnd'
]

// Launch:
new PerformanceObserver(list => {
  const entries = list.getEntries()
  const hasLaunchFinished = entries.some(
    entry => entry.name === 'nativeLaunchEnd'
  )
  const hasBundleFinished = entries.some(
    entry => entry.name === 'runJsBundleEnd'
  )

  if (hasLaunchFinished && hasBundleFinished) {
    // After a JS reload in development, iOS sends the launch's
    // `nativeLaunchStart` and `nativeLaunchEnd` again, with the reload's own
    // `runJsBundleEnd`, but no `runJsBundleStart`: React Native resets its
    // startup times right after it records that one. Measuring from a missing
    // mark throws, and a reload is not a launch to measure.
    const missingNames = LAUNCH_MARK_NAMES.filter(
      name => performance.getEntriesByName(name).length === 0
    )
    if (missingNames.length > 0) {
      console.log(
        `PERF: launch not measured, missing ${missingNames.join(', ')}`,
        '(expected after a JS reload on iOS)'
      )
      return
    }

    performance.measure('nativeLaunch', 'nativeLaunchStart', 'nativeLaunchEnd')
    performance.measure('runJsBundle', 'runJsBundleStart', 'runJsBundleEnd')
    performance.measure('fullLaunch', 'nativeLaunchStart', 'runJsBundleEnd')
  }
}).observe({ type: 'react-native-mark', buffered: true })

//
// App Tracking Measurements
//

const measurements = [
  // GUI Login (end-to-end):
  markerMeasurement('loginFull', 'loginBegin', 'loginEnd'),
  // Pin Login:
  markerMeasurement('pinLogin', 'pinLoginBegin', 'pinLoginEnd'),
  // Password Login:
  markerMeasurement('passwordLogin', 'passwordLoginBegin', 'passwordLoginEnd')
]

// Observe for all markers and measure them:
new PerformanceObserver(list => {
  const entries = list.getEntries()
  measurements.forEach(fn => {
    fn(entries)
  })
}).observe({ type: 'mark', buffered: true })

//
// Login UI Performance Markers
//

export function performanceMarkersFromLoginUiPerfEvents(
  event: PerfEvent
): void {
  switch (event.name) {
    case 'passwordLoginBegin':
      performance.mark('loginBegin')
      performance.mark('passwordLoginBegin')
      break
    case 'passwordLoginEnd':
      performance.mark('passwordLoginEnd', {
        detail: { isSuccessful: event.error == null }
      })
      break

    case 'pinLoginBegin':
      performance.mark('loginBegin')
      performance.mark('pinLoginBegin')
      break
    case 'pinLoginEnd':
      performance.mark('pinLoginEnd', {
        detail: { isSuccessful: event.error == null }
      })
      break

    default:
    // Do nothing
  }
}

//
// Utilities
//

function markerMeasurement(
  measureName: string,
  startName: string,
  endName: string
) {
  return (entries: PerformanceEntry[]) => {
    const endMark = entries.find(entry => entry.name === endName)

    if (endMark != null) {
      const endMarkDetail = 'detail' in endMark ? endMark.detail : {}
      const [startMark] = performance.getEntriesByName(startName)

      // Measure the start and end markers if they exist:
      if (startMark != null) {
        performance.measure(measureName, {
          start: startName,
          end: endName,
          detail: endMarkDetail
        })
      }

      // Clear the markers:
      performance.clearMarks(startName)
      performance.clearMarks(endName)
    }
  }
}
