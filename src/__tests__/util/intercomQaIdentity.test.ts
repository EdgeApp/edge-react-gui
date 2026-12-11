import { describe, expect, it, jest } from '@jest/globals'
import * as deviceInfo from 'react-native-device-info'
import RNFS from 'react-native-fs'
import { base64url } from 'rfc4648'

import intercomQaConfig from '../../../deployPatches/intercom-qa/config.json'
import { CONFIG } from '../../config'
import { asConfigJson } from '../../configKeysSchema'
import {
  getQaMessengerIdentity,
  parseQaFixture
} from '../../util/intercomQaIdentity'

jest.mock('../../config', () => ({ CONFIG: { ENABLE_INTERCOM_QA: false } }))
jest.mock('react-native-device-info', () => ({ getBundleId: jest.fn() }))

const id = 'edge-qa-install-8a2a4196-88d1-40b1-a8e6-4bfbbc5b1976'
const now = 1234567
const claims = { user_id: id, iat: now, exp: now + 600 }

// Deliberately NOT signed; these tests only exercise local input validation.
const encode = (x: unknown): string =>
  base64url.stringify(
    Uint8Array.from(JSON.stringify(x), c => c.charCodeAt(0)),
    { pad: false }
  )
const token = (payload: object, alg = 'HS256'): string =>
  [encode({ alg }), encode(payload), 'A'.repeat(43)].join('.')
const fixture = (payload: object, mode = 'boot', alg = 'HS256'): string =>
  JSON.stringify({ mode, token: token(payload, alg) })

describe('local QA chat credential', () => {
  it.each(['boot', 'manual'])(
    'accepts only the installation’s own fixture (%s)',
    mode => {
      expect(parseQaFixture(fixture(claims, mode), id, now)).toEqual({
        mode,
        token: token(claims),
        expires: now + 600
      })
    }
  )
  it.each([
    {
      ...claims,
      user_id: 'edge-qa-install-34d04e94-d4c5-4f20-903c-4b93ab301ad0'
    },
    { ...claims, user_id: 'not-a-qa-identity' },
    { ...claims, email: 'qa@example.invalid' },
    { ...claims, exp: now },
    { ...claims, exp: now + 86400 },
    { ...claims, iat: now + 60 },
    { ...claims, exp: 'no timestamp' }
  ])('rejects an unrelated, stale, or overscoped fixture', payload => {
    expect(parseQaFixture(fixture(payload), id, now)).toBeUndefined()
  })
  it('does not accept an unsigned identity, unknown mode, malformed or oversized file', () => {
    for (const raw of [
      fixture(claims, 'boot', 'none'),
      fixture(claims, 'not-supported'),
      id,
      '{',
      'x'.repeat(8200)
    ]) {
      expect(parseQaFixture(raw, id, now)).toBeUndefined()
    }
  })
})

describe('QA build boundary', () => {
  const site = 'https://support.edge.app/hc/en-us?chat=open'
  const api = 'https://api-iam.intercom.io'
  it('opts in only the QA build seed, using live servers', () => {
    expect(asConfigJson({}).ENABLE_INTERCOM_QA).toBe(false)
    const config = asConfigJson(intercomQaConfig)
    expect(config.ENABLE_INTERCOM_QA).toBe(true)
    expect(config.ENABLE_TEST_SERVERS).toBe(false)
    expect(config.ENABLE_MAESTRO_BUILD).toBe(false)
    expect(config.LOGIN_SERVER).toBeUndefined()
    expect(config.INFO_SERVER).toBeUndefined()
  })

  it.each([
    { enabled: false, bundle: 'app.edge.develop', origin: site },
    { enabled: true, bundle: 'co.edgesecure.app', origin: site },
    { enabled: true, bundle: 'app.edge.beta', origin: site },
    {
      enabled: true,
      bundle: 'app.edge.develop',
      origin: 'https://unrelated.invalid'
    }
  ])(
    'rejects flag=$enabled / $bundle / $origin before storage access',
    async ({ enabled, bundle, origin }) => {
      CONFIG.ENABLE_INTERCOM_QA = enabled
      const mkdir = jest.spyOn(RNFS, 'mkdir')
      const app = jest.spyOn(deviceInfo, 'getBundleId').mockReturnValue(bundle)
      try {
        expect(
          await getQaMessengerIdentity('ourx4xix', origin, api)
        ).toBeUndefined()
        expect(mkdir).not.toHaveBeenCalled()
      } finally {
        CONFIG.ENABLE_INTERCOM_QA = false
        app.mockRestore()
        mkdir.mockRestore()
      }
    }
  )

  it('reads the local QA fixture in the opted-in Develop build', async () => {
    CONFIG.ENABLE_INTERCOM_QA = true
    jest.spyOn(deviceInfo, 'getBundleId').mockReturnValue('app.edge.develop')
    const iat = Math.floor(Date.now() / 1000)
    const liveClaims = { user_id: id, iat, exp: iat + 600 }
    const raw = fixture(liveClaims)
    try {
      jest.spyOn(RNFS, 'exists').mockResolvedValue(true)
      jest
        .spyOn(RNFS, 'readFile')
        .mockResolvedValueOnce(id)
        .mockResolvedValueOnce(raw)
      jest.spyOn(RNFS, 'stat').mockResolvedValue({
        name: 'fixture.json',
        path: '/qa/fixture.json',
        originalFilepath: '/qa/fixture.json',
        isFile: () => true,
        isDirectory: () => false,
        size: raw.length,
        mode: 0o600,
        ctime: iat,
        mtime: iat
      })
      expect(await getQaMessengerIdentity('ourx4xix', site, api)).toEqual({
        mode: 'boot',
        token: token(liveClaims),
        expires: liveClaims.exp
      })
    } finally {
      CONFIG.ENABLE_INTERCOM_QA = false
      jest.restoreAllMocks()
    }
  })
})
