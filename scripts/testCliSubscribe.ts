/**
 * Proves the subscribe/one-shot concurrency contract against a real engine:
 *
 *   1. A subscriber holds the engine open even with no account logged in.
 *   2. One-shot commands run normally while a subscriber is attached.
 *   3. The idle timer re-arms once the last subscriber detaches.
 *   4. Stopping the engine closes the stream with a reason and exit code 7.
 *   5. Ctrl-C during a cold start still ends the process, rather than opening
 *      the stream once the engine finally answers and holding it forever.
 *   6. A `sessionId`-scoped stream is closed by that session's logout, while
 *      an unscoped one survives it.
 *   7. The idle timer re-arms on the *same* engine when the last subscriber
 *      detaches, which is the path claim 3 is actually about.
 *   8. The loopback TCP listener answers the same thing the unix socket does,
 *      and binds loopback rather than every interface.
 *
 * Uses its own --directory so it never touches a developer's live engine, and
 * the fake world so the contract holds without an Edge API key or a network.
 *
 *   node -r sucrase/register scripts/testCliSubscribe.ts
 */
import { type ChildProcess, spawn, spawnSync } from 'child_process'
import fs from 'fs'
import http from 'http'
import os from 'os'
import path from 'path'

import { cliLogsDir } from '../src/cli/engine/cliHome'
import { TCP_TOKEN_HEADER } from '../src/cli/engine/transportAuth'
import { errorMessage } from '../src/util/errorMessage'
import { sleep } from '../src/util/sleep'
import { rawRequest } from './engineRequest'
import {
  CLI,
  parseLeadingJson,
  readTcpToken,
  runDirOfSocket,
  socketPathOf
} from './util/cliHarness'

const DIR = path.join(os.tmpdir(), `edge-cli-subscribe-${process.pid}`)
const BASE = ['--fake', `--directory=${DIR}`]

// Every response this suite provokes is checked against the route's own
// `returns` cleaner, and a drift fails the suite rather than being logged
// where nobody looks. Here that covers `/engine/status` over both
// transports and every SSE frame; `testCliFake.ts` runs in the same mode,
// so strict checking holds for both offline suites.
//
// Set on this process rather than per spawn: every `spawn`/`spawnSync` call
// below inherits this environment, and so does the engine the client
// spawns.
process.env.EDGE_CLI_CHECK_RESPONSES = 'strict'

let failures = 0
function check(label: string, ok: boolean, detail = ''): void {
  if (ok) console.log(`OK   ${label}`)
  else {
    failures++
    console.error(`FAIL ${label}${detail !== '' ? ` — ${detail}` : ''}`)
  }
}

/**
 * A case this host cannot run.
 *
 * Its own word, because `check(label, true)` would print `OK` for a case
 * that did nothing, and the suite's closing line is "all checks passed".
 */
function skip(label: string, why: string): void {
  console.log(`SKIP ${label} — ${why}`)
}

/**
 * One CLI invocation against the engine of `directory`, with a deadline.
 *
 * Two cases below invoke `subscribe`, a command that streams until the
 * engine closes the connection. They terminate only because the engine
 * refuses an unknown `--session-id` before it attaches an SSE client, which
 * is the very guard those cases exist to pin: if it moved below
 * `addSseClient`, the engine would attach a client and never close it, and
 * `spawnSync` with no deadline would block for ever. A CI job would hang to
 * its external timeout instead of failing a check, which is the worst way
 * for a suite to report a regression.
 */
function cliIn(
  directory: string,
  ...args: string[]
): { status: number; out: string } {
  const result = spawnSync(
    'node',
    [...CLI, '--fake', `--directory=${directory}`, ...args],
    { encoding: 'utf8', timeout: 60_000 }
  )
  const out = (result.stdout ?? '') + (result.stderr ?? '')
  if (result.error != null) {
    // A timeout arrives as an `error` with `status: null`, so without this a
    // hung command would read as exit -1 and whatever text had arrived.
    return {
      status: result.status ?? -1,
      out: `${out}\nspawn failed: ${result.error.message}`
    }
  }
  return { status: result.status ?? -1, out }
}

/** One CLI invocation against the suite's own engine. */
function cli(...args: string[]): { status: number; out: string } {
  return cliIn(DIR, ...args)
}

/**
 * Everything the suite creates, torn down whatever happens.
 *
 * A throw mid-suite would otherwise leave engines running, subscriber
 * children orphaned and temp directories behind. An engine that is not
 * stopped also keeps its run directory, and the bearer token in it.
 */
const cleanup: Array<() => void> = []

function runCleanup(): void {
  // Reverse order, so an engine is stopped before its data directory goes.
  for (const task of cleanup.reverse()) {
    try {
      task()
    } catch {
      // Best effort: one failure must not strand the rest.
    }
  }
  cleanup.length = 0
}

/**
 * Stop an engine for `dir` and remove the directory, on the way out.
 *
 * `engine-stop` rather than a kill, so the engine unlinks its own run file
 * and socket: a leaked run directory still holds a `session.json`, which is
 * a bearer token.
 */
function registerEngine(dir: string): void {
  cleanup.push(() => {
    spawnSync('node', [...CLI, '--fake', `--directory=${dir}`, 'engine-stop'], {
      encoding: 'utf8',
      timeout: 30_000
    })
    fs.rmSync(dir, { recursive: true, force: true })
  })
}

/** Kill a child the suite spawned, so a throw cannot orphan it. */
function registerChild(child: ChildProcess): void {
  cleanup.push(() => {
    if (child.exitCode == null && child.signalCode == null)
      child.kill('SIGKILL')
  })
}

/**
 * The log of the engine that printed this `engine-status`, once it holds
 * `wanted`, or as it stands after 10 seconds.
 *
 * Polled, because the engine answers a request without waiting for its log
 * line to reach the file. Named by the engine's profile rather than taken
 * from the newest files, because other suites start engines at the same time.
 *
 * `detail` is for a failed check to print: the end of the log, or why there
 * is none to read.
 */
async function engineLog(
  statusOutput: string,
  wanted: string
): Promise<{ text: string; detail: string }> {
  const socketPath = parseLeadingJson(statusOutput)?.socketPath
  if (typeof socketPath !== 'string') {
    return {
      text: '',
      detail: `no socketPath in: ${statusOutput.slice(0, 200)}`
    }
  }
  const profile = path.basename(runDirOfSocket(socketPath))
  const logPath = path.join(cliLogsDir(), `engine-${profile}.log`)

  const deadline = Date.now() + 10_000
  while (true) {
    let text = ''
    let detail: string
    try {
      text = fs.readFileSync(logPath, 'utf8')
      detail =
        text === ''
          ? `${logPath} is empty`
          : text.slice(-300).replace(/\s+/g, ' ')
    } catch (error: unknown) {
      detail = `cannot read ${logPath}: ${errorMessage(error)}`
    }
    if (text.includes(wanted) || Date.now() > deadline) return { text, detail }
    await sleep(100)
  }
}

/**
 * The first `engine-status` that shows a subscriber holding the engine open,
 * or the last one once 30 seconds have passed.
 *
 * `idleShutdownAt` is null while something holds the engine open or when the
 * idle timeout is 0, and no case that calls this has an account logged in or
 * disables the timeout. Polled rather than slept for, because how long a
 * `subscribe` child takes to attach depends on what else the machine is
 * running.
 */
async function statusOnceSubscribed(
  status: () => { out: string }
): Promise<{ attached: boolean; out: string }> {
  const deadline = Date.now() + 30_000
  while (true) {
    const { out } = status()
    const attached = /"idleShutdownAt":\s*null/.test(out)
    if (attached || Date.now() > deadline) return { attached, out }
    await sleep(100)
  }
}

async function main(): Promise<void> {
  // The suite's own engine and data directory, so a throw anywhere below
  // still stops it.
  registerEngine(DIR)
  fs.mkdirSync(DIR, { recursive: true })

  const status = cli('engine-status')
  check('engine starts', status.status === 0, status.out.slice(0, 200))

  // The two scope flags the route declares and the published usage line
  // advertises, which are the account-scoped stream's only CLI path. An
  // unknown session is the right refusal here; `Unknown option` and exit 2
  // are not.
  const sessionFlag = cli('subscribe', '--session-id=sess_nosuchsession')
  check(
    'subscribe accepts --session-id',
    sessionFlag.status !== 2 && !sessionFlag.out.includes('Unknown option'),
    sessionFlag.out.slice(0, 200)
  )
  const walletFlag = cli(
    'subscribe',
    '--session-id=sess_nosuchsession',
    '--wallet-id=w'
  )
  check(
    'subscribe accepts --wallet-id',
    walletFlag.status !== 2 && !walletFlag.out.includes('Unknown option'),
    walletFlag.out.slice(0, 200)
  )

  let subOut = ''
  const sub: ChildProcess = spawn('node', [...CLI, ...BASE, 'subscribe'], {
    stdio: ['ignore', 'pipe', 'pipe']
  })
  registerChild(sub)
  sub.stdout?.on('data', d => (subOut += String(d)))
  sub.stderr?.on('data', d => (subOut += String(d)))
  const subExit = new Promise<number>(resolve => {
    sub.on('exit', code => {
      resolve(code ?? -1)
    })
  })

  const held = await statusOnceSubscribed(() => cli('engine-status'))
  check(
    'a subscriber holds off idle shutdown',
    held.attached && /"sessionCount":\s*0/.test(held.out),
    held.out.slice(0, 200)
  )

  const concurrent = cli('local-users')
  check(
    'one-shot commands run while subscribed',
    concurrent.status === 0 && concurrent.out.includes('localUsers'),
    concurrent.out.slice(0, 200)
  )

  const stopped = cli('engine-stop')
  check('engine-stop succeeds', stopped.status === 0, stopped.out.slice(0, 200))

  const code = await Promise.race([subExit, sleep(8000).then(() => -2)])
  check('subscriber exits when the engine stops', code === 7, `exit ${code}`)
  check(
    'subscriber is told why the stream ended',
    subOut.includes('engineShutdown'),
    subOut.slice(0, 300)
  )

  // A session-scoped stream has to be closed by that session's logout, which
  // is the teardown the published reference promises.
  const scoped = await (async (): Promise<string> => {
    const created = cli(
      'create-account',
      `--username=sub${process.pid}`,
      '--password=Aa1!aaaaaa',
      '--pin=1234'
    )
    check(
      'create-account for the scope check',
      created.status === 0,
      created.out.slice(0, 200)
    )
    const statusOut = cli('engine-status').out
    const socketPath = socketPathOf(
      /"socketPath":\s*"([^"]+)"/.exec(statusOut)?.[1] ?? ''
    )
    const sessionId = JSON.parse(
      fs.readFileSync(
        path.join(runDirOfSocket(socketPath), 'session.json'),
        'utf8'
      )
    ).sessionId as string

    let frames = ''
    await new Promise<void>(resolve => {
      // Both timers are cleared on the way out, whichever path settles this.
      // The ordinary one is the logout ending the stream at 1 s; a 6 s
      // deadline left armed would hold the event loop open for five seconds
      // after the case is over, and then call `destroy()` on a request that
      // has already finished.
      const timers: NodeJS.Timeout[] = []
      const settle = (): void => {
        for (const timer of timers) clearTimeout(timer)
        resolve()
      }
      const req = http.request(
        {
          socketPath,
          method: 'GET',
          path: `/engine/events?sessionId=${sessionId}`,
          headers: { Accept: 'text/event-stream' }
        },
        res => {
          res.setEncoding('utf8')
          res.on('data', (chunk: string) => {
            frames += chunk
          })
          res.on('end', settle)
        }
      )
      req.on('error', settle)
      req.end()
      // Give the stream a moment to open, then log out underneath it.
      timers.push(
        setTimeout(() => {
          cli('logout')
        }, 1000),
        setTimeout(() => {
          req.destroy()
          settle()
        }, 6000)
      )
    })
    return frames
  })()
  check(
    'a session-scoped stream is closed by that session logging out',
    scoped.includes('subscription.closed') &&
      scoped.includes('"reason":"logout"'),
    scoped.replace(/\s+/g, ' ').slice(0, 200)
  )

  // Ctrl-C on a subscription that is *already streaming*, which is the case
  // the exit code exists for: a supervisor or a `while edge-cli subscribe
  // …; do` loop has to tell an operator's interrupt from the engine ending
  // the stream normally, which can exit **0**. The cold-start case below
  // keeps its looser accept for the reason its own comment gives; here the
  // engine is up and the stream is open, so 130 is the only right answer.
  const liveDir = `${DIR}-live`
  registerEngine(liveDir)
  fs.mkdirSync(liveDir, { recursive: true })
  const liveStatus = (): { out: string } => cliIn(liveDir, 'engine-status')
  // Start the engine first, so the signal cannot land during a spawn.
  liveStatus()
  const live: ChildProcess = spawn(
    'node',
    [...CLI, '--fake', `--directory=${liveDir}`, 'subscribe'],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  )
  registerChild(live)
  let liveExited = false
  const liveExit = new Promise<string>(resolve => {
    live.on('exit', (code, signal) => {
      liveExited = true
      resolve(signal != null ? `signal ${signal}` : `code ${code ?? -1}`)
    })
  })
  // The engine sends no frame on connect, so there is nothing to wait *for*
  // on stdout. The engine's own status says when the stream is open.
  const liveHeld = await statusOnceSubscribed(liveStatus)
  // `spawnSync` holds up events, so give an `exit` time to arrive.
  await sleep(100)
  check(
    'the subscription was still streaming',
    liveHeld.attached && !liveExited,
    liveExited ? 'exited early' : liveHeld.out.slice(0, 200)
  )
  live.kill('SIGINT')
  const liveCode = await Promise.race([
    liveExit,
    sleep(15000).then(() => 'HUNG')
  ])
  // `kill('SIGINT')` on Windows is TerminateProcess: no handler runs, and
  // the exit says nothing about `subscribe`. A console Ctrl-C does reach the
  // handler, but a test has no way to send one to a child.
  check(
    'Ctrl-C on an open subscription exits 130',
    liveCode === 'code 130' ||
      (process.platform === 'win32' && liveCode === 'signal SIGINT'),
    liveCode
  )
  spawnSync('node', [...CLI, '--fake', `--directory=${liveDir}`, 'engine-stop'])
  fs.rmSync(liveDir, { recursive: true, force: true })

  // Ctrl-C while the engine is still spawning. The abort lands before the
  // stream request exists, so it is only observable by re-checking the signal
  // on the second attempt; without that, `subscribe` would open the stream
  // after the spawn and swallow every later signal.
  const coldDir = `${DIR}-cold`
  registerEngine(coldDir)
  fs.mkdirSync(coldDir, { recursive: true })
  const cold: ChildProcess = spawn(
    'node',
    [...CLI, '--fake', `--directory=${coldDir}`, 'subscribe'],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  )
  registerChild(cold)
  const coldExit = new Promise<string>(resolve => {
    cold.on('exit', (code, signal) => {
      // Either outcome is a prompt exit. Under load the signal can arrive
      // before `subscribe` has registered its handler, and Node's own
      // terminate-on-SIGINT takes it — which is equally fine, and is why this
      // accepts a signalled exit rather than only codes 0 and 130.
      resolve(signal != null ? `signal ${signal}` : `code ${code ?? -1}`)
    })
  })
  await sleep(300)
  cold.kill('SIGINT')
  const coldCode = await Promise.race([
    coldExit,
    sleep(15000).then(() => 'HUNG')
  ])
  check(
    'Ctrl-C during a cold start exits',
    coldCode === 'code 0' ||
      coldCode === 'code 130' ||
      coldCode === 'signal SIGINT',
    coldCode
  )
  spawnSync('node', [...CLI, '--fake', `--directory=${coldDir}`, 'engine-stop'])
  fs.rmSync(coldDir, { recursive: true, force: true })

  // Claim 3, on the *same* engine. A fresh engine started after
  // `engine-stop` never executes the path the contract is about:
  // `EventHub.onClientsChanged` -> `IdleShutdown.notifySubscribersChanged`
  // when the last subscriber detaches.
  const detachDir = `${DIR}-detach`
  registerEngine(detachDir)
  fs.mkdirSync(detachDir, { recursive: true })
  const detachStatus = (): { out: string } => cliIn(detachDir, 'engine-status')
  detachStatus()
  const detachSub: ChildProcess = spawn(
    'node',
    [...CLI, '--fake', `--directory=${detachDir}`, 'subscribe'],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  )
  registerChild(detachSub)
  detachSub.stdout?.resume()
  detachSub.stderr?.resume()
  const detachExit = new Promise<number>(resolve => {
    detachSub.on('exit', code => {
      resolve(code ?? -1)
    })
  })
  const whileHeld = await statusOnceSubscribed(detachStatus)
  check(
    'the idle timer is disarmed while a subscriber is attached',
    whileHeld.attached,
    whileHeld.out.slice(0, 200)
  )

  // Kill only the subscriber: the engine stays up.
  detachSub.kill('SIGINT')
  await Promise.race([detachExit, sleep(8000)])
  await sleep(500)
  const afterDetach = detachStatus()
  check(
    'the idle timer re-arms on the same engine when the last subscriber detaches',
    /"idleShutdownAt":\s*"/.test(afterDetach.out),
    afterDetach.out.slice(0, 200)
  )
  cliIn(detachDir, 'engine-stop')
  fs.rmSync(detachDir, { recursive: true, force: true })

  // A fresh engine must re-arm its idle timer with no subscriber attached.
  const rearmed = cli('engine-status')
  check(
    'idle timer re-arms with no subscriber',
    /"idleShutdownAt":\s*"/.test(rearmed.out),
    rearmed.out.slice(0, 200)
  )
  cli('engine-stop')

  // The TCP transport is documented and published in the reference, so it
  // is covered here offline, without tester servers.
  const tcpDir = `${DIR}-tcp`
  registerEngine(tcpDir)
  fs.mkdirSync(tcpDir, { recursive: true })
  // Port 0, so the engine binds a port the OS picks: another copy of this
  // suite can be running, and no number chosen here is reserved.
  const tcpBase = ['--fake', `--directory=${tcpDir}`, '--tcp=0']
  const viaUnix = spawnSync('node', [...CLI, ...tcpBase, 'engine-status'], {
    encoding: 'utf8'
  })
  check(
    'an engine with --tcp still answers on its unix socket',
    (viaUnix.status ?? -1) === 0,
    (viaUnix.stdout + viaUnix.stderr).slice(0, 200)
  )
  const boundPort = parseLeadingJson(viaUnix.stdout)?.tcpPort
  // 0 when the engine gave no port. Node sends a request for port 0 to port
  // 80, so nothing below makes a request until it has checked for that.
  const tcpPort: number = typeof boundPort === 'number' ? boundPort : 0
  check(
    'engine-status reports the TCP port the engine bound',
    tcpPort > 0,
    viaUnix.stdout.slice(0, 200)
  )

  /**
   * One raw TCP request, with whatever headers the case is testing.
   *
   * Through `engineRequest`'s `rawRequest`, which owns the sockets and with
   * them the `res.on('error')`, `res.on('aborted')` and deadline handling.
   * Every case here is about a request the engine *refuses*, so the failure
   * is recorded rather than thrown: a thrown transport error would stop the
   * suite where a `status: 0` fails the one check it belongs to.
   */
  const tcpRequest = async (
    headers: Record<string, string>,
    reqPath = '/engine/status',
    opts: { method?: string; body?: string } = {}
  ): Promise<{ status: number; raw: string }> => {
    if (tcpPort === 0) return { status: 0, raw: 'ERROR no TCP port' }
    try {
      return await rawRequest(
        { host: '127.0.0.1', port: tcpPort },
        opts.method ?? 'GET',
        reqPath,
        { headers, rawBody: opts.body, timeoutMs: 30_000 }
      )
    } catch (error: unknown) {
      return {
        status: 0,
        raw: `ERROR ${errorMessage(error)}`
      }
    }
  }

  const unauthorized = await tcpRequest({})
  check(
    'TCP refuses a request with no token',
    unauthorized.status === 401 && unauthorized.raw.includes('UNAUTHORIZED'),
    `status=${unauthorized.status} ${unauthorized.raw
      .replace(/\s+/g, ' ')
      .slice(0, 160)}`
  )

  const tcpToken = readTcpToken(tcpPort)
  check(
    'the run file carries a TCP token',
    tcpToken != null && tcpToken.length >= 40,
    String(tcpToken)
  )

  // A rejected TCP request is the only sign of a probe or a brute-force
  // attempt, so the engine logs it. It is also the one request that must
  // not reach `idle.touch()`, so the guard runs before the idle clock: a
  // rejection that pushed `idleShutdownAt` out by a full `--idle-timeout`
  // would let an unauthenticated poller hold the daemon open for good.
  const rejected = 'Rejected a TCP request'
  const tcpLog = await engineLog(viaUnix.stdout, rejected)
  check(
    'a rejected TCP request is logged',
    tcpLog.text.includes(rejected),
    tcpLog.detail
  )

  const wrongOrigin = await tcpRequest({
    [TCP_TOKEN_HEADER]: tcpToken ?? '',
    Origin: 'https://evil.example'
  })
  check(
    'TCP refuses a request carrying Origin',
    wrongOrigin.status === 403 && wrongOrigin.raw.includes('FORBIDDEN'),
    `status=${wrongOrigin.status}`
  )

  const wrongHost = await tcpRequest({
    [TCP_TOKEN_HEADER]: tcpToken ?? '',
    Host: `evil.example:${tcpPort}`
  })
  check(
    'TCP refuses a foreign Host header',
    wrongHost.status === 403 && wrongHost.raw.includes('FORBIDDEN'),
    `status=${wrongHost.status}`
  )

  // Three published codes the CLI client cannot produce, because it never
  // makes a raw request: a wrong method, a wrong content type, and an
  // oversized body. The gates check that a *declared* code is in the
  // catalogue, never that a catalogued code can be produced, so these arms
  // could rot silently.
  const wrongMethod = await tcpRequest(
    { [TCP_TOKEN_HEADER]: readTcpToken(tcpPort) ?? '' },
    '/engine/stop'
  )
  check(
    'TCP answers a wrong method with 405',
    wrongMethod.status === 405 &&
      wrongMethod.raw.includes('METHOD_NOT_ALLOWED'),
    `status=${wrongMethod.status}`
  )

  const token = readTcpToken(tcpPort) ?? ''
  const rawPost = async (
    headers: Record<string, string>,
    payload: string
  ): Promise<{ status: number; raw: string }> =>
    await tcpRequest(
      { [TCP_TOKEN_HEADER]: token, ...headers },
      '/rates/query',
      { method: 'POST', body: payload }
    )

  const wrongType = await rawPost({ 'Content-Type': 'text/plain' }, '{}')
  check(
    'TCP answers a non-JSON content type with 415',
    wrongType.status === 415 &&
      wrongType.raw.includes('UNSUPPORTED_MEDIA_TYPE'),
    `status=${wrongType.status}`
  )

  const tcpStatus = (await tcpRequest({ [TCP_TOKEN_HEADER]: tcpToken ?? '' }))
    .raw
  // Field by field against what *this* engine answers over its own unix
  // socket, because the claim is that it is the same engine: two field names
  // appearing proves only that something answered, and a second engine
  // passes that. Its own directory, not the suite's: the TCP engine has its
  // own profile, so the suite's `cli()` would reach a different daemon and
  // the check would fail for the wrong reason.
  const unixRun = spawnSync(
    'node',
    [...CLI, '--fake', `--directory=${tcpDir}`, 'engine-status'],
    { encoding: 'utf8' }
  )
  const unixStatus = parseLeadingJson(
    (unixRun.stdout ?? '') + (unixRun.stderr ?? '')
  )
  const tcpJson = parseLeadingJson(tcpStatus)
  check(
    'the same engine answers /engine/status over TCP',
    tcpJson != null &&
      unixStatus != null &&
      tcpJson.pid === unixStatus.pid &&
      tcpJson.apiVersion === unixStatus.apiVersion &&
      tcpJson.socketPath === unixStatus.socketPath,
    `tcp=${JSON.stringify({
      pid: tcpJson?.pid,
      apiVersion: tcpJson?.apiVersion
    })} unix=${JSON.stringify({
      pid: unixStatus?.pid,
      apiVersion: unixStatus?.apiVersion
    })}`
  )

  // Last of the TCP checks: this arm answers and then drops the connection,
  // so the rest of the oversized upload is never read into memory, which
  // upsets any request that follows it on the same keep-alive socket.
  const tooBig = await rawPost(
    { 'Content-Type': 'application/json', 'Content-Length': '9999999' },
    '{}'
  )
  check(
    'TCP answers an oversized declared body with 413',
    tooBig.status === 413 && tooBig.raw.includes('PAYLOAD_TOO_LARGE'),
    `status=${tooBig.status}`
  )

  // `--tcp-host` defaults to loopback and refuses anything else, so no
  // external address answers even with a valid token.
  const addresses = Object.values(os.networkInterfaces())
    .flat()
    .filter(
      (info): info is os.NetworkInterfaceInfo =>
        info != null && info.family === 'IPv4' && !info.internal
    )
  if (addresses.length === 0) {
    skip(
      'the TCP listener is not reachable off-host',
      'this host has no external IPv4 address to probe'
    )
  } else if (tcpPort === 0) {
    skip(
      'the TCP listener is not reachable off-host',
      'the engine gave no TCP port to probe'
    )
  } else {
    const external = addresses[0].address
    const reachable = await new Promise<boolean>(resolve => {
      const req = http.request(
        {
          host: external,
          port: tcpPort,
          method: 'GET',
          path: '/engine/status',
          timeout: 3000
        },
        res => {
          res.resume()
          resolve(true)
        }
      )
      req.on('error', () => {
        resolve(false)
      })
      req.on('timeout', () => {
        req.destroy()
        resolve(false)
      })
      req.end()
    })
    check(
      `the TCP listener is not reachable on ${external}`,
      !reachable,
      'the default bind host must be loopback'
    )
  }

  spawnSync('node', [...CLI, ...tcpBase, 'engine-stop'], { encoding: 'utf8' })
  fs.rmSync(tcpDir, { recursive: true, force: true })

  // ------------------------------------------ a plugin's stray rejection
  //
  // Node's own default makes an unhandled rejection a fatal shutdown, the
  // wrong answer for a daemon hosting third-party plugins in its own
  // process: one plugin rejecting on a timer would take down the engine,
  // and with it every session, every live `subscribe` stream and every
  // object handle. Nothing else reaches the handler offline: the fake world
  // registers only the plugins it builds wallets for, and the handler is
  // installed inside `main()`. So the engine makes a stray rejection on
  // request, and this is the case that proves it is survivable.
  const rejectDir = path.join(os.tmpdir(), `edge-cli-reject-${process.pid}`)
  fs.mkdirSync(rejectDir, { recursive: true })
  const rejectBase = ['--fake', `--directory=${rejectDir}`]
  const rejectStatus = spawnSync(
    'node',
    [...CLI, ...rejectBase, 'engine-status'],
    {
      encoding: 'utf8',
      timeout: 60_000,
      env: { ...process.env, EDGE_CLI_TEST_UNHANDLED_REJECTION: '1' }
    }
  )
  check(
    'an engine starts with a stray rejection pending',
    (rejectStatus.status ?? -1) === 0,
    (rejectStatus.stdout + rejectStatus.stderr).slice(0, 200)
  )
  // Past the 50ms the rejection is armed for, and then some.
  const until = Date.now() + 3000
  while (Date.now() < until) {
    // Busy-wait. The engine runs in its own process, so blocking this one
    // does not hold it up.
  }
  const afterReject = spawnSync(
    'node',
    [...CLI, ...rejectBase, '--no-spawn', 'engine-status'],
    { encoding: 'utf8', timeout: 60_000 }
  )
  check(
    'the engine survives an unhandled rejection',
    (afterReject.status ?? -1) === 0,
    (afterReject.stdout + afterReject.stderr).slice(0, 300)
  )
  // And it is reported in full. `String(error)` on a plain object is
  // `[object Object]`, which carries no plugin name, no chain and no stack.
  const rejectLog = await engineLog(
    afterReject.stdout,
    'edge-cli-test-rejection'
  )
  check(
    'the rejected value is logged, not "[object Object]"',
    rejectLog.text.includes('unhandled rejection') &&
      rejectLog.text.includes('edge-cli-test-rejection') &&
      !rejectLog.text.includes('[object Object]'),
    rejectLog.detail
  )
  spawnSync('node', [...CLI, ...rejectBase, 'engine-stop'], {
    encoding: 'utf8'
  })
  fs.rmSync(rejectDir, { recursive: true, force: true })

  fs.rmSync(DIR, { recursive: true, force: true })
  if (failures > 0) {
    console.error(`\n${failures} check(s) failed`)
    process.exit(1)
  }
  console.log('\ntestCliSubscribe: all checks passed')
}

main()
  .then(() => {
    runCleanup()
  })
  .catch((error: unknown) => {
    console.error(error)
    runCleanup()
    fs.rmSync(DIR, { recursive: true, force: true })
    process.exit(1)
  })
