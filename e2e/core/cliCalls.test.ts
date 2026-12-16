/**
 * @jest-environment node
 */
import { describe, expect, it } from '@jest/globals'

import {
  callCli,
  cliCallProblem,
  type CliRunner,
  parseCliJson
} from './cliCalls'
import { HarnessError } from './result'

describe('cliCallProblem', () => {
  it('accepts a command, its flags and EDGE_CLI_* variables', () => {
    expect(
      cliCallProblem(['login-with-password', '--username=alice'], {
        EDGE_CLI_PASSWORD: 'secret'
      })
    ).toBeUndefined()
  })

  it.each([
    ['--stack', 'p02'],
    ['--stack=p02'],
    ['-t'],
    ['--fake'],
    ['-d', '/tmp/x'],
    ['--directory=/tmp/x'],
    ['-k', 'key'],
    ['--config=x.json'],
    ['--password=hunter2'],
    ['-p', 'hunter2'],
    ['--pin=1234'],
    ['--login-key=abc']
  ])('refuses the runner-owned or secret flag in %s', (...args) => {
    expect(cliCallProblem(['account-info', ...args], {})).toMatch(
      /is the runner's to set, or a secret/
    )
  })

  it('refuses a variable that is not EDGE_CLI_*, or is the runner’s', () => {
    expect(cliCallProblem([], { HOME: '/x' })).toMatch(/HOME is not/)
    expect(cliCallProblem([], { EDGE_CLI_API_KEY: 'k' })).toMatch(
      /EDGE_CLI_API_KEY is not/
    )
    expect(cliCallProblem([], { EDGE_CLI_FORCE_KEYS_JSON: '0' })).toMatch(
      /EDGE_CLI_FORCE_KEYS_JSON is not/
    )
    expect(cliCallProblem([], { edge_cli_pin: '1' })).toMatch(/is not/)
  })

  it('refuses values that are not strings', () => {
    expect(cliCallProblem([3 as unknown as string], {})).toMatch(
      /3 is not a string/
    )
    expect(
      cliCallProblem([], { EDGE_CLI_PIN: 1234 as unknown as string })
    ).toMatch(/EDGE_CLI_PIN is not a string/)
  })
})

describe('parseCliJson', () => {
  it('parses an object or an array, trimmed', () => {
    expect(parseCliJson(' {"a":1}\n')).toEqual({ a: 1 })
    expect(parseCliJson('[1,2]')).toEqual([1, 2])
  })
  it('answers undefined for text, nothing, or broken JSON', () => {
    expect(parseCliJson('ok')).toBeUndefined()
    expect(parseCliJson('')).toBeUndefined()
    expect(parseCliJson('{"a":')).toBeUndefined()
  })
})

describe('callCli', () => {
  const runner = (
    stdout: string,
    code = 0
  ): {
    cli: CliRunner
    calls: Array<{ args: string[]; env: Record<string, string> }>
  } => {
    const calls: Array<{ args: string[]; env: Record<string, string> }> = []
    const cli: CliRunner = {
      run: async (args, env) => {
        calls.push({ args, env })
        return { code, stdout, stderr: '' }
      }
    }
    return { cli, calls }
  }

  it('runs the call, parses its JSON and logs its exit code', async () => {
    const { cli, calls } = runner('{"sessionId":"sess_1"}\n')
    const lines: string[] = []
    const answer = await callCli(
      cli,
      ['login-with-password', '--username=alice'],
      { env: { EDGE_CLI_PASSWORD: 'pw' } },
      line => lines.push(line)
    )
    expect(answer).toEqual({
      code: 0,
      stdout: '{"sessionId":"sess_1"}\n',
      stderr: '',
      json: { sessionId: 'sess_1' }
    })
    expect(calls).toEqual([
      {
        args: ['login-with-password', '--username=alice'],
        env: { EDGE_CLI_PASSWORD: 'pw' }
      }
    ])
    expect(lines).toEqual(['cli login-with-password: exit 0'])
  })

  it('answers a nonzero exit and text output without json', async () => {
    const { cli } = runner('usage', 2)
    const answer = await callCli(cli, [], {}, () => {})
    expect(answer).toEqual({ code: 2, stdout: 'usage', stderr: '' })
  })

  it('throws a harness error, running nothing, for a refused call', async () => {
    const { cli, calls } = runner('{}')
    await expect(
      callCli(cli, ['--stack=p09', 'account-info'], {}, () => {})
    ).rejects.toThrow(HarnessError)
    expect(calls).toEqual([])
  })
})
