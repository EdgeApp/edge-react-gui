import { asMaybe } from 'cleaners'
import type { EdgeAccount } from 'edge-core-js'

import { CONFIG } from '../../config'
import {
  asErrorResponse,
  asLoginPayload,
  type LoginPayload,
  type LoginUpdatePayload,
  type PushRequestBody,
  wasLoginUpdatePayload,
  wasPushRequestBody
} from '../../controllers/action-queue/types/pushApiTypes'
import { stackOr } from '../e2eStack'
import { resolveApiKey, resolveApiKeyAsync } from '../edgeApiSigner'
import { base58 } from '../encoding'

/** The push server: a saved test stack's, or else the configured one. */
async function pushServerUri(): Promise<string> {
  const [uri] = await stackOr('push', [CONFIG.ACTION_QUEUE.pushServerUri])
  return uri
}

export interface PushClient {
  getPushEvents: () => Promise<LoginPayload>
  getPushRequestBody: (payload?: LoginUpdatePayload) => PushRequestBody
  uploadPushEvents: (payload: LoginUpdatePayload) => Promise<void>
}

export const makePushClient = (
  account: EdgeAccount,
  clientId: string
): PushClient => {
  const instance: PushClient = {
    async getPushEvents(): Promise<LoginPayload> {
      // Warm the native key before building a sync request body.
      await resolveApiKeyAsync()
      const requestBody = this.getPushRequestBody()
      if (requestBody.apiKey === '') {
        throw new Error('PushClient: missing Edge API key')
      }

      const response = await fetch(`${await pushServerUri()}/v2/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: wasPushRequestBody(requestBody)
      })

      if (!response.ok) {
        throw new Error(`Request failed with ${response.status}`)
      }

      const data = await response.json()
      const loginPayload = asLoginPayload(data)

      return loginPayload
    },

    getPushRequestBody(payload?: LoginUpdatePayload): PushRequestBody {
      const data = payload != null ? wasLoginUpdatePayload(payload) : undefined
      return {
        apiKey: resolveApiKey(),
        deviceId: clientId,
        loginId: base58.parse(account.rootLoginId),
        data
      }
    },

    async uploadPushEvents(payload: LoginUpdatePayload): Promise<void> {
      await resolveApiKeyAsync()
      const requestBody = instance.getPushRequestBody(payload)
      if (requestBody.apiKey === '') {
        throw new Error('PushClient: missing Edge API key')
      }
      const response = await fetch(`${await pushServerUri()}/v2/login/update`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: wasPushRequestBody(requestBody)
      })

      if (!response.ok) {
        const responseBody = await response.text()
        const responseData = asMaybe(asErrorResponse)(responseBody)
        console.error(
          'Failed push-server request:',
          JSON.stringify(
            {
              requestBodyData: requestBody.data,
              responseBody,
              responseData,
              responseStatus: response.status
            },
            null,
            2
          )
        )
        throw new Error(`Request failed with ${response.status}`)
      }
    }
  }
  return instance
}
