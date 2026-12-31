import { describe, expect, it } from '@jest/globals'

import { endsInSecret, lastSegmentIndex } from '../../cli/secretPath'

describe('endsInSecret', () => {
  it.each([
    '/admin/repo-get/id',
    '/admin/lobby-handle/delete/id',
    '/account/sess/fetch-lobby/id',
    '/account/sess/approve-login-request/id',
    '/pending-edge-login/id',
    '/pending-edge-login/cancel-request/id'
  ])('finds the id at the end of %s', path => {
    for (const end of ['', '/', '//']) {
      const parts = (path + end).split('/')
      expect(endsInSecret(parts)).toBe(true)
      expect(parts[lastSegmentIndex(parts)]).toBe('id')
    }
    // And nothing to hide when the id is missing:
    for (const end of ['', '/', '//']) {
      const parts = path.replace(/\/id$/, end).split('/')
      expect(endsInSecret(parts)).toBe(path === '/admin/lobby-handle/delete/id')
    }
  })

  it.each(['', '/', '/engine/status', '/account/sess', '/account/sess/uri/id'])(
    'finds none in "%s"',
    path => {
      expect(endsInSecret(path.split('/'))).toBe(false)
    }
  )
})
