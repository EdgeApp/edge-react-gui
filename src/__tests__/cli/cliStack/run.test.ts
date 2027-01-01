import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import { execFileSync } from 'child_process'
import fs from 'fs'
import path from 'path'

import { Device } from '../../../../scripts/cliStack/device'
import type { Group, GroupContext } from '../../../../scripts/cliStack/groups'
import {
  Interruption,
  runSuite,
  type SuiteOptions,
  type SuiteResult
} from '../../../../scripts/cliStack/run'
import {
  makeStandIn,
  type StandIn
} from '../../../../scripts/cliStack/standIn/makeStandIn'
import { sleep } from '../../../util/sleep'

// These tests start processes, which a busy computer does slowly:
jest.setTimeout(60_000)

let standIn: StandIn
let said: string[]
let interruption: Interruption

beforeEach(() => {
  jest.useRealTimers()
  standIn = makeStandIn()
  said = []
  interruption = new Interruption()
})

afterEach(() => {
  jest.restoreAllMocks()
  standIn.remove()
  jest.useFakeTimers()
})

const makeGroup = (
  name: string,
  run: (ctx: GroupContext) => Promise<void>,
  more: Partial<Group> = {}
): Group => ({ name, engines: 1, proves: [], refuses: {}, run, ...more })

const runGroups = async (
  groups: Group[],
  opts: Partial<SuiteOptions> = {}
): Promise<SuiteResult> =>
  await runSuite({
    stack: 'p01',
    groups,
    full: false,
    jobs: 4,
    engines: 8,
    out: path.join(standIn.root, 'out'),
    paths: standIn.paths,
    say: line => said.push(line),
    interruption,
    ...opts
  })

/** The stand-in's engines that run, whatever the suite counted. */
const engineCount = (): number =>
  execFileSync('ps', ['-axww', '-o', 'command='], { encoding: 'utf8' })
    .split('\n')
    .filter(line => line.includes(path.join(standIn.root, 'edgeEngine.js')))
    .length

const readOut = (file: string): string =>
  fs.readFileSync(path.join(standIn.root, 'out', file), 'utf8')

describe('runSuite', () => {
  it('runs a group, cleans up and writes the result', async () => {
    let home = ''
    const result = await runGroups([
      makeGroup('one', async ctx => {
        const device = ctx.device('phone')
        home = device.home
        await ctx.accounts.make(device)
        ctx.check('it works', true)
      })
    ])
    expect(result).toMatchObject({
      passed: true,
      stack: 'p01',
      interrupted: false,
      engines: { bound: 8, peak: 1 },
      secretsFound: [],
      crashes: [],
      groups: [
        {
          name: 'one',
          status: 'passed',
          checks: ['it works'],
          accounts: [{ deleted: true }],
          problems: [],
          enginesKilled: []
        }
      ],
      problems: []
    })
    const out = path.join(standIn.root, 'out')
    expect(
      JSON.parse(fs.readFileSync(path.join(out, 'result.json'), 'utf8'))
    ).toEqual(JSON.parse(JSON.stringify(result)))
    expect(fs.readdirSync(path.join(out, 'one'))).toEqual([
      'phone-engine-profile.log',
      'phone.log'
    ])
    expect(standIn.accounts()).toEqual([])
    expect(fs.existsSync(home)).toBe(false)
    expect(said).toContain('OK    one: it works')
  })

  it('keeps to the bound on groups at once', async () => {
    let now = 0
    let most = 0
    const groups = ['a', 'b', 'c', 'd', 'e'].map(name =>
      makeGroup(name, async () => {
        most = Math.max(most, ++now)
        await sleep(30)
        now--
      })
    )
    const result = await runGroups(groups, { jobs: 2 })
    expect(most).toBe(2)
    expect(result.groups.map(group => group.name)).toEqual(
      groups.map(group => group.name)
    )
  })

  it('keeps to the bound on engines, and every group finishes', async () => {
    let most = 0
    const use = async (device: Device): Promise<void> => {
      await device.ok(['sync'])
      most = Math.max(most, engineCount())
    }
    const result = await runGroups(
      [
        makeGroup(
          'pair',
          async ctx => {
            await use(ctx.device('one'))
            await use(ctx.device('two'))
          },
          { engines: 2 }
        ),
        // Its second device takes the place its first one freed, and its
        // clean-up starts the first one's engine again:
        makeGroup('turns', async ctx => {
          const first = ctx.device('first')
          await ctx.accounts.make(first)
          await first.done()
          await use(ctx.device('second'))
        }),
        makeGroup(
          'other',
          async ctx => {
            await use(ctx.device('one'))
            await use(ctx.device('two'))
          },
          { engines: 2 }
        )
      ],
      { engines: 3 }
    )
    expect(result.passed).toBe(true)
    expect(result.engines.bound).toBe(3)
    expect(result.engines.peak).toBeGreaterThan(1)
    expect(result.engines.peak).toBeLessThanOrEqual(3)
    // And by the processes themselves:
    expect(most).toBeGreaterThan(1)
    expect(most).toBeLessThanOrEqual(3)
    expect(standIn.accounts()).toEqual([])
  })

  it('fails a group that starts more engines than it declares', async () => {
    const result = await runGroups([
      makeGroup('greedy', async ctx => {
        await ctx.device('one').ok(['sync'])
        await ctx.device('two').ok(['sync'])
      })
    ])
    expect(result.passed).toBe(false)
    expect(result.groups[0].failure).toMatch(
      /greedy group declares 1 engines at once, and "two"/
    )
  })

  it('refuses two devices of one name', async () => {
    const result = await runGroups([
      makeGroup('twins', async ctx => {
        ctx.device('one')
        ctx.device('one')
      })
    ])
    expect(result.groups[0].failure).toContain('two devices "one"')
  })

  it('runs the other groups when one fails, and cleans up after it', async () => {
    const result = await runGroups([
      makeGroup('bad', async ctx => {
        await ctx.accounts.make(ctx.device('phone'))
        ctx.equal('two', 1, 2)
      }),
      makeGroup('good', async ctx => {
        ctx.check('fine', true)
      })
    ])
    expect(result.passed).toBe(false)
    expect(result.groups).toMatchObject([
      {
        status: 'failed',
        failure: 'two\n  expected: 2\n  the CLI answered: 1',
        accounts: [{ deleted: true }]
      },
      { status: 'passed' }
    ])
    expect(standIn.accounts()).toEqual([])
  })

  it('fails when an account could not be deleted', async () => {
    standIn.setFaults({
      'delete-remote-account': { code: 'NETWORK_ERROR', exit: 6 }
    })
    const result = await runGroups([
      makeGroup('one', async ctx => {
        await ctx.accounts.make(ctx.device('phone'))
      })
    ])
    expect(result.passed).toBe(false)
    expect(result.groups[0]).toMatchObject({
      status: 'failed',
      accounts: [{ deleted: false }]
    })
    expect(result.groups[0].problems[0]).toContain('was not deleted')
  })

  it('fails when an engine wrote a secret, and hides it in the copy', async () => {
    standIn.setEngine({ log: 'signed in with: a very long password' })
    const result = await runGroups([
      makeGroup('one', async ctx => {
        ctx.secrets.remember('password', 'a very long password')
        await ctx.device('phone').ok(['sync'])
      })
    ])
    const file = 'one/phone-engine-profile.log'
    expect(result.passed).toBe(false)
    expect(result.secretsFound).toEqual([{ file, kind: 'password' }])
    expect(readOut(file)).toBe('signed in with: <password>\n')
  })

  it('searches the startup log of every engine, not only the last', async () => {
    const result = await runGroups([
      makeGroup('one', async ctx => {
        ctx.secrets.remember('password', 'a very long password')
        const device = ctx.device('phone')
        standIn.setEngine({ startup: 'a very long password' })
        await device.ok(['sync'])
        await device.done()
        standIn.setEngine({ startup: 'nothing' })
        await device.ok(['sync'])
      })
    ])
    expect(result.secretsFound).toEqual([
      {
        file: 'one/phone-engine-profile-startup-1.log',
        kind: 'password'
      }
    ])
  })

  it('fails when a secret was printed before it was known', async () => {
    const result = await runGroups([
      makeGroup('one', async ctx => {
        await ctx.device('phone').ok(['show-call', '--name=some seed words'])
        ctx.secrets.remember('seed', 'some seed words')
      })
    ])
    expect(result.passed).toBe(false)
    expect(result.secretsFound).toEqual([
      { file: 'one/phone.log', kind: 'seed' }
    ])
    const kept = readOut('one/phone.log')
    expect(kept).toContain('show-call --name=<seed>\n')
    expect(kept).not.toContain('some seed words')
  })

  it('rewrites no transcript that holds no secret', async () => {
    const write = jest.spyOn(fs, 'writeFileSync')
    const result = await runGroups([
      makeGroup('one', async ctx => {
        await ctx.accounts.make(ctx.device('phone'))
      })
    ])
    const transcript = path.join(standIn.root, 'out/one/phone.log')
    // Node appends through `writeFileSync` too:
    const replacing = write.mock.calls.filter(
      ([file, , options]) =>
        file === transcript &&
        typeof options === 'object' &&
        options?.flag !== 'a'
    )
    expect(result.passed).toBe(true)
    // The one that began it:
    expect(replacing).toHaveLength(1)
  })

  it('cleans up without a transcript, and fails for it once', async () => {
    const result = await runGroups([
      makeGroup('one', async ctx => {
        const device = ctx.device('phone')
        // Nothing can be appended to a directory:
        const transcript = path.join(standIn.root, 'out/one/phone.log')
        fs.rmSync(transcript)
        fs.mkdirSync(transcript)
        await ctx.accounts.make(device)
        await ctx.accounts.make(device)
      })
    ])
    expect(result.passed).toBe(false)
    expect(result.groups).toMatchObject([
      {
        status: 'failed',
        accounts: [{ deleted: true }, { deleted: true }],
        problems: [
          expect.stringMatching(
            /^phone: its transcript is not whole: Error: EISDIR/
          )
        ]
      }
    ])
    expect(result.groups[0].failure).toBeUndefined()
    expect(result.problems).toEqual([
      expect.stringMatching(/^one\/phone\.log was not searched and kept: /)
    ])
    expect(standIn.accounts()).toEqual([])
    expect(engineCount()).toBe(0)
  })

  it('knows the keys of an account that no group printed', async () => {
    standIn.setEngine({ log: `key ${'02'.repeat(32)}` })
    const result = await runGroups([
      makeGroup('one', async ctx => {
        await ctx.accounts.make(ctx.device('phone'))
      })
    ])
    const file = 'one/phone-engine-profile.log'
    expect(result.passed).toBe(false)
    expect(result.secretsFound).toEqual([{ file, kind: 'syncKey' }])
    expect(readOut(file)).toBe('key <syncKey>\n')
  })

  it('shows no secret in a failure or a problem', async () => {
    const secret = 'a very long password'
    jest
      .spyOn(Device.prototype, 'settle')
      .mockRejectedValueOnce(new Error(`still open: ${secret}`))
    jest
      .spyOn(Device.prototype, 'done')
      .mockRejectedValueOnce(new Error(`not stopped: ${secret}`))
    const result = await runGroups([
      makeGroup('one', async ctx => {
        ctx.device('phone')
        ctx.secrets.remember('password', secret)
        ctx.check(`knows ${secret}`, true)
        ctx.equal('two', secret, 'nothing')
      })
    ])
    expect(result.groups[0].failure).toContain('answered: <password>')
    expect(result.groups[0].problems).toEqual([
      // With their stacks, since no check or command gave them:
      expect.stringMatching(/^phone: Error: still open: <password>\n\s+at /),
      expect.stringMatching(
        /^phone was not stopped: Error: not stopped: <password>\n\s+at /
      )
    ])
    expect(said).toContain('OK    one: knows <password>')
    expect(said.join('\n')).toContain('not stopped: <password>')
    expect(said.join('\n')).not.toContain(secret)
    expect(readOut('result.json')).not.toContain(secret)
  })

  it('hides in the result what only the clean-up learns is secret', async () => {
    // The sync key of every account the stand-in makes:
    const key = '02'.repeat(32)
    const result = await runGroups([
      makeGroup('one', async ctx => {
        await ctx.accounts.make(ctx.device('phone'))
        ctx.check(`saw ${key}`, true)
        ctx.equal('the answer', key, 'nothing')
      })
    ])
    expect(result.groups[0].checks).toEqual(['saw <syncKey>'])
    expect(result.groups[0].failure).toContain('answered: <syncKey>')
    expect(readOut('result.json')).not.toContain(key)
  })

  it('gives the stack of an error that is no failed check', async () => {
    const result = await runGroups([
      makeGroup('one', async () => {
        throw new TypeError('not a function')
      })
    ])
    expect(result.groups[0].failure).toMatch(
      /^TypeError: not a function\n\s+at .*run\.test\.ts/
    )
  })

  it('says that an engine had to be killed, and passes', async () => {
    standIn.setEngine({ stubborn: true })
    jest.spyOn(Device.prototype, 'engineGone').mockResolvedValueOnce(false)
    const result = await runGroups([
      makeGroup('one', async ctx => {
        await ctx.device('phone').ok(['sync'])
      })
    ])
    expect(result.passed).toBe(true)
    expect(result.groups[0].enginesKilled).toEqual(['phone'])
    expect(said).toContain(
      'KILL  one: the engine of phone did not stop by itself'
    )
  })

  it('fails when an engine outlives its kill', async () => {
    standIn.setEngine({ stubborn: true })
    jest.spyOn(Device.prototype, 'engineGone').mockResolvedValue(false)
    const result = await runGroups([
      makeGroup('one', async ctx => {
        await ctx.device('phone').ok(['sync'])
      })
    ])
    expect(result.passed).toBe(false)
    expect(result.groups[0].problems).toEqual([
      'phone was not stopped: phone: an engine is still running'
    ])
  })

  it('fails on what the last look finds, and writes the result', async () => {
    jest.spyOn(Device.prototype, 'done').mockResolvedValue(undefined)
    let alive: Device | undefined
    let broken: Device | undefined
    try {
      const result = await runGroups([
        makeGroup(
          'one',
          async ctx => {
            alive = ctx.device('alive')
            await alive.ok(['sync'])
            broken = ctx.device('broken')
            jest
              .spyOn(broken, 'enginePids')
              .mockRejectedValue(new Error('no ps'))
            ctx.device('last')
          },
          { engines: 2 }
        )
      ])
      expect(result.passed).toBe(false)
      expect(result.groups[0].status).toBe('passed')
      const problems = [
        'one/alive: an engine is still running',
        expect.stringMatching(
          /^one\/broken: its home stays: Error: no ps\n\s+at /
        )
      ]
      expect(result.problems).toEqual(problems)
      expect(JSON.parse(readOut('result.json'))).toMatchObject({ problems })
      expect(said).toContain('FAIL  one/alive: an engine is still running')
    } finally {
      // The run leaves both homes, and one engine, as it says:
      broken?.remove()
      await alive?.killEngine().finally(() => {
        alive?.remove()
      })
    }
  })

  it('searches the other logs when one cannot be', async () => {
    const secret = 'a very long password'
    standIn.setEngine({
      log: `{"message":"uncaught exception","error":"Error: ${secret}"}`
    })
    const engineLogs = jest.spyOn(Device.prototype, 'engineLogs')
    const homes: string[] = []
    const result = await runGroups([
      makeGroup(
        'one',
        async ctx => {
          ctx.secrets.remember('password', secret)
          for (const name of ['unlisted', 'renamed', 'last']) {
            const device = ctx.device(name)
            homes.push(device.home)
            await device.ok(['sync'])
            await device.done()
          }
          engineLogs.mockImplementationOnce(() => {
            throw new Error('no list')
          })
          // Listed, and gone before it is read:
          engineLogs.mockImplementationOnce(() => [
            { path: path.join(standIn.root, 'gone'), name: 'renamed-gone.log' }
          ])
        },
        { engines: 1 }
      )
    ])
    const problems = [
      expect.stringMatching(
        /^one\/unlisted: its engine's logs were not searched: Error: no list\n\s+at /
      ),
      expect.stringMatching(
        /^one\/renamed-gone\.log was not searched and kept: Error: ENOENT/
      )
    ]
    const file = 'one/last-engine-profile.log'
    expect(result).toMatchObject({
      passed: false,
      problems,
      secretsFound: [{ file, kind: 'password' }],
      crashes: [{ engine: 'one/last', error: 'Error: <password>' }],
      groups: [{ status: 'passed' }]
    })
    expect(JSON.parse(readOut('result.json'))).toMatchObject({ problems })
    expect(readOut(file)).not.toContain(secret)
    expect(homes.filter(home => fs.existsSync(home))).toEqual([])
  })

  it('fails when an engine crashed, but for a filed bug', async () => {
    const group = makeGroup('one', async ctx => {
      await ctx.device('phone').ok(['sync'])
    })
    const engine = 'one/phone'
    standIn.setEngine({
      log: '{"message":"uncaught exception","error":"Error: lost\\n    at x"}'
    })
    const crashed = await runGroups([group])
    expect(crashed.passed).toBe(false)
    expect(crashed.crashes).toEqual([{ engine, error: 'Error: lost' }])
    expect(said).toContain('FAIL  the engine of one/phone crashed: Error: lost')

    const error = 'RangeError: Maximum call stack size exceeded'
    const knownBug = 'https://github.com/EdgeApp/edge-core-js/issues/772'
    standIn.setEngine({
      log: `{"message":"uncaught exception","error":"${error}\\n    at WebSocket.close (x)"}`
    })
    const known = await runGroups([group])
    expect(known.passed).toBe(true)
    expect(known.crashes).toEqual([{ engine, error, knownBug }])
    expect(said).toContain(`KNOWN the engine of one/phone crashed: ${knownBug}`)
  })

  it('fails a full run, and no other, on a command never proven', async () => {
    const claims = makeGroup(
      'claims',
      async ctx => {
        await ctx.device('phone').ok(['sync'])
        ctx.proved('subscribe')
      },
      {
        proves: ['sync', 'subscribe', 'touch'],
        refuses: { 'request-otp-reset': 'No such route' }
      }
    )
    const some = await runGroups([claims])
    expect(some.passed).toBe(true)
    expect(some.groups[0].unproven).toEqual(['touch', 'request-otp-reset'])

    const full = await runGroups([claims], { full: true })
    expect(full.passed).toBe(false)
    expect(full.groups[0].failure).toBe(
      'claims commands it never proved: touch, request-otp-reset'
    )
  })

  it('takes nothing the clean-up runs as proven', async () => {
    const result = await runGroups(
      [
        makeGroup(
          'claims',
          async ctx => {
            await ctx.accounts.make(ctx.device('phone'))
          },
          { proves: ['create-account', 'delete-remote-account'] }
        )
      ],
      { full: true }
    )
    expect(standIn.calls()).toContain('delete-remote-account')
    expect(result.passed).toBe(false)
    expect(result.groups[0]).toMatchObject({
      status: 'failed',
      accounts: [{ deleted: true }],
      unproven: ['delete-remote-account']
    })
  })

  it('counts a refusal as stated', async () => {
    standIn.setFaults({ sync: { code: 'USAGE', exit: 2 } })
    const result = await runGroups(
      [
        makeGroup(
          'one',
          async ctx => {
            const answer = await ctx.device('phone').run(['sync'])
            ctx.refused('no', answer, 'USAGE', 2)
          },
          { refuses: { sync: 'Because' } }
        )
      ],
      { full: true }
    )
    expect(result.passed).toBe(true)
  })

  it('gives the interruption as the reason, and not what it broke', async () => {
    const result = await runGroups([
      makeGroup('one', async ctx => {
        interruption.interrupt()
        ctx.check('a command that Ctrl-C ended', false)
      })
    ])
    expect(result.groups[0].failure).toBe('The run was interrupted')
  })

  it('starts nothing for a group once interrupted', async () => {
    const refusals: unknown[] = []
    const result = await runGroups([
      makeGroup('one', async ctx => {
        const device = ctx.device('phone')
        interruption.interrupt()
        const note = (error: unknown): void => {
          refusals.push(error)
        }
        await device.ok(['sync']).catch(note)
        await device.startEngine().catch(note)
      })
    ])
    expect(result.interrupted).toBe(true)
    expect(refusals.map(String)).toEqual([
      'Error: The run was interrupted',
      'Error: The run was interrupted'
    ])
    expect(standIn.calls()).toEqual([])
    expect(readOut('one/phone.log')).toBe('')
  })

  it('ends what a failed group left running', async () => {
    let stray: Promise<unknown> = Promise.resolve()
    const result = await runGroups([
      makeGroup(
        'one',
        async ctx => {
          const account = await ctx.accounts.make(ctx.device('phone'))
          // A sign-in that looks again every two seconds:
          standIn.setFaults({
            'login-with-password': {
              code: 'OTP_REQUIRED',
              exit: 3,
              reason: 'ip'
            }
          })
          stray = ctx.accounts
            .signIn(ctx.device('other'), account)
            .catch((error: unknown) => String(error))
          while (!standIn.calls().includes('login-with-password')) {
            await sleep(20)
          }
          throw new Error('Failed meanwhile')
        },
        { engines: 2 }
      )
    ])
    expect(result.groups[0].failure).toContain('Failed meanwhile')
    expect(result.groups[0].problems).toEqual([])
    expect(await stray).toBe('Error: The one group is over')
    const signIns = standIn.calls().filter(call => call.startsWith('login'))
    expect(signIns).toHaveLength(1)
    expect(engineCount()).toBe(0)
  })

  it('ends early when interrupted, and still cleans up', async () => {
    const result = await runGroups(
      [
        makeGroup('one', async ctx => {
          await ctx.accounts.make(ctx.device('phone'))
          interruption.interrupt()
          await ctx.sleep(600_000)
        }),
        makeGroup('two', async () => {})
      ],
      { jobs: 1 }
    )
    expect(result).toMatchObject({
      passed: false,
      interrupted: true,
      groups: [
        {
          status: 'failed',
          failure: 'The run was interrupted',
          accounts: [{ deleted: true }]
        },
        { status: 'skipped' }
      ]
    })
    expect(standIn.accounts()).toEqual([])
  })

  it('waits for the server in the clean-up, once interrupted too', async () => {
    const signIns = (): string[] =>
      standIn.calls().filter(call => call === 'login-with-password')
    let knowsAddress: Promise<void> = Promise.resolve()
    const result = await runGroups([
      makeGroup('one', async ctx => {
        const device = ctx.device('phone')
        await ctx.accounts.make(device)
        fs.rmSync(path.join(device.home, 'session'))
        standIn.setFaults({
          'login-with-password': {
            code: 'OTP_REQUIRED',
            exit: 3,
            reason: 'ip'
          }
        })
        knowsAddress = (async () => {
          const limit = Date.now() + 30_000
          while (signIns().length === 0 && Date.now() < limit) await sleep(20)
          standIn.setFaults({})
        })()
        interruption.interrupt()
        await ctx.sleep(600_000)
      })
    ])
    await knowsAddress
    expect(result.interrupted).toBe(true)
    expect(result.groups[0]).toMatchObject({
      accounts: [{ deleted: true }],
      problems: []
    })
    expect(signIns()).toHaveLength(2)
    expect(standIn.accounts()).toEqual([])
  })
})
