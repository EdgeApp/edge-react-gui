import { describe, expect, it } from '@jest/globals'

import { asConfigJson } from '../configKeysSchema'
import { edgeConfig } from '../theme/edgeConfig'

describe('asConfigJson', () => {
  it('defaults the action queue to the push server the app registers with', () => {
    const [pushServer] = edgeConfig.notificationServers
    expect(asConfigJson({}).ACTION_QUEUE.pushServerUri).toBe(pushServer)
    expect(asConfigJson({ ACTION_QUEUE: {} }).ACTION_QUEUE.pushServerUri).toBe(
      pushServer
    )
  })

  it('keeps a configured push server', () => {
    const pushServerUri = 'https://push.example'
    expect(
      asConfigJson({ ACTION_QUEUE: { pushServerUri } }).ACTION_QUEUE
        .pushServerUri
    ).toBe(pushServerUri)
  })
})
