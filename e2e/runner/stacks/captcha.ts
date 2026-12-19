// A stack's CAPTCHA modes, the checkout's e2e/fixtures/stack/captcha.json.
// `stack up` starts the login server in `off` and hands every mode to the
// control server, which sets one on `POST /login/captcha`.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { asCaptchaModes, type CaptchaModes } from '../../stack/captcha'
import { Blocked } from '../errors'

/** The checkout's own CAPTCHA modes file. */
export const checkoutCaptchaPath = (checkout: string): string =>
  join(checkout, 'e2e', 'fixtures', 'stack', 'captcha.json')

/**
 * Reads a checkout's CAPTCHA modes. A missing file, bad JSON or a bad shape
 * blocks, naming the file.
 */
export function readCaptchaModes(checkout: string): CaptchaModes {
  const path = checkoutCaptchaPath(checkout)
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    const { code, message } = error as NodeJS.ErrnoException
    throw new Blocked(
      code === 'ENOENT'
        ? `the CAPTCHA modes file ${path} is missing`
        : `the CAPTCHA modes file ${path} cannot be read: ${message}`
    )
  }
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch (error) {
    throw new Blocked(`the CAPTCHA modes file ${path} is not valid JSON`)
  }
  try {
    return asCaptchaModes(json)
  } catch (error) {
    throw new Blocked(`${path}: ${(error as Error).message}`)
  }
}
