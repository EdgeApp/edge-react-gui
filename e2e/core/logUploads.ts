import type { CouchDoc } from '../stack/couch'
import type { Platform } from './e2eSpec'

/**
 * The app's log uploads, as a stack's edge-logs-server stores them: one
 * document per upload in `logs_records`, its `timestamp` in seconds taken
 * from the phone's own `isoDate`. A spec reads them with
 * `control.find(LOGS_RECORDS, logUploadSelector(...))`.
 */
export const LOGS_RECORDS = 'logs_records'

/**
 * The logs server refuses an upload whose `isoDate` is more than five
 * minutes off its own clock, so a phone's upload can be stamped up to five
 * minutes before the harness's start.
 */
export const CLOCK_SLACK_S = 5 * 60

/**
 * The earliest upload `timestamp` (seconds) that can be from a scenario
 * started at `startedAt` (ms): the start, less the clock slack.
 */
export function uploadsSince(startedAt: number): number {
  return startedAt / 1000 - CLOCK_SLACK_S
}

/** The uploads a login made since `startedAt` (ms), less the clock slack. */
export function logUploadSelector(startedAt: number, loginId: string): object {
  return {
    timestamp: { $gte: uploadsSince(startedAt) },
    'loggedInUser.userId': loginId
  }
}

export interface LogUploadExpectation {
  /** When the scenario started, ms. */
  startedAt: number
  /** The account's root login id, base64, which the app uploads as `loggedInUser.userId`. */
  loginId: string
  platform: Platform
  /**
   * The uploads `logUploadSelector` already matched before the app sent its
   * own: an earlier run on a reused stack restores the same login, and its
   * upload can be stamped within the clock slack.
   */
  earlier: ReadonlySet<string>
}

export interface LogUpload {
  _id: string
  timestamp: number
  deviceInfo: string
  appVersion: string
  OS: string
  userId: string
}

/**
 * Picks the run's info upload (the one carrying the logged-in user) from
 * `docs`, and answers it, or a reason none fits. It fits when it was made
 * since the scenario started, by the login, is not one of the `earlier`
 * ones, and carries the run's platform, a device and an app version. The
 * version is the installed build's own `package.json` one, which the
 * harness does not know (a run may install a build of another GUI ref), so
 * any version string fits.
 */
export function pickLogUpload(
  docs: CouchDoc[],
  expected: LogUploadExpectation
): { upload: LogUpload } | { problem: string } {
  const since = uploadsSince(expected.startedAt)
  const fresh = docs
    .map(asUpload)
    .filter(
      (doc): doc is LogUpload =>
        doc != null &&
        doc.timestamp >= since &&
        doc.userId === expected.loginId &&
        !expected.earlier.has(doc._id)
    )
  if (fresh.length === 0) {
    return {
      problem: `no upload from ${expected.loginId} since the scenario started`
    }
  }
  const problems: string[] = []
  for (const upload of fresh) {
    const problem = uploadProblem(upload, expected)
    if (problem == null) return { upload }
    problems.push(`${upload._id}: ${problem}`)
  }
  return { problem: problems.join('; ') }
}

function uploadProblem(
  upload: LogUpload,
  expected: LogUploadExpectation
): string | undefined {
  if (!upload.OS.startsWith(`${expected.platform} `)) {
    return `OS is ${JSON.stringify(upload.OS)}, not ${expected.platform}`
  }
  // `${brand} ${deviceId}` from react-native-device-info; an iPhone's brand is Apple:
  const device = upload.deviceInfo.trim()
  if (
    device === '' ||
    (expected.platform === 'ios' && !device.startsWith('Apple '))
  ) {
    return `deviceInfo is ${JSON.stringify(upload.deviceInfo)}`
  }
  if (!/^\d+\.\d+\.\d+/.test(upload.appVersion)) {
    return `appVersion is ${JSON.stringify(upload.appVersion)}, not a version`
  }
  return undefined
}

function asUpload(doc: CouchDoc): LogUpload | undefined {
  const raw = doc as any
  if (
    typeof raw._id !== 'string' ||
    typeof raw.timestamp !== 'number' ||
    typeof raw.loggedInUser?.userId !== 'string'
  ) {
    return undefined
  }
  return {
    _id: raw._id,
    timestamp: raw.timestamp,
    deviceInfo: typeof raw.deviceInfo === 'string' ? raw.deviceInfo : '',
    appVersion: typeof raw.appVersion === 'string' ? raw.appVersion : '',
    OS: typeof raw.OS === 'string' ? raw.OS : '',
    userId: raw.loggedInUser.userId
  }
}
