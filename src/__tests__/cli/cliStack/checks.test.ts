import { beforeEach, describe, expect, it, jest } from '@jest/globals'

import {
  type Checks,
  type CliAnswer,
  describeAnswer,
  describeError,
  makeChecks,
  refusalDetails
} from '../../../../scripts/cliStack/checks'

let passed: string[]
let refused: string[]
let checks: Checks
beforeEach(() => {
  passed = []
  refused = []
  checks = makeChecks({
    passed: label => passed.push(label),
    refusedCommand: command => refused.push(command),
    sleep: async () => {}
  })
})

const refusal = (code: string, exit: number): CliAnswer => ({
  command: 'logout',
  code: exit,
  stdout: '',
  stderr: JSON.stringify(
    { error: { code, message: 'No.', status: 400 } },
    null,
    2
  ),
  seconds: 1
})

describe('check and equal', () => {
  it('pass, and say so', () => {
    checks.check('it holds', true)
    checks.equal('same', { a: [1] }, { a: [1] })
    expect(passed).toEqual(['it holds', 'same'])
  })

  it('fail with the check, what was expected and what came', () => {
    expect(() => {
      checks.check('it holds', false, 'nothing')
    }).toThrow(
      'it holds\n  expected: that it holds\n  the CLI answered: nothing'
    )
    expect(() => {
      checks.equal('same', { a: 1 }, { a: 2 })
    }).toThrow('same\n  expected: {"a":2}\n  the CLI answered: {"a":1}')
    expect(() => {
      checks.equal('same', undefined, 2)
    }).toThrow('the CLI answered: nothing')
    expect(passed).toEqual([])
  })
})

describe('succeeded', () => {
  it('needs exit 0, and says what came else', () => {
    checks.succeeded('yes', { ...refusal('', 0), stdout: '{}', stderr: '' })
    expect(passed).toEqual(['yes'])
    expect(() => {
      checks.succeeded('yes', refusal('NOT_FOUND', 4))
    }).toThrow(
      'yes\n  expected: logout to succeed\n  the CLI answered: exit 4, NOT_FOUND: No.'
    )
    expect(() => {
      checks.succeeded('yes', { ...refusal('', 0), killed: true })
    }).toThrow('nothing in 1 s')
  })
})

describe('an answer', () => {
  it('gives its details, whatever stands around them', () => {
    const body = (details: unknown): CliAnswer => ({
      ...refusal('OTP_REQUIRED', 3),
      stderr: `A warning.\n${JSON.stringify({
        error: { code: 'OTP_REQUIRED', message: 'No.', status: 401, details }
      })}\nUsage: edge-cli {command}`
    })
    expect(refusalDetails(body({ reason: 'ip' }))).toEqual({ reason: 'ip' })
    expect(refusalDetails(body(undefined))).toEqual({})
    expect(refusalDetails({ ...refusal('', 0), stderr: '' })).toEqual({})
  })

  it('names the signal that ended the client', () => {
    const answer = { ...refusal('X', -1), signal: 'SIGSEGV' as const }
    expect(describeAnswer(answer)).toBe('SIGSEGV, X: No.')
  })
})

describe('describeError', () => {
  it('gives a stack, but for what a check or a command says', async () => {
    const error = new RangeError('too far')
    expect(describeError(error)).toBe(error.stack)
    expect(describeError('text')).toBe('text')
    let failure: unknown
    try {
      checks.equal('same', 1, 2)
    } catch (error) {
      failure = error
    }
    expect(describeError(failure)).toMatch(/^same\n.*\n.*answered: 1$/)
  })
})

describe('refused', () => {
  it('needs both the code and the exit code', () => {
    checks.refused('no', refusal('NOT_FOUND', 4), 'NOT_FOUND', 4)
    expect(passed).toEqual(['no'])
    expect(refused).toEqual(['logout'])

    for (const answer of [
      refusal('NOT_FOUND', 1),
      refusal('USAGE', 4),
      { ...refusal('NOT_FOUND', 4), killed: true },
      { ...refusal('NOT_FOUND', 0), stderr: '', stdout: '{}' }
    ]) {
      expect(() => {
        checks.refused('no', answer, 'NOT_FOUND', 4)
      }).toThrow('expected: NOT_FOUND, exit 4')
    }
    expect(refused).toEqual(['logout'])
  })

  it('needs the message too, when it is given one', () => {
    const answer = refusal('INTERNAL_ERROR', 1)
    checks.refused('no', answer, 'INTERNAL_ERROR', 1, 'No.')
    expect(() => {
      checks.refused('no', answer, 'INTERNAL_ERROR', 1, 'HTTP status 405')
    }).toThrow(
      'no\n  expected: INTERNAL_ERROR, exit 1, HTTP status 405\n  the CLI answered: exit 1, INTERNAL_ERROR: No.'
    )
    expect(refused).toEqual(['logout'])
  })
})

describe('poll', () => {
  it('looks until it finds, and answers what it found', async () => {
    let looks = 0
    const found = await checks.poll(
      'it comes',
      async () => ++looks,
      seen => (seen === 3 ? 'three' : undefined)
    )
    expect(found).toBe('three')
    expect(passed).toEqual(['it comes'])
  })

  it('fails at its deadline with what it last saw', async () => {
    await expect(
      checks.poll(
        'it comes',
        async () => ['old'],
        () => undefined,
        { timeoutMs: 0, intervalMs: 1 }
      )
    ).rejects.toThrow('expected: it within 0 s\n  the CLI answered: ["old"]')
  })

  it('looks as often as told, however long each look takes', async () => {
    jest.useFakeTimers()
    let looks = 0
    const lookFor = async (wanted: number): Promise<number> => {
      looks = 0
      return await checks.poll(
        'it comes',
        async () => {
          jest.setSystemTime(Date.now() + 3_600_000)
          return ++looks
        },
        seen => (seen === wanted ? seen : undefined),
        { looks: 2 }
      )
    }
    expect(await lookFor(2)).toBe(2)
    await expect(lookFor(3)).rejects.toThrow(
      'expected: it within 2 looks\n  the CLI answered: 2'
    )
    expect(looks).toBe(2)
  })
})

describe('knownBug', () => {
  const url = 'https://github.com/EdgeApp/edge-react-gui/issues/1'

  it('passes while the checks fail as the bug does', async () => {
    await checks.knownBug(url, 'expected: 2', async () => {
      checks.equal('two', 1, 2)
    })
    expect(passed).toEqual([`known bug, still there: ${url}`])
  })

  it('fails on any other failure', async () => {
    await expect(
      checks.knownBug(url, 'expected: 2', async () => {
        checks.equal('three', 1, 3)
      })
    ).rejects.toThrow('expected: 3')
  })

  it('fails once the checks pass', async () => {
    await expect(
      checks.knownBug(url, 'expected: 2', async () => {})
    ).rejects.toThrow('Remove their knownBug wrapper')
  })
})
