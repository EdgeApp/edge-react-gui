import { describe, expect, it } from '@jest/globals'

import { DEVELOP_APP_ID } from '../core/appName'
import { HarnessError } from '../core/result'
import { makeDeviceContext } from '../test/deviceContext'
import { makeFakeClock } from '../test/fakeClock'
import { makeFakeDevice } from '../test/fakeDevice'
import { AWAY_LOOK_MS, stayAway } from './background'

describe('stayAway', () => {
  it('stays on the home screen for the time, then brings the running app back', async () => {
    const device = makeFakeDevice({ foreground: 'the home screen' })
    const { clock, sleeps } = makeFakeClock()
    const away = await stayAway(makeDeviceContext(device), 12000, 'x', clock)
    expect(away).toBe(12000)
    expect(sleeps).toEqual([AWAY_LOOK_MS, AWAY_LOOK_MS, 2000])
    expect(device.steps()[0]).toBe('pressKey Home')
    expect(device.log.slice(-1)[0]).toEqual({
      command: 'launchApp',
      params: { appId: DEVELOP_APP_ID, stopApp: false }
    })
  })

  it('blames the setup when the app is in front before the time is up', async () => {
    const device = makeFakeDevice({ foreground: DEVELOP_APP_ID })
    const { clock } = makeFakeClock()
    const early = stayAway(makeDeviceContext(device), 12000, 'x', clock)
    await expect(early).rejects.toBeInstanceOf(HarnessError)
    await expect(early).rejects.toThrow('in front again 5 s after')
    expect(device.steps()).not.toContain(`launchApp ${DEVELOP_APP_ID}`)
  })

  it('blames the setup when the phone never says what is in front', async () => {
    const device = makeFakeDevice()
    const { clock } = makeFakeClock()
    const unknown = stayAway(makeDeviceContext(device), 12000, 'x', clock)
    await expect(unknown).rejects.toBeInstanceOf(HarnessError)
    await expect(unknown).rejects.toThrow('never said which app was in front')
    expect(device.steps()).not.toContain(`launchApp ${DEVELOP_APP_ID}`)
  })
})
