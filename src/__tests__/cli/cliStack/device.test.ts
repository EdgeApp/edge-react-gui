import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest
} from '@jest/globals'
import { spawn } from 'child_process'
import { asObject, asString } from 'cleaners'
import fs from 'fs'
import path from 'path'

import { SPEND_COMMANDS } from '../../../../e2e/core/cliCalls'
import {
  cliPaths,
  Device,
  MONEY_COMMANDS
} from '../../../../scripts/cliStack/device'
import { Secrets } from '../../../../scripts/cliStack/secrets'
import {
  makeStandIn,
  type StandIn
} from '../../../../scripts/cliStack/standIn/makeStandIn'
import { splitPromptLine } from '../../../cli/promptLine'

// These tests start processes, which a busy computer does slowly:
jest.setTimeout(60_000)

let standIn: StandIn
let secrets: Secrets
let device: Device
let answered: string[]
let places: string[]
/** Whether the device may start nothing more. */
let over: boolean

const transcript = (): string =>
  fs.readFileSync(path.join(standIn.root, 'phone.log'), 'utf8')

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** Makes the next signal this process sends fail with an error code. */
const failNextSignal = (
  code: string
): jest.SpiedFunction<typeof process.kill> =>
  jest.spyOn(process, 'kill').mockImplementationOnce(() => {
    throw Object.assign(new Error(code), { code })
  })

/**
 * Looks for a device's engines in a process of its own, which runs `during`
 * meanwhile and finds the programs of `bin` first. Answers what it said.
 */
async function lookForEngines(during: string, bin?: string): Promise<string> {
  const PATH = [bin, process.env.PATH].filter(dir => dir != null).join(':')
  const suite = spawn(
    process.execPath,
    [
      '-r',
      'sucrase/register',
      '-e',
      `const { cliPaths, Device } = require('./scripts/cliStack/device')
      const { Secrets } = require('./scripts/cliStack/secrets')
      process.on('SIGINT', () => {})
      const device = new Device({
        name: 'tablet',
        stack: 'p07',
        paths: cliPaths('/repo'),
        secrets: new Secrets(),
        out: ${JSON.stringify(standIn.root)},
        assertRunning: () => {}
      })
      const looking = device.enginePids()
      ${during}
      looking
        .then(pids => console.log('found', pids.length))
        .finally(() => device.remove())`
    ],
    {
      cwd: path.resolve(__dirname, '../../../..'),
      detached: true,
      env: { ...process.env, PATH },
      stdio: ['ignore', 'pipe', 'inherit']
    }
  )
  let said = ''
  suite.stdout.on('data', data => {
    said += String(data)
  })
  await new Promise(resolve => suite.once('close', resolve))
  return said
}

beforeEach(() => {
  jest.useRealTimers()
  standIn = makeStandIn()
  secrets = new Secrets()
  answered = []
  places = []
  over = false
  device = new Device({
    name: 'phone',
    stack: 'p07',
    paths: standIn.paths,
    secrets,
    places: {
      take: name => places.push(`take ${name}`),
      release: name => places.push(`release ${name}`)
    },
    out: standIn.root,
    answered: command => answered.push(command),
    assertRunning: () => {
      if (over) throw new Error('over')
    }
  })
})

afterEach(async () => {
  over = false
  await device.done()
  device.remove()
  standIn.remove()
  jest.useFakeTimers()
})

describe('cliPaths', () => {
  it('runs the sources through sucrase, by absolute paths', () => {
    expect(cliPaths('/repo', undefined)).toEqual({
      cli: ['-r', 'sucrase/register', '/repo/src/cli/index.ts'],
      engine: ['-r', 'sucrase/register', '/repo/src/cli/engine/index.ts'],
      engineEntry: '/repo/src/cli/engine/index.ts',
      nodeModules: '/repo/node_modules'
    })
  })

  it('runs a bundle with the engine beside it, through any link', () => {
    const linked = path.join(standIn.root, 'linked')
    fs.symlinkSync(standIn.root, linked)
    const engine = path.join(standIn.root, 'edgeEngine.js')
    for (const bin of ['edgeCli.js', 'linked/edgeCli.js']) {
      expect(cliPaths(standIn.root, bin)).toEqual({
        cli: [path.join(standIn.root, 'edgeCli.js')],
        engine: [engine],
        engineEntry: engine
      })
    }
  })

  it('links the modules into a home that runs the sources', () => {
    const fromSources = new Device({
      name: 'sources',
      stack: 'p07',
      paths: { ...standIn.paths, nodeModules: standIn.root },
      secrets,
      places: { take: () => {}, release: () => {} },
      out: standIn.root,
      answered: () => {},
      assertRunning: () => {}
    })
    const link = path.join(fromSources.home, 'node_modules')
    expect(fs.readlinkSync(link)).toBe(standIn.root)
    fromSources.remove()
    // The link went, and not what it points at:
    expect(fs.existsSync(standIn.root)).toBe(true)
  })
})

describe('a call', () => {
  it("has PATH, HOME and its own secrets, and nothing of the caller's", async () => {
    const { json } = await device.ok(['show-call', '--name=a b'], {
      env: { EDGE_CLI_PASSWORD: 'a long password' },
      timeout: 3
    })
    const { env, ...rest } = json as { env: Record<string, string> }
    // macOS adds this one to every process:
    delete env.__CF_USER_TEXT_ENCODING
    expect(env).toEqual({
      PATH: process.env.PATH,
      HOME: device.home,
      EDGE_CLI_PASSWORD: 'a long password'
    })
    expect(rest).toEqual({
      args: ['--name=a b'],
      globals: ['--stack', 'p07', '-d', device.data, '--timeout=3'],
      cwd: device.home
    })
    expect(answered).toEqual(['show-call'])
  })

  it('writes the command, its exit code and no secret', async () => {
    standIn.setFaults({ sync: { code: 'NETWORK_ERROR', exit: 6 } })
    await device.run(['show-call'], {
      env: { EDGE_CLI_PASSWORD: 'a long password', EDGE_CLI_PIN: '4821' }
    })
    await device.run(['say-key'])
    await device.run(['sync'])
    const text = transcript()
    expect(text).toContain(
      `$ EDGE_CLI_PASSWORD=<hidden> EDGE_CLI_PIN=<hidden> edge-cli --stack p07 -d ${device.data} show-call\n`
    )
    expect(text).toContain('[exit 0, ')
    expect(text).toContain('"code": "NETWORK_ERROR"')
    expect(text).toContain('[exit 6, ')
    expect(text).not.toContain('a long password')
    expect(text).not.toContain('key-that-the-cli-printed')
    // And what the CLI printed is a secret from then on:
    expect(() => device.start(['sync', 'key-that-the-cli-printed'])).toThrow(
      'was given a loginKey as an argument'
    )
  })

  it('may overlap others', async () => {
    const answers = await Promise.all(
      ['a', 'b', 'c'].map(
        async name => await device.ok(['show-call', `--name=${name}`])
      )
    )
    expect(answers.map(answer => answer.json)).toEqual(
      ['a', 'b', 'c'].map(name =>
        expect.objectContaining({ args: [`--name=${name}`] })
      )
    )
    expect(transcript().match(/\[exit 0/g)).toHaveLength(3)
  })

  it('is killed past its deadline', async () => {
    await device.ok(['sync'])
    standIn.setFaults({ sync: { hang: true } })
    const answer = await device.run(['sync'], { deadlineMs: 300 })
    expect(answer).toMatchObject({ killed: true, code: -1, signal: 'SIGKILL' })
    expect(transcript()).toContain('killed by the suite')
    await expect(device.ok(['sync'], { deadlineMs: 300 })).rejects.toThrow(
      /sync must succeed\n {2}the CLI answered: nothing in [\d.]+ s/
    )
  })

  it('says which signal ended the client', async () => {
    standIn.setFaults({ sync: { signal: 'SIGABRT' } })
    await expect(device.ok(['sync'])).rejects.toThrow(
      'sync must succeed\n  the CLI answered: SIGABRT'
    )
    expect(transcript()).toContain('[SIGABRT, ')
  })

  it('names the command and its answer when a cleaner refuses it', async () => {
    await expect(
      device.read(['sync'], asObject({ walletId: asString }))
    ).rejects.toThrow(
      /^sync must answer what its cleaner takes\n.*walletId\n {2}the CLI answered: {"ok":true}$/
    )
  })

  it('says what a refused command answered', async () => {
    standIn.setFaults({ sync: { code: 'NETWORK_ERROR', exit: 6 } })
    await expect(device.ok(['sync'])).rejects.toThrow(
      'the CLI answered: exit 6, NETWORK_ERROR: refused'
    )
    expect(answered).toEqual([])
  })

  it('never starts for a command that can move money', async () => {
    // A command added to the runner's list is refused here too:
    expect(MONEY_COMMANDS).toEqual(expect.arrayContaining([...SPEND_COMMANDS]))
    expect(MONEY_COMMANDS).toContain('fetch-swap-quotes')
    for (const command of MONEY_COMMANDS) {
      await expect(device.run([command])).rejects.toThrow('can move money')
      await expect(device.prompt([command])).rejects.toThrow('can move money')
    }
    expect(standIn.calls()).toEqual([])
    expect(transcript()).toBe('')
  })

  it('never starts with a secret in its arguments', async () => {
    const password = secrets.makePassword()
    const pin = secrets.makePin()
    const failure = device.run(['check-password', `--password=${password}`])
    await expect(failure).rejects.toThrow('was given a password')
    await expect(failure).rejects.not.toThrow(password)
    await expect(device.run(['check-pin', `--pin=${pin}`])).rejects.toThrow(
      'was given a PIN'
    )
    expect(standIn.calls()).toEqual([])
  })

  it('never starts with a global flag, or a variable of the suite', async () => {
    await expect(device.run(['-t', 'sync'])).rejects.toThrow('be a command')
    await expect(device.run([])).rejects.toThrow('be a command')
    for (const name of ['EDGE_CLI_API_KEY', 'NODE_OPTIONS']) {
      await expect(
        device.run(['sync'], { env: { [name]: 'some value' } })
      ).rejects.toThrow(`${name} is not a variable`)
    }
    expect(standIn.calls()).toEqual([])
  })

  it('takes a secret through the prompt', async () => {
    secrets.remember('syncKey', 'the sync key')
    const { json } = await device.prompt(['show-call', 'the sync key', '--a=b'])
    expect(json).toMatchObject({ args: ['the sync key', '--a=b'] })
    expect(transcript()).toContain('<<< "show-call" "<syncKey>" "--a=b"')
  })

  it("quotes the prompt's words as the CLI reads them", async () => {
    const words = ['show-call', 'a "b" c', 'back\\slash', '\\"', 'x" "y', '']
    // The stand-in reads words in its own way, so its answer is of no use:
    await device.prompt(words)
    const [, line] = /<<< (.*)\n/.exec(transcript()) ?? []
    const { command, args } = splitPromptLine(line)
    expect([command, ...args]).toEqual(words)
  })
})

describe('the engine', () => {
  it('is still found when Ctrl-C reaches the whole process group', async () => {
    expect(await lookForEngines("process.kill(0, 'SIGINT')")).toBe('found 0\n')
  })

  it.each(['INT', 'TERM', 'HUP'])(
    'is looked for again when SIG%s ends the look',
    async signal => {
      const bin = path.join(standIn.root, 'bin')
      const hit = path.join(standIn.root, 'hit')
      fs.mkdirSync(bin)
      // A `ps` that the signal ends the first time it runs:
      fs.writeFileSync(
        path.join(bin, 'ps'),
        `#!/bin/sh
if [ ! -e '${hit}' ]; then : > '${hit}'; kill -${signal} $$; fi
PATH='${process.env.PATH}' exec ps "$@"
`,
        { mode: 0o700 }
      )
      expect(await lookForEngines('', bin)).toBe('found 0\n')
      expect(fs.existsSync(hit)).toBe(true)
    }
  )

  it('is found, and stops, with its place', async () => {
    expect(await device.enginePids()).toEqual([])
    await device.ok(['help'])
    expect(places).toEqual([])
    await device.ok(['sync'])
    expect(await device.enginePids()).toEqual([device.runFile()?.pid])
    expect(device.engineFiles()).toEqual(['engine.json', 'engine.sock'])

    await device.done()
    expect(await device.enginePids()).toEqual([])
    expect(device.engineFiles()).toEqual([])
    expect(places).toEqual(['take phone', 'release phone'])
    expect(device.engineKilled).toBe(false)
  })

  it('starts directly, with flags of its own', async () => {
    const pid = await device.startEngine(['--idle-timeout=5'])
    expect(await device.enginePids()).toEqual([pid])
    expect(device.engineLogs().map(log => log.name)).toEqual([
      'phone-engine-profile.log',
      'phone-engine-direct.log'
    ])
  })

  it('says so when it does not start', async () => {
    standIn.setEngine({ dies: true })
    await expect(device.startEngine()).rejects.toThrow('did not start: exit 1')
    standIn.setEngine({ dies: 'SIGABRT' })
    await expect(device.startEngine()).rejects.toThrow('did not start: SIGABRT')
  })

  it('is waited for no longer once the group is over', async () => {
    await device.startEngine()
    over = true
    await expect(device.engineGone(60_000)).rejects.toThrow('over')
    over = false
    await device.killEngine()
    // One that never listens:
    jest.spyOn(device, 'runFile').mockImplementation(() => {
      over = true
      return null
    })
    await expect(device.startEngine()).rejects.toThrow('over')
    jest.restoreAllMocks()
  })

  it('leaves a startup log for each time it ran', async () => {
    for (const startup of ['first', 'second']) {
      standIn.setEngine({ startup })
      await device.ok(['sync'])
      await device.stopEngine()
    }
    const logs = device
      .engineLogs()
      .filter(({ name }) => name.includes('startup'))
    expect(logs.map(log => fs.readFileSync(log.path, 'utf8')).sort()).toEqual([
      'first\n',
      'second\n'
    ])
  })

  it('says where the files of its run directory are', async () => {
    expect(() => device.runDirFile('session.json')).toThrow(
      'phone: no engine left a run file'
    )
    await device.ok(['sync'])
    expect(device.runDirFile('session.json')).toBe(
      path.join(device.home, '.edge-cli/run/profile/session.json')
    )
  })

  it('is killed, and leaves its run file', async () => {
    const pid = await device.startEngine()
    await device.killEngine()
    expect(isAlive(pid)).toBe(false)
    expect(device.runFile()?.pid).toBe(pid)
    await expect(device.killEngine()).rejects.toThrow('no engine')
  })

  it('is thawed before it is stopped', async () => {
    await device.startEngine()
    await device.freezeEngine()
    await device.done()
    expect(await device.enginePids()).toEqual([])
    expect(device.engineKilled).toBe(false)
    expect(transcript()).toContain('$ kill -SIGCONT <engine>')
  })

  it('says so when it could not be thawed', async () => {
    await device.startEngine()
    await device.freezeEngine()
    await device.killEngine()
    await device.settle()
    expect(transcript()).toContain(
      'The engine was not thawed: phone: no engine'
    )
  })

  it('is not taken for gone when a signal is refused', async () => {
    standIn.setEngine({ stubborn: true })
    await device.startEngine()
    const kill = failNextSignal('EPERM')
    await expect(device.stopEngine()).rejects.toThrow('EPERM')
    kill.mockRestore()
    await device.killEngine()
  })

  it.each([false, true])(
    'is signalled when no client can ask it to stop, stubborn: %s',
    async stubborn => {
      standIn.setEngine({ stubborn })
      await device.startEngine()
      const node = process.execPath
      // Never as long as this test may take, so that it can clean up:
      const engineGone = device.engineGone.bind(device)
      const gone = jest
        .spyOn(device, 'engineGone')
        .mockImplementation(async () => await engineGone(20_000))
      if (stubborn) gone.mockResolvedValueOnce(false)
      try {
        process.execPath = path.join(standIn.root, 'no-node')
        await expect(device.stopEngine()).rejects.toThrow('ENOENT')
        expect(await device.enginePids()).toEqual([])
        expect(device.engineKilled).toBe(stubborn)
        expect(places).toEqual(['take phone', 'release phone'])
      } finally {
        process.execPath = node
        gone.mockRestore()
        if ((await device.enginePids()).length > 0) await device.killEngine()
      }
    }
  )

  it('is not signalled by a group that is over', async () => {
    await device.startEngine()
    const kill = jest.spyOn(process, 'kill')
    try {
      over = true
      await expect(device.stopEngine()).rejects.toThrow('over')
      expect(kill).not.toHaveBeenCalled()
    } finally {
      kill.mockRestore()
    }
  })

  it('may exit just before its signal', async () => {
    standIn.setEngine({ stubborn: true })
    const pid = await device.startEngine()
    const kill = failNextSignal('ESRCH')
    const gone = jest.spyOn(device, 'engineGone').mockResolvedValueOnce(true)
    try {
      await device.stopEngine()
      expect(kill.mock.calls).toEqual([[pid, 'SIGTERM']])
      expect(device.engineKilled).toBe(false)
    } finally {
      kill.mockRestore()
      gone.mockRestore()
      await device.killEngine()
    }
  })

  it('is killed when it will not stop', async () => {
    standIn.setEngine({ stubborn: true })
    await device.startEngine()
    const gone = jest.spyOn(device, 'engineGone').mockResolvedValueOnce(false)
    await device.stopEngine()
    gone.mockRestore()
    expect(device.engineKilled).toBe(true)
    expect(await device.enginePids()).toEqual([])
  })

  it('never has another process signalled for it', async () => {
    await device.startEngine()
    await device.killEngine()
    // The pid went to a process that is no engine:
    const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'])
    const pid = other.pid ?? 0
    const [runFile] = fs
      .readdirSync(path.join(device.home, '.edge-cli/run'))
      .map(name => path.join(device.home, '.edge-cli/run', name, 'engine.json'))
    fs.writeFileSync(runFile, JSON.stringify({ pid }))
    await expect(device.freezeEngine()).rejects.toThrow('no engine')
    await expect(device.killEngine()).rejects.toThrow('no engine')
    await device.stopEngine()
    expect(isAlive(pid)).toBe(true)
    other.kill('SIGKILL')
  })
})

describe('settle', () => {
  it('kills the calls that do not end', async () => {
    await device.ok(['sync'])
    standIn.setFaults({ sync: { hang: true }, subscribe: { hang: true } })
    const endless = device.start(['subscribe'], { deadlineMs: 0 })
    const slow = device.start(['sync'])
    await device.settle(300)
    expect((await endless.answer).killed).toBe(true)
    expect((await slow.answer).killed).toBe(true)
  })
})
