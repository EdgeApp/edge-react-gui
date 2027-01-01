import { describe, expect, it } from '@jest/globals'

import { OTP_KEYS } from '../../../test/fakeEdge'
import {
  describeScenario,
  onFakeClock,
  runOnEdge
} from '../../../test/scenarioOnEdge'
import otpScene from './otpScene.e2e'

describeScenario(
  'the 2FA scene',
  otpScene.scenarios.codeAndDisable,
  [
    'off-at-first',
    'on',
    'still-on-after-back',
    'still-on-after-cancel',
    'off',
    'on-again'
  ],
  [
    ['copySaysNothing', 'off-at-first'],
    ['backTurnsOff', 'on'],
    ['disableNeverAsks', 'still-on-after-back'],
    ['cancelTurnsOff', 'still-on-after-back'],
    ['confirmKeepsOn', 'still-on-after-cancel'],
    ['sameKeyAgain', 'off'],
    ['serverHasOtherKey', 'off']
  ]
)

describe('the 2FA key', () => {
  onFakeClock()

  it('the 2FA keys are in no step, log line or checkpoint', async () => {
    const { device, logs, checkpoints } = await runOnEdge(
      otpScene.scenarios.codeAndDisable
    )
    const written = JSON.stringify([device.log, logs, checkpoints])
    for (const key of OTP_KEYS) expect(written).not.toContain(key)
  })

  it('a key that is not copied is still put away, and not named', async () => {
    const { device, error } = await runOnEdge(
      otpScene.scenarios.codeAndDisable,
      ['copySaysNothing']
    )
    expect(String(error)).toContain('did not show')
    expect(String(error)).not.toContain(OTP_KEYS[0])
    const texts = JSON.stringify(await device.hierarchy())
    expect(texts).toContain('Show 2FA code')
    expect(texts).not.toContain(OTP_KEYS[0])
  })

  it('a toast that a slow read misses is raised by another tap', async () => {
    const { error } = await runOnEdge(otpScene.scenarios.codeAndDisable, [
      'toastMissedOnce'
    ])
    expect(error).toBeUndefined()
  })
})
