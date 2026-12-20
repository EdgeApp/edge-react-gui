import { describe, expect, it } from '@jest/globals'

import { DEVELOP_APP_ID, edgeAppName, PRODUCTION_APP_ID } from './appName'
import { HarnessError } from './result'

describe('edgeAppName', () => {
  it('names each Edge app as the phone does', () => {
    expect(DEVELOP_APP_ID).toBe('app.edge.develop')
    expect(PRODUCTION_APP_ID).toBe('co.edgesecure.app')
    expect(edgeAppName(DEVELOP_APP_ID)).toBe('Edge Develop')
    expect(edgeAppName(PRODUCTION_APP_ID)).toBe('Edge')
  })

  it('refuses an app it does not know', () => {
    expect(() => edgeAppName('app.edge.other')).toThrow(
      new HarnessError('No app name is known for app.edge.other')
    )
    expect(() => edgeAppName('app.edge.other')).toThrow(HarnessError)
  })
})
