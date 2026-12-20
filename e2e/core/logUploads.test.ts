import { describe, expect, it } from '@jest/globals'

import {
  CLOCK_SLACK_S,
  LOGS_RECORDS,
  logUploadSelector,
  pickLogUpload,
  uploadsSince
} from './logUploads'

const STARTED = Date.UTC(2026, 11, 13, 20, 0, 0)
const LOGIN = '0k6B5Nk3LhhzEnhCJ98kkvAGlG4d+QxgMNuT7AbV8YY='
const expected = {
  startedAt: STARTED,
  loginId: LOGIN,
  platform: 'android' as const,
  earlier: new Set<string>()
}

/** An upload as edge-logs-server stores it, `seconds` after the start. */
const upload = (seconds: number, fields: object = {}): any => ({
  _id: `${new Date(STARTED + seconds * 1000).toISOString()}_abc_info`,
  timestamp: STARTED / 1000 + seconds,
  deviceInfo: 'google raven',
  appVersion: '4.40.0',
  OS: 'android 14',
  loggedInUser: { userId: LOGIN, userName: 'e2e-hello-user', wallets: [] },
  data: 'the logs',
  ...fields
})

describe('logUploadSelector', () => {
  it('selects the login’s uploads since the start, less the clock slack', () => {
    expect(LOGS_RECORDS).toBe('logs_records')
    expect(CLOCK_SLACK_S).toBe(300)
    expect(uploadsSince(STARTED)).toBe(STARTED / 1000 - 300)
    expect(logUploadSelector(STARTED, LOGIN)).toEqual({
      timestamp: { $gte: STARTED / 1000 - 300 },
      'loggedInUser.userId': LOGIN
    })
  })
})

describe('pickLogUpload', () => {
  it('finds none in no uploads', () => {
    expect(pickLogUpload([], expected)).toEqual({
      problem: `no upload from ${LOGIN} since the scenario started`
    })
  })

  it('picks one upload that carries the run’s platform, a device and an app version', () => {
    const doc = upload(30)
    expect(pickLogUpload([doc], expected)).toEqual({
      upload: {
        _id: doc._id,
        timestamp: doc.timestamp,
        deviceInfo: 'google raven',
        appVersion: '4.40.0',
        OS: 'android 14',
        userId: LOGIN
      }
    })
  })

  it('skips an upload from before the scenario, and the activity upload with no user', () => {
    const old = upload(-CLOCK_SLACK_S - 1)
    const activity = upload(20, { loggedInUser: undefined })
    expect(pickLogUpload([old, activity], expected)).toEqual({
      problem: `no upload from ${LOGIN} since the scenario started`
    })
    // Within the slack, a phone clock a little behind still counts:
    expect('upload' in pickLogUpload([upload(-60)], expected)).toBe(true)
    // Another login's upload is not this run's:
    expect(
      'problem' in
        pickLogUpload(
          [upload(30, { loggedInUser: { userId: 'other', wallets: [] } })],
          expected
        )
    ).toBe(true)
  })

  it('passes over an upload that was there before the app sent its own', () => {
    // An earlier run on a reused stack, a minute before this one started:
    const before = upload(-60, { _id: 'before_info' })
    const earlier = new Set([before._id as string])
    expect(pickLogUpload([before], { ...expected, earlier })).toEqual({
      problem: `no upload from ${LOGIN} since the scenario started`
    })
    const mine = upload(30)
    expect(pickLogUpload([before, mine], { ...expected, earlier })).toEqual({
      upload: expect.objectContaining({ _id: mine._id })
    })
  })

  it('takes any version string, since the build may be of another GUI ref', () => {
    expect(
      'upload' in
        pickLogUpload([upload(30, { appVersion: '4.39.0' })], expected)
    ).toBe(true)
    expect(
      'upload' in
        pickLogUpload([upload(30, { appVersion: '4.41.0-rc.1' })], expected)
    ).toBe(true)
  })

  it('names what is wrong with each upload that does not fit', () => {
    const ios = upload(30, { OS: 'ios 26.1' })
    const noDevice = upload(31, { deviceInfo: ' ' })
    const version = upload(32, { appVersion: 'unknown' })
    const result = pickLogUpload([ios, noDevice, version], expected)
    expect(result).toEqual({
      problem: [
        `${ios._id as string}: OS is "ios 26.1", not android`,
        `${noDevice._id as string}: deviceInfo is " "`,
        `${version._id as string}: appVersion is "unknown", not a version`
      ].join('; ')
    })
    // A field the server left out reads as empty:
    expect(
      pickLogUpload([upload(30, { appVersion: undefined })], expected)
    ).toEqual({
      problem: `${upload(30)._id as string}: appVersion is "", not a version`
    })
    expect(
      pickLogUpload([upload(30, { OS: undefined, deviceInfo: 7 })], expected)
    ).toEqual({ problem: `${upload(30)._id as string}: OS is "", not android` })
  })

  it('wants an iPhone’s device to be Apple’s', () => {
    const ios = { ...expected, platform: 'ios' as const }
    const iphone = upload(30, {
      OS: 'ios 26.1',
      deviceInfo: 'Apple iPhone15,4'
    })
    expect('upload' in pickLogUpload([iphone], ios)).toBe(true)
    const odd = upload(30, { OS: 'ios 26.1', deviceInfo: 'google raven' })
    expect(pickLogUpload([odd], ios)).toEqual({
      problem: `${odd._id as string}: deviceInfo is "google raven"`
    })
  })

  it('ignores a document that is not an upload', () => {
    expect(
      pickLogUpload(
        [{ _id: '_design/timestamp' }, { _id: 'x', timestamp: 'soon' }],
        expected
      )
    ).toEqual({ problem: `no upload from ${LOGIN} since the scenario started` })
  })
})
