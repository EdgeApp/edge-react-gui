import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { HarnessFault } from '../errors'
import { execFile, type ExecResult } from '../exec'
import { checkEgress, EGRESS_COMMAND, SITEVERIFY_URLS } from './egress'

const answering = (
  result: Partial<ExecResult>
): { ssh: (command: string) => Promise<ExecResult> } => ({
  ssh: async command => {
    assert.equal(command, EGRESS_COMMAND)
    return { code: 0, stdout: '', stderr: '', ...result }
  }
})

describe('checkEgress', () => {
  it('asks each siteverify once, with a time limit', async () => {
    assert.deepEqual(SITEVERIFY_URLS, [
      'https://api.hcaptcha.com/siteverify',
      'https://api.prosopo.io/siteverify',
      'https://www.google.com/recaptcha/api/siteverify'
    ])
    // Run by a real shell, with a curl that tells what it was given:
    const { code, stdout } = await execFile('bash', [
      '-c',
      `curl() { echo "$*" >&2; printf 204; return 7; }; { ${EGRESS_COMMAND}; } 2>&1`
    ])
    assert.equal(code, 0)
    const lines = stdout.trim().split('\n')
    assert.deepEqual(
      lines.filter(line => line.startsWith('-s')),
      SITEVERIFY_URLS.map(
        url => `-s -o /dev/null --max-time 15 -w %{http_code} ${url}`
      )
    )
    const printed = lines.filter(line => !line.startsWith('-s'))
    assert.deepEqual(printed, [
      'api.hcaptcha.com 204 7',
      'api.prosopo.io 204 7',
      'www.google.com 204 7'
    ])
    // A status is an answer, even when curl then failed (a stalled body):
    assert.deepEqual(
      await checkEgress(answering({ stdout: printed.join('\n') })),
      [
        { host: 'api.hcaptcha.com', status: 204 },
        { host: 'api.prosopo.io', status: 204 },
        { host: 'www.google.com', status: 204 }
      ]
    )
  })

  it('takes any HTTP status for an answer', async () => {
    const rows = await checkEgress(
      answering({
        stdout:
          'api.hcaptcha.com 200 0\napi.prosopo.io 403 0\nwww.google.com 200 0\n'
      })
    )
    assert.deepEqual(rows, [
      { host: 'api.hcaptcha.com', status: 200 },
      { host: 'api.prosopo.io', status: 403 },
      { host: 'www.google.com', status: 200 }
    ])
  })

  it("gives curl's exit code for one host that does not answer, or all", async () => {
    const one = await checkEgress(
      answering({
        stdout:
          'api.hcaptcha.com 200 0\napi.prosopo.io 000 28\nwww.google.com 200 0\n'
      })
    )
    assert.deepEqual(one[1], { host: 'api.prosopo.io', curlExit: 28 })
    const all = await checkEgress(
      answering({
        stdout:
          'api.hcaptcha.com 000 6\napi.prosopo.io 000 28\nwww.google.com 000 7\n'
      })
    )
    assert.deepEqual(all, [
      { host: 'api.hcaptcha.com', curlExit: 6 },
      { host: 'api.prosopo.io', curlExit: 28 },
      { host: 'www.google.com', curlExit: 7 }
    ])
  })

  it('is a harness fault when the relay fails or a host has no line', async () => {
    await assert.rejects(
      checkEgress(answering({ code: 255, stderr: 'relay lost\n' })),
      (error: Error) =>
        error instanceof HarnessFault &&
        error.message ===
          'the egress check did not run on the stack (exit 255): relay lost'
    )
    const faults: Array<[Partial<ExecResult>, string]> = [
      [
        { stdout: 'api.hcaptcha.com 200 0\nwww.google.com 200 0\n' },
        'it printed no line for it'
      ],
      // No curl on the machine prints no status:
      [
        {
          stdout:
            'api.hcaptcha.com 200 0\napi.prosopo.io  127\nwww.google.com 200 0\n',
          stderr: 'bash: curl: command not found\n'
        },
        'it printed "api.prosopo.io  127": bash: curl: command not found'
      ]
    ]
    for (const [result, why] of faults)
      await assert.rejects(
        checkEgress(answering(result)),
        (error: Error) =>
          error instanceof HarnessFault &&
          error.message ===
            `the egress check gave no status for api.prosopo.io: ${why}`
      )
  })
})
