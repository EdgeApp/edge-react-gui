/**
 * @jest-environment node
 */
import { describe, expect, it } from '@jest/globals'

import { KEY_MATERIAL_ENV } from '../../src/cli/secretFlags'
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
    ['--stack', 'p02', 'account-info'],
    ['--stack=p02', 'account-info'],
    ['-t', 'account-info'],
    ['--fake', 'account-info'],
    ['-d', '/tmp/x', 'account-info'],
    ['-k', 'key', 'account-info'],
    ['-a', 'other', 'account-info'],
    ['--app-id=other', 'account-info'],
    ['--config=x.json', 'account-info'],
    ['--session', 'sess_x', 'account-info']
  ])('refuses a global flag before the command, in %s', (...args) => {
    expect(cliCallProblem(args, {})).toMatch(
      /the first argument must be a command/
    )
  })

  it('never quotes a misplaced flag, which may carry a secret', () => {
    const problem = cliCallProblem(['--password=hunter2', 'login'], {})
    expect(problem).toMatch(/must be a command, not a flag/)
    expect(problem).not.toContain('hunter2')
  })

  it('refuses no command at all', () => {
    expect(cliCallProblem([], {})).toMatch(/must be a command, not nothing/)
  })

  it.each([
    ['--password=hunter2'],
    ['-p', 'hunter2'],
    ['-p=hunter2'],
    ['--pin=1234'],
    ['--login-key=abc'],
    ['--otp-reset-token=abc'],
    ['--recovery-key=abc'],
    ['--session=sess_x']
  ])('refuses the secret flag in %s', (...args) => {
    const problem = cliCallProblem(['account-info', ...args], {})
    expect(problem).toMatch(/is a secret flag/)
    expect(problem).not.toContain('hunter2')
  })

  it.each([['--api-key=hunter2'], ['--api-key', 'hunter2'], ['-k', 'hunter2']])(
    "refuses the api key in %s as the runner's",
    (...args) => {
      const problem = cliCallProblem(['account-info', ...args], {})
      expect(problem).toBe(
        "ctx.cli: --api-key is the runner's: every session signs with the stack's cli key"
      )
    }
  )

  it('refuses any other single-dash argument after the command, never quoting it', () => {
    for (const arg of ['-phunter2', '-x', '-Phunter2']) {
      const problem = cliCallProblem(['account-info', arg], {})
      expect(problem).toMatch(/single-dash argument/)
      expect(problem).not.toContain('hunter2')
    }
  })

  it('refuses any flag with a capital letter, never quoting it', () => {
    for (const arg of [
      '--Password=hunter2',
      '--PIN=hunter2',
      '--Import-Text=hunter2 words',
      '--URI=hunter2',
      '--OUT=/hunter2'
    ]) {
      const problem = cliCallProblem(['create-currency-wallet', arg], {})
      expect(problem).toMatch(/capital letter/)
      expect(problem).not.toContain('hunter2')
    }
  })

  it('refuses the commands that take a sync key on their command line', () => {
    for (const command of [
      'admin-repo-list',
      'admin-repo-set',
      'admin-repo-delete',
      'admin-sync-repo'
    ]) {
      expect(cliCallProblem([command, 'deadbeef'], {})).toMatch(
        /takes a sync key/
      )
    }
  })

  it('takes key material only as @env, on every command the CLI reads it on', () => {
    for (const [command, flags] of Object.entries(KEY_MATERIAL_ENV)) {
      // A command refused outright (admin-repo-set takes a sync key) never
      // reaches its flags:
      if (cliCallProblem([command], {}) != null) continue
      for (const flag of Object.keys(flags)) {
        expect(cliCallProblem([command, `--${flag}=seed words`], {})).toMatch(
          /carries key material/
        )
        expect(cliCallProblem([command, `--${flag}`, 'seed'], {})).toMatch(
          /carries key material/
        )
        expect(cliCallProblem([command, `--${flag}=@env`], {})).toBeUndefined()
        expect(
          cliCallProblem([command, `--${flag}`, '@env'], {})
        ).toBeUndefined()
      }
    }
  })

  it('lets the same flag through as plain input on other commands', () => {
    for (const command of ['spend', 'make-spend', 'get-max-spendable']) {
      expect(
        cliCallProblem(
          [command, '--wallet-id=w', '--spend-info={"spendTargets":[]}'],
          {}
        )
      ).toBeUndefined()
    }
    expect(
      cliCallProblem(['encode-uri', '--uri=bitcoin:abc'], {})
    ).toBeUndefined()
  })

  it('refuses --out, and the commands that print keys', () => {
    expect(
      cliCallProblem(['get-transactions', '--out=/etc/x.csv'], {})
    ).toMatch(/--out writes outside the run directory/)
    for (const command of [
      'all-keys',
      'get-raw-private-key',
      'get-display-private-key',
      'get-login-key',
      'otp-key',
      'get-wallet-info',
      'get-pin',
      'admin-repo-get'
    ]) {
      expect(cliCallProblem([command], {})).toMatch(/prints keys/)
    }
  })

  it('refuses a variable that is not EDGE_CLI_*, or is the runner’s', () => {
    expect(cliCallProblem(['account-info'], { HOME: '/x' })).toMatch(
      /HOME is not/
    )
    expect(cliCallProblem(['account-info'], { EDGE_CLI_API_KEY: 'k' })).toMatch(
      /EDGE_CLI_API_KEY is not/
    )
    expect(
      cliCallProblem(['account-info'], { EDGE_CLI_FORCE_KEYS_JSON: '0' })
    ).toMatch(/EDGE_CLI_FORCE_KEYS_JSON is not/)
    expect(cliCallProblem(['account-info'], { edge_cli_pin: '1' })).toMatch(
      /is not/
    )
  })

  it('refuses values that are not strings', () => {
    expect(cliCallProblem([3 as unknown as string], {})).toMatch(
      /3 is not a string/
    )
    expect(
      cliCallProblem(['account-info'], {
        EDGE_CLI_PIN: 1234 as unknown as string
      })
    ).toMatch(/EDGE_CLI_PIN is not a string/)
  })
})

describe('parseCliJson', () => {
  it('answers a JSON string, number or boolean as no json', () => {
    expect(parseCliJson('"text"')).toBeUndefined()
    expect(parseCliJson('3')).toBeUndefined()
  })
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
    const answer = await callCli(cli, ['account-info'], {}, () => {})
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
