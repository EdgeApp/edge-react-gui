import { describe, expect, it, jest } from '@jest/globals'
import * as deviceInfo from 'react-native-device-info'
import RNFS from 'react-native-fs'
import { base64url } from 'rfc4648'

import {
  getQaMessengerIdentity,
  parseQaFixture
} from '../../util/intercomQaIdentity'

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
  it('does not consult local identity storage for a normal app or another Messenger origin', async () => {
    const mkdir = jest.spyOn(RNFS, 'mkdir')
    const app = jest.spyOn(deviceInfo, 'getBundleId')
    try {
      app.mockReturnValue('co.edgesecure.app')
      expect(
        await getQaMessengerIdentity(
          'ourx4xix',
          'https://support.edge.app/hc/en-us?chat=open',
          'https://api-iam.intercom.io'
        )
      ).toBeUndefined()
      app.mockReturnValue('app.edge.intercomqa')
      expect(
        await getQaMessengerIdentity(
          'ourx4xix',
          'https://unrelated.invalid',
          'https://api-iam.intercom.io'
        )
      ).toBeUndefined()
      expect(mkdir).not.toHaveBeenCalled()
    } finally {
      app.mockRestore()
      mkdir.mockRestore()
    }
  })
})
