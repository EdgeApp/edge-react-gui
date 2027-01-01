import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'

import { pidAlive } from './compositions/dirLock'
import {
  type Exec,
  execFile,
  execInherit,
  execLines,
  type ExecOptions,
  type ExecResult,
  MACHINE_ID,
  mustSucceed,
  relayEnvOf,
  relayRemote,
  shellQuote,
  writePrivate
} from './exec'

interface Call {
  file: string
  args: string[]
  options?: ExecOptions
}

function recorder(codes: number[] = []): { exec: Exec; calls: Call[] } {
  const calls: Call[] = []
  const exec: Exec = async (file, args, options) => {
    calls.push({ file, args, options })
    const code = codes.shift() ?? 0
    return {
      code,
      stdout: '',
      stderr: code === 0 ? '' : `refused ${calls.length}\n`
    }
  }
  return { exec, calls }
}

describe('execFile', () => {
  it('answers stdout and code 0', async () => {
    const result = await execFile('/bin/echo', ['hello', 'world'])
    assert.deepEqual(result, { code: 0, stdout: 'hello world\n', stderr: '' })
  })

  it('answers a non-zero exit code', async () => {
    const result = await execFile('/bin/sh', ['-c', 'echo oops >&2; exit 3'])
    assert.equal(result.code, 3)
    assert.equal(result.stderr, 'oops\n')
  })

  it('passes input on stdin', async () => {
    const result = await execFile('cat', [], { input: 'from stdin' })
    assert.equal(result.stdout, 'from stdin')
    const buffer = await execFile('cat', [], { input: Buffer.from('bytes') })
    assert.equal(buffer.stdout, 'bytes')
  })

  it('honours cwd and env', async () => {
    const result = await execFile(
      '/bin/sh',
      ['-c', 'pwd; echo $E2E_TEST_VALUE'],
      {
        cwd: '/',
        env: { PATH: '/usr/bin:/bin', E2E_TEST_VALUE: 'set-here' }
      }
    )
    assert.equal(result.stdout, '/\nset-here\n')
  })

  it('answers 127 for a missing binary', async () => {
    const result = await execFile('/nonexistent/binary-e2e', [])
    assert.equal(result.code, 127)
    assert.match(result.stderr, /ENOENT/)
  })

  it('kills a command past timeoutMs', async () => {
    const started = Date.now()
    const result = await execFile('sleep', ['5'], { timeoutMs: 100 })
    assert.notEqual(result.code, 0)
    assert.ok(Date.now() - started < 3000)
    assert.match(result.stderr, /sleep timed out after 100 ms\n$/)
  })

  it('kills a command that goes idleMs with no output, but not one still writing', async () => {
    // Writes to stderr every 50 ms for about 1 s, far past its idle time:
    const writing = await execFile(
      'sh',
      [
        '-c',
        'for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do echo $i >&2; sleep 0.05; done; echo done'
      ],
      { idleMs: 400, timeoutMs: 10_000 }
    )
    assert.equal(writing.code, 0, writing.stderr)
    assert.equal(writing.stdout, 'done\n')
    // Writes once, then goes silent:
    const started = Date.now()
    const silent = await execFile('sh', ['-c', 'echo started; sleep 5'], {
      idleMs: 200,
      timeoutMs: 10_000
    })
    assert.notEqual(silent.code, 0)
    assert.ok(Date.now() - started < 3000)
    assert.equal(silent.stdout, 'started\n')
    assert.match(silent.stderr, /sh wrote nothing for 200 ms\n$/)
    // Never writes at all (a fetch whose connection opens and never
    // answers), so only the idle time started at its spawn ends it:
    const mute = Date.now()
    const never = await execFile('sh', ['-c', 'sleep 5'], {
      idleMs: 200,
      timeoutMs: 10_000
    })
    assert.notEqual(never.code, 0)
    assert.ok(Date.now() - mute < 3000)
    assert.equal(never.stdout, '')
    assert.match(never.stderr, /^\nsh wrote nothing for 200 ms\n$/)
    // The whole-call limit still holds for one that keeps writing:
    const endless = await execFile(
      'sh',
      ['-c', 'while true; do echo tick >&2; sleep 0.05; done'],
      { idleMs: 400, timeoutMs: 300 }
    )
    assert.notEqual(endless.code, 0)
    assert.match(endless.stderr, /sh timed out after 300 ms\n$/)
  })

  it('answers a killed command at once, though a process it started holds its output', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'edge-e2e-exec-'))
    const pidFile = join(dir, 'grandchild')
    const started = Date.now()
    const result = await execFile(
      'sh',
      ['-c', `echo before; sleep 30 & echo $! > ${pidFile}; wait`],
      { timeoutMs: 300 }
    )
    const took = Date.now() - started
    const grandchild = Number(readFileSync(pidFile, 'utf8').trim())
    try {
      process.kill(grandchild, 'SIGKILL')
    } catch {}
    assert.ok(took < 3000, `answered after ${took} ms`)
    assert.notEqual(result.code, 0)
    assert.equal(result.stdout, 'before\n')
    assert.match(result.stderr, /sh timed out after 300 ms\n$/)
  })

  it('kills the process group of a command run as one, and answers once the group is gone', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'edge-e2e-exec-'))
    const pidFile = join(dir, 'grandchild')
    const run = async (group: boolean): Promise<[ExecResult, number]> => {
      const result = await execFile(
        'sh',
        ['-c', `sleep 30 & echo $! > ${pidFile}; wait`],
        { timeoutMs: 500, group }
      )
      return [result, Number(readFileSync(pidFile, 'utf8').trim())]
    }
    const [grouped, killed] = await run(true)
    // Without `group`, only the child is killed:
    const [alone, left] = await run(false)
    try {
      assert.equal(grouped.killed, 'gone')
      assert.match(grouped.stderr, /^\nsh timed out after 500 ms\n$/)
      assert.equal(pidAlive(killed), false)
      assert.equal(alone.killed, 'gone')
      assert.equal(pidAlive(left), true)
    } finally {
      for (const pid of [killed, left])
        if (pidAlive(pid)) process.kill(pid, 'SIGKILL')
    }
  })

  it('answers a command that exits on its own, though a process it started holds its output', async () => {
    // The sleeper keeps sh's stdout and stderr open for 4 s after sh exits:
    const started = Date.now()
    const result = await execFile('sh', ['-c', '(sleep 4) & exit 0'], {
      idleMs: 300,
      timeoutMs: 600
    })
    const took = Date.now() - started
    assert.ok(took < 3000, `answered after ${took} ms`)
    assert.deepEqual(result, { code: 0, stdout: '', stderr: '' })
    // With no limits too, keeping what it wrote before it exited:
    const again = Date.now()
    const wrote = await execFile('sh', [
      '-c',
      'echo before; echo note >&2; (sleep 4) & exit 3'
    ])
    const tookAgain = Date.now() - again
    assert.ok(tookAgain < 3000, `answered after ${tookAgain} ms`)
    assert.deepEqual(wrote, { code: 3, stdout: 'before\n', stderr: 'note\n' })
  })
})

describe('mustSucceed', () => {
  it('answers stdout on success', () => {
    assert.equal(
      mustSucceed('thing', { code: 0, stdout: 'out', stderr: '' }),
      'out'
    )
  })

  it('throws naming the command with the last stderr lines', () => {
    const stderr = ['one', 'two', 'three', 'four', 'five', 'six', 'seven'].join(
      '\n'
    )
    assert.throws(
      () => mustSucceed('git fetch', { code: 128, stdout: '', stderr }),
      {
        message:
          'git fetch failed (exit 128): three / four / five / six / seven'
      }
    )
  })

  it('shows a line a progress meter redrew in its last state', () => {
    const stderr = [
      'remote: Counting objects:  50% (1/2)\rremote: Counting objects: 100% (2/2), done.',
      'Receiving objects:  10% (1/10)\rReceiving objects:  20% (2/10)\r',
      'fatal: the remote end hung up unexpectedly'
    ].join('\n')
    assert.throws(
      () => mustSucceed('git fetch', { code: 128, stdout: '', stderr }),
      {
        message:
          'git fetch failed (exit 128): remote: Counting objects: 100% (2/2), done. / Receiving objects:  20% (2/10) / fatal: the remote end hung up unexpectedly'
      }
    )
    assert.throws(
      () =>
        mustSucceed(
          'script',
          { code: 1, stdout: 'a 1%\ra 99%\na done', stderr: '' },
          { lines: 5 }
        ),
      { message: 'script failed (exit 1):\na 99%\na done' }
    )
  })

  it('falls back to stdout when stderr is empty', () => {
    assert.throws(
      () =>
        mustSucceed('make', { code: 2, stdout: 'only stdout\n', stderr: '' }),
      {
        message: 'make failed (exit 2): only stdout'
      }
    )
  })
})

describe('shellQuote', () => {
  it('quotes plain text and a single quote', () => {
    assert.equal(shellQuote('plain'), `'plain'`)
    assert.equal(shellQuote(`it's`), `'it'\\''s'`)
  })

  it('round-trips through a shell', async () => {
    const text = `a 'quoted' $HOME "x"`
    const result = await execFile('/bin/sh', [
      '-c',
      `printf %s ${shellQuote(text)}`
    ])
    assert.equal(result.stdout, text)
  })
})

describe('execInherit', () => {
  it("answers the child's exit code, and 127 for a missing binary", async () => {
    assert.equal(await execInherit('true', [], process.env), 0)
    assert.equal(await execInherit('sh', ['-c', 'exit 3'], process.env), 3)
    assert.equal(
      await execInherit('/nonexistent/edge-e2e-binary', [], process.env),
      127
    )
  })
})

describe('execLines', () => {
  const collect = async (
    script: string,
    options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}
  ): Promise<{ code: number; lines: string[] }> => {
    const lines: string[] = []
    const code = await execLines(
      process.execPath,
      ['-e', script],
      options,
      text => lines.push(text)
    )
    return { code, lines }
  }

  it('hands over whole lines of both streams, a last one with no newline too, then the exit code', async () => {
    const { code, lines } = await collect(`
      const bytes = Buffer.from('caf\u00e9 one\\ntwo\\r\\n\\nthr')
      process.stdout.write(bytes.subarray(0, 4))
      setTimeout(() => process.stdout.write(bytes.subarray(4)), 40)
      setTimeout(() => process.stderr.write('a warning\\n'), 80)
      setTimeout(() => { process.stdout.write('ee'); process.exitCode = 3 }, 120)
    `)
    assert.equal(code, 3)
    assert.deepEqual(lines, ['caf\u00e9 one', 'two', '', 'a warning', 'three'])
  })

  it('hands a line over while the child still runs', async () => {
    const root = mkdtempSync(join(tmpdir(), 'edge-e2e-lines-'))
    const path = join(root, 'go')
    // The child ends only once its first line has been read:
    const code = await execLines(
      process.execPath,
      [
        '-e',
        `console.log('ready')
         const wait = () => require('fs').existsSync(process.env.GO) ? 0 : setTimeout(wait, 10)
         wait()`
      ],
      { cwd: root, env: { ...process.env, GO: path } },
      text => {
        assert.equal(text, 'ready')
        writeFileSync(path, '')
      }
    )
    assert.equal(code, 0)
  })

  it('answers 127 with a line when a child gets no pipes, as with no file descriptor left', async t => {
    t.mock.method(childProcess, 'spawn', () => {
      // As Node answers EMFILE: no pipes, and the error a moment later.
      const child = new EventEmitter()
      process.nextTick(() => child.emit('error', new Error('spawn EMFILE')))
      return child
    })
    const { code, lines } = await collect('')
    assert.equal(code, 127)
    assert.deepEqual(lines, ['spawn EMFILE'])
  })

  it('answers 1 for a killed child, and 127 with a line for one that does not start', async () => {
    const killed = await collect(`
      require('fs').writeSync(1, 'half a line')
      process.kill(process.pid, 'SIGKILL')
    `)
    assert.deepEqual(killed, {
      code: 1,
      lines: ['half a line', 'killed by SIGKILL']
    })
    const lines: string[] = []
    assert.equal(
      await execLines('/nonexistent/edge-e2e-binary', [], {}, text =>
        lines.push(text)
      ),
      127
    )
    assert.equal(lines.length, 1)
    assert.match(lines[0], /ENOENT/)
  })

  it(
    'ends a child when its stop aborts, and answers once it has ended',
    { timeout: 20_000 },
    async () => {
      const stop = new AbortController()
      const lines: string[] = []
      const code = await execLines(
        process.execPath,
        [
          '-e',
          `process.on('SIGTERM', () => { console.log('ending'); setTimeout(() => process.exit(4), 50) })
        setInterval(() => {}, 1000); console.log('up')`
        ],
        { stop: stop.signal },
        text => {
          lines.push(text)
          if (text === 'up') stop.abort()
        }
      )
      assert.equal(code, 4)
      assert.deepEqual(lines, ['up', 'ending'])
    }
  )

  it('answers a child that exited, though a process it started holds its output', async () => {
    const from = Date.now()
    const { code, lines } = await collect(`
      const child = require('child_process').spawn('sleep', ['20'], { stdio: 'inherit', detached: true })
      child.unref()
      console.log(String(child.pid))
    `)
    process.kill(Number(lines[0]))
    assert.equal(code, 0)
    assert.ok(Date.now() - from < 10000)
  })
})

describe('writePrivate', () => {
  it('makes its directory 0700 and the file 0600', () => {
    const root = mkdtempSync(join(tmpdir(), 'edge-e2e-private-'))
    const path = join(root, 'deep', 'er', 'file.txt')
    writePrivate(path, 'private text')
    assert.equal(statSync(dirname(path)).mode & 0o777, 0o700)
    assert.equal(statSync(path).mode & 0o777, 0o600)
    assert.equal(readFileSync(path, 'utf8'), 'private text')
  })
})

describe('relayRemote', () => {
  const ID = 'tm-abcdefgh23'
  const BIN = '/opt/mason-cli-2.2.0/bin/mason'
  const BLOCK = '# mason ssh-config block\nHost tm-*\n'
  const fromVariables = {
    origin: 'https://mason.example.test:4443',
    key: 'test-work-key-0001',
    pin: 'sha256//fixture',
    source: 'MASON_API_KEY'
  }
  const fromLogin = {
    origin: 'https://mason.example.test',
    key: 'test-login-key-0001',
    source: '/home/edge-e2e/.mason/config.json#test'
  }
  const caller = {
    HOME: '/home/edge-e2e',
    PATH: '/usr/bin:/bin',
    MASON_TARGET: 'other',
    MASON_CONFIG: '/elsewhere/config.json',
    MASON_SECRETS_KEY: 'test-tester-key-0001',
    MASON_PIN: 'sha256//stale',
    MASON_URL: 'https://stale.example.test',
    MASON_API_KEY: 'stale-key'
  }

  function relay(codes: number[] = []): {
    calls: Call[]
    blockDir: string
    remote: ReturnType<typeof relayRemote>
    env: NodeJS.ProcessEnv
  } {
    const { exec, calls } = recorder(codes)
    const answering: Exec = async (file, args, options) => {
      const result = await exec(file, args, options)
      return args[0] === 'ssh-config' ? { ...result, stdout: BLOCK } : result
    }
    const blockDir = mkdtempSync(join(tmpdir(), 'edge-e2e-relay-test-'))
    const env = relayEnvOf(fromVariables, caller)
    return {
      calls,
      blockDir,
      env,
      remote: relayRemote(ID, env, answering, {
        masonBin: async () => BIN,
        blockDir: () => blockDir
      })
    }
  }

  it('gives mason the work target, with the target, config and tester key cleared', () => {
    for (const target of [fromVariables, fromLogin]) {
      const env = relayEnvOf(target, caller)
      assert.equal(env.MASON_URL, target.origin)
      assert.equal(env.MASON_API_KEY, target.key)
      assert.equal(env.MASON_PIN, 'pin' in target ? target.pin : undefined)
      for (const name of ['MASON_TARGET', 'MASON_CONFIG', 'MASON_SECRETS_KEY'])
        assert.equal(name in env, false, name)
      assert.equal(env.HOME, '/home/edge-e2e')
      assert.equal(env.PATH, '/usr/bin:/bin')
    }
    // The caller's own environment is left alone:
    assert.equal(caller.MASON_TARGET, 'other')
    assert.equal('MASON_URL' in relayEnvOf(fromLogin), true)
  })

  it('runs the pinned binary for ssh, copyTo and copyBack, with that environment', async () => {
    const { calls, remote: host, env } = relay()
    await host.ssh('uname -a', 'stdin text')
    await host.copyTo('/local/a.txt', '/root/a.txt')
    await host.copyBack('/root/b.txt', '/local/b.txt')
    assert.deepEqual(
      calls.map(call => [call.file, call.args]),
      [
        [BIN, ['ssh', ID, '--', 'uname -a']],
        [BIN, ['scp', '/local/a.txt', `${ID}:/root/a.txt`]],
        [BIN, ['scp', `${ID}:/root/b.txt`, '/local/b.txt']]
      ]
    )
    assert.equal(calls[0].options?.input, 'stdin text')
    for (const call of calls) assert.equal(call.options?.env, env)
    // No IP, no key file:
    for (const call of calls) {
      assert.ok(!call.args.includes('-i'))
      assert.ok(
        !call.args.some(
          arg => arg.includes('@') || /\d+\.\d+\.\d+\.\d+/.test(arg)
        )
      )
    }
  })

  it('syncs with ssh -F <block> to <id>@<id>:<dir>/, writing the block once', async () => {
    const { calls, remote: host, blockDir, env } = relay()
    await host.syncTo('/local/dir/', '/srv/dir')
    await host.syncTo('/local/other', '/srv/other/')
    const block = join(blockDir, 'ssh-config')
    assert.equal(readFileSync(block, 'utf8'), BLOCK)
    assert.equal(statSync(block).mode & 0o777, 0o600)
    assert.deepEqual(
      calls.map(call => [call.file, call.args]),
      [
        [BIN, ['ssh-config']],
        [
          'rsync',
          [
            '-a',
            '--delete',
            '--exclude',
            'node_modules',
            '-e',
            `'ssh' '-F' '${block}'`,
            '/local/dir/',
            `${ID}@${ID}:/srv/dir/`
          ]
        ],
        [
          'rsync',
          [
            '-a',
            '--delete',
            '--exclude',
            'node_modules',
            '-e',
            `'ssh' '-F' '${block}'`,
            '/local/other/',
            `${ID}@${ID}:/srv/other/`
          ]
        ]
      ]
    )
    for (const call of calls) assert.equal(call.options?.env, env)
    const destination = calls[1].args[calls[1].args.length - 1]
    assert.ok(!destination.startsWith(`${ID}:`))
    assert.equal(destination.split('@')[0], ID)
  })

  it('refuses a block path rsync cannot carry, and a failed ssh-config', async () => {
    const quoted = mkdtempSync(join(tmpdir(), "edge-e2e-it's-"))
    const { exec } = recorder()
    const host = relayRemote(ID, {}, exec, {
      masonBin: async () => BIN,
      blockDir: () => quoted
    })
    await assert.rejects(host.syncTo('/a', '/b'), {
      name: 'Blocked',
      message: /contains a quote/
    })
    const failing = relayRemote(ID, {}, recorder([1, 0]).exec, {
      masonBin: async () => BIN,
      blockDir: () => quoted
    })
    await assert.rejects(
      failing.syncTo('/a', '/b'),
      /mason ssh-config failed \(exit 1\)/
    )
  })

  it('waitForSsh retries until the relay answers', async () => {
    const { calls, remote: host } = relay([255, 255, 0])
    let pauses = 0
    await host.waitForSsh(5, async () => {
      pauses++
    })
    assert.equal(calls.length, 3)
    assert.equal(pauses, 2)
    for (const call of calls)
      assert.deepEqual(call.args, ['ssh', ID, '--', 'true'])

    const never = relay([255, 255])
    await assert.rejects(
      never.remote.waitForSsh(2, async () => undefined),
      {
        name: 'HarnessFault',
        message: new RegExp(
          `^${ID} never answered through mason ssh: refused 2$`
        )
      }
    )
    const missing = relay([127])
    await assert.rejects(
      missing.remote.waitForSsh(5, async () => undefined),
      { name: 'HarnessFault', message: /^could not run mason/ }
    )
    assert.equal(missing.calls.length, 1)
  })

  it('takes only a Mason machine id', () => {
    assert.match(ID, MACHINE_ID)
    assert.throws(() => relayRemote('192.0.2.1', {}, recorder().exec), {
      name: 'Blocked'
    })
  })

  it("resolves the pinned binary from the relay environment's MASON_CLI_BIN", async () => {
    const root = mkdtempSync(join(tmpdir(), 'edge-e2e-relay-bin-'))
    mkdirSync(join(root, 'bin'))
    mkdirSync(join(root, 'drivers'))
    writeFileSync(join(root, 'bin', 'mason'), '')
    const { exec, calls } = recorder()
    const host = relayRemote(
      ID,
      { MASON_CLI_BIN: join(root, 'bin', 'mason'), HOME: root },
      exec
    )
    await host.ssh('true')
    assert.equal(calls[0].file, join(root, 'bin', 'mason'))
  })
})
