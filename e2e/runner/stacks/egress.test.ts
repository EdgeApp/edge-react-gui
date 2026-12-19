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
    const calls = lines.filter(line => line.startsWith('-s'))
    assert.deepEqual(
      calls.map(call => call.split(' ').slice(-1)[0]),
      SITEVERIFY_URLS
    )
    for (const call of calls) assert.match(call, /--max-time 15 /)
    assert.deepEqual(
      lines.filter(line => !line.startsWith('-s')),
      ['api.hcaptcha.com 204 7', 'api.prosopo.io 204 7', 'www.google.com 204 7']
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
    for (const stdout of [
      'api.hcaptcha.com 200 0\nwww.google.com 200 0\n',
      // No curl on the machine prints no status:
      'api.hcaptcha.com 200 0\napi.prosopo.io  127\nwww.google.com 200 0\n'
    ])
      await assert.rejects(
        checkEgress(answering({ stdout })),
        (error: Error) =>
          error instanceof HarnessFault &&
          error.message === 'the egress check said nothing about api.prosopo.io'
      )
  })
})
