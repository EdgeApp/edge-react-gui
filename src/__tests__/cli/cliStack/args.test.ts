import { describe, expect, it } from '@jest/globals'

import { ArgsError, parseSuiteArgs } from '../../../../scripts/cliStack/args'
import type { Group } from '../../../../scripts/cliStack/groups'

const makeGroup = (name: string, engines: number): Group => ({
  name,
  engines,
  proves: [],
  refuses: {},
  run: async () => {}
})
const GROUPS = [makeGroup('one', 1), makeGroup('two', 2), makeGroup('ten', 10)]

const parse = (...argv: string[]): ReturnType<typeof parseSuiteArgs> =>
  parseSuiteArgs(argv, GROUPS)

describe('parseSuiteArgs', () => {
  it('runs every group by default', () => {
    expect(parse('--stack', 'p07')).toEqual({
      stack: 'p07',
      groups: GROUPS,
      full: true,
      jobs: 4,
      // Never less than the largest group needs:
      engines: 10,
      out: undefined,
      list: false
    })
  })

  it('takes each argument, in both spellings', () => {
    expect(
      parse(
        '--stack=p32',
        '--only=two,one',
        '--jobs',
        '2',
        '--engines=3',
        '--out',
        '/tmp/logs'
      )
    ).toEqual({
      stack: 'p32',
      groups: [GROUPS[0], GROUPS[1]],
      full: false,
      jobs: 2,
      engines: 3,
      out: '/tmp/logs',
      list: false
    })
    expect(parse('--stack=p01', '--only=one')).toMatchObject({ engines: 8 })
  })

  it('needs no stack to list the commands', () => {
    expect(parse('--list')).toEqual({ list: true })
  })

  it.each([
    [[], '--stack is required'],
    [['--stack', 'p33'], 'Invalid --stack "p33"'],
    [['--stack', 'production'], 'expected p01 to p32'],
    [['--stack'], '--stack requires a value'],
    [['--stack', '--list'], '--stack requires a value'],
    [['--stack=p01', '--stack=p02'], '--stack is given twice'],
    [['--stack=p01', '--only=one,three'], 'are: one, two, ten'],
    [['--stack=p01', '--jobs=0'], '--jobs must be a whole number'],
    [['--stack=p01', '--jobs=two'], '--jobs must be a whole number'],
    [['--stack=p01', '--engines=9'], 'at least 10, which the ten group needs'],
    [['--stack=p01', '--only=two', '--engines=1'], 'at least 2'],
    [['--stack=p01', '--fast'], 'Unknown argument: --fast'],
    [['--list=yes'], 'Unknown argument']
  ])('refuses %j', (argv, message) => {
    expect(() => parse(...argv)).toThrow(ArgsError)
    expect(() => parse(...argv)).toThrow(message)
  })
})
