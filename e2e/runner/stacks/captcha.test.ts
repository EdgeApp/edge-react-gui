import assert from 'node:assert/strict'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { describe, it } from 'node:test'

import { Blocked } from '../errors'
import { CHECKOUT } from '../load'
import { guiCheckout } from '../test/fakes'
import { checkoutCaptchaPath, readCaptchaModes } from './captcha'

describe('readCaptchaModes', () => {
  it("reads this checkout's own modes", () => {
    const modes = readCaptchaModes(CHECKOUT)
    assert.deepEqual(modes.off.challengeCreationsPerSecond, {
      altcha: 1000000000
    })
    assert.equal(Object.keys(modes).length, 6)
  })

  it('blocks on a missing file, bad JSON and a bad shape, naming the file', () => {
    const { path: checkout } = guiCheckout()
    const path = checkoutCaptchaPath(checkout)
    const refusal = (): string => {
      try {
        readCaptchaModes(checkout)
      } catch (error) {
        assert.ok(error instanceof Blocked)
        return error.message
      }
      return 'no refusal'
    }
    writeFileSync(path, '{"off":{}}')
    assert.equal(refusal(), `${path}: captcha.altcha is missing`)
    writeFileSync(path, '{ nope')
    assert.equal(refusal(), `the CAPTCHA modes file ${path} is not valid JSON`)
    rmSync(path)
    assert.equal(refusal(), `the CAPTCHA modes file ${path} is missing`)
    // One that is there and cannot be read is not called missing:
    mkdirSync(path)
    assert.match(refusal(), / cannot be read: EISDIR/)
    assert.ok(refusal().startsWith(`the CAPTCHA modes file ${path} `))
  })
})
