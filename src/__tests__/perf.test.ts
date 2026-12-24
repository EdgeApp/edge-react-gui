import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'

// The library without its native module, whose marks the tests add themselves:
jest.mock('react-native-performance', () => {
  const instance = require('react-native-performance/src/instance')
  return {
    __esModule: true,
    default: instance.performance,
    PerformanceObserver: instance.PerformanceObserver
  }
})

const launchMarks = {
  nativeLaunchStart: 100,
  nativeLaunchEnd: 400,
  runJsBundleStart: 1000,
  runJsBundleEnd: 1800
}

/**
 * Loads perf.ts over the real performance library, sends it the marks the
 * native side does, and returns what it logs.
 */
const logOf = async (marks: Record<string, number>): Promise<string[]> => {
  const logged: string[] = []
  const log = jest.spyOn(console, 'log').mockImplementation((...args) => {
    logged.push(args.join(' ').trim())
  })
  try {
    jest.isolateModules(() => {
      const { addEntry } = require('react-native-performance/src/instance')
      const {
        PerformanceReactNativeMark
      } = require('react-native-performance/src/performance-entry')
      require('../perf')
      for (const [name, startTime] of Object.entries(marks)) {
        addEntry(new PerformanceReactNativeMark(name, startTime, null))
      }
    })
    // Observers get the entries in the next frames:
    await jest.advanceTimersByTimeAsync(100)
    return logged
  } finally {
    log.mockRestore()
  }
}

describe('perf launch measurements', () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('measures a launch', async () => {
    expect(await logOf(launchMarks)).toEqual([
      'PERF: nativeLaunch 300ms',
      'PERF: fullLaunch 1700ms',
      'PERF: runJsBundle 800ms'
    ])
  })

  it('logs the missing mark once, and no times, after a reload on iOS', async () => {
    // The launch's native marks again, and the reload's own bundle end:
    const reloadMarks = {
      nativeLaunchStart: 100,
      nativeLaunchEnd: 400,
      runJsBundleEnd: 61800
    }
    expect(await logOf(reloadMarks)).toEqual([
      'PERF: launch not measured, missing runJsBundleStart (expected after a JS reload on iOS)'
    ])
  })
})
