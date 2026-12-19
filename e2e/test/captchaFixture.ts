import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/** The committed CAPTCHA modes, unchecked. Each call's own copy, to edit. */
export const captchaFixture = (): any =>
  JSON.parse(
    readFileSync(
      join(__dirname, '..', 'fixtures', 'stack', 'captcha.json'),
      'utf8'
    )
  )
