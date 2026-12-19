// Whether a stack reaches the CAPTCHA providers. The login server sends each
// solved CAPTCHA to its provider's siteverify, so a scenario that solves one
// needs that host to answer from the stack.

import { HarnessFault } from '../errors'
import type { Remote } from '../exec'

/**
 * Each CAPTCHA provider's siteverify: a copy of `captchaVerifiers` in
 * edge-login-server src/routes/challenge-routes.ts. Compare them when its
 * pin moves.
 */
export const SITEVERIFY_URLS = [
  'https://api.hcaptcha.com/siteverify',
  'https://api.prosopo.io/siteverify',
  'https://www.google.com/recaptcha/api/siteverify'
]

/** What one host gave: the HTTP status it answered, or curl's exit code. */
export type EgressRow =
  | { host: string; status: number }
  | { host: string; curlExit: number }

/** curl's `%{http_code}` when no HTTP answer came. */
const NO_ANSWER = '000'

/**
 * The shell command: one GET per URL, each printing its host, HTTP status
 * and curl's exit code. It ends 0 whatever the hosts gave, so a failure is
 * the relay's.
 */
export const EGRESS_COMMAND = [
  `try() { status=$(curl -s -o /dev/null --max-time 15 -w '%{http_code}' "$2"); echo "$1 $status $?"; }`,
  ...SITEVERIFY_URLS.map(url => `try ${new URL(url).host} ${url}`)
].join('; ')

/**
 * Asks a stack machine whether each siteverify host answers it. Any HTTP
 * status is an answer, since some refuse a GET with no token. A failed
 * relay, or a host the output gives no status for, says nothing about the
 * provider, and is a HarnessFault.
 */
export async function checkEgress(
  remote: Pick<Remote, 'ssh'>
): Promise<EgressRow[]> {
  const { code, stdout, stderr } = await remote.ssh(EGRESS_COMMAND)
  if (code !== 0)
    throw new HarnessFault(
      `the egress check did not run on the stack (exit ${code}): ${stderr.trim()}`
    )
  const lines = stdout.split('\n').map(line => line.trim())
  return SITEVERIFY_URLS.map(url => {
    const { host } = new URL(url)
    const line = lines.find(row => row.split(' ')[0] === host)
    const [, status = '', curlExit = ''] = line?.split(' ') ?? []
    if (!/^\d{3}$/.test(status) || !/^\d+$/.test(curlExit))
      throw new HarnessFault(
        [
          `the egress check gave no status for ${host}`,
          line == null ? 'it printed no line for it' : `it printed "${line}"`,
          ...(stderr.trim() === '' ? [] : [stderr.trim()])
        ].join(': ')
      )
    return status === NO_ANSWER
      ? { host, curlExit: Number(curlExit) }
      : { host, status: Number(status) }
  })
}
