/**
 * Exercise the CLI against the in-process fake world.
 *
 * `makeFakeEdgeWorld` emulates the login, info and sync servers and cuts the
 * currency plugins off from the network, so every account-shaped command runs
 * with no server, no API key and no internet. That is what lets these run in a
 * pre-commit hook, where `testCli.ts` and friends cannot: they need
 * login-tester.
 *
 * Responses are checked against each route's `returns` cleaner in strict mode,
 * so a shape that drifts from the reference fails here.
 *
 *   node -r sucrase/register scripts/testCliFake.ts
 */
import { spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'

import { renderTerminalQr } from '../src/cli/client/terminalQr'
import {
  CLI,
  ENGINE,
  parseLeadingJson,
  runDirOfSocket,
  runRoot,
  socketPathOf
} from './util/cliHarness'

const DIR = path.join(os.tmpdir(), `edge-cli-fake-${process.pid}`)
const BASE = ['--fake', `--directory=${DIR}`]

const USER = `faker${process.pid}`
const PASS = 'y768Mv4PLFupQjMu'
const PIN = '1111'

let failures = 0
/** The engine's own run directory, so the leak check cannot drift. */
let runProfileDir: string | null = null
let passes = 0

interface Run {
  status: number
  out: string
  json: any
}

function cli(...args: string[]): Run {
  const result = spawnSync('node', [...CLI, ...BASE, ...args], {
    encoding: 'utf8',
    env: { ...process.env, EDGE_CLI_CHECK_RESPONSES: 'strict' }
  })
  const out = (result.stdout ?? '') + (result.stderr ?? '')
  // Both streams, and the leading object when a stream carries more than
  // JSON: a result is printed to stdout and an error envelope to stderr, and
  // a client-side usage failure prints the envelope *followed by* a usage
  // line. Parsing only `stdout` whole would leave `run.json` undefined for
  // every failure, exactly when a check wants to read `error.code`.
  let json: any
  for (const text of [result.stdout, result.stderr]) {
    json = parseLeadingJson(text)
    if (json !== undefined) break
  }
  return { status: result.status ?? -1, out, json }
}

/** Run a command and require it to succeed. */
function ok(label: string, ...args: string[]): Run {
  const run = cli(...args)
  // `"error": null` is an ordinary field on a pending login, not a failure.
  const good = run.status === 0 && !/"error":\s*\{/.test(run.out)
  if (good) {
    passes++
    console.log(`OK   ${label}`)
  } else {
    failures++
    console.error(
      `FAIL ${label} — ${run.out.replace(/\s+/g, ' ').slice(0, 160)}`
    )
  }
  return run
}

/**
 * Assert something the harness worked out for itself.
 *
 * `ok` and `refuses` both run a command and judge its output. Some checks
 * are about what a command *left behind* — a file on disk, its first line —
 * and those need an assertion of their own rather than another invocation.
 */
function check(label: string, condition: boolean, detail = ''): void {
  if (condition) {
    passes++
    console.log(`OK   ${label}`)
  } else {
    failures++
    console.error(`FAIL ${label}${detail !== '' ? ` — ${detail}` : ''}`)
  }
}

/**
 * Run a command that is expected to fail, and say why that is correct.
 *
 * The code is compared against the envelope's own `error.code`, not matched
 * as a substring of stdout+stderr: a substring match passes whenever the
 * code appears anywhere, including inside a *message*, and pins little more
 * than "the command failed".
 */
function refuses(label: string, code: string, ...args: string[]): void {
  refusesInner(label, code, undefined, args)
}

/**
 * As `refuses`, for a failure whose code is `INTERNAL_ERROR`.
 *
 * Those are plain `Error`s from core or a plugin that `mapCoreError` has no
 * arm for, so the code alone pins nothing: the message is the only thing
 * saying *which* failure this is. Asserting both keeps the case honest
 * without pretending the engine answers something it does not.
 */
function refusesInternal(
  label: string,
  message: string,
  ...args: string[]
): void {
  refusesInner(label, 'INTERNAL_ERROR', message, args)
}

function refusesInner(
  label: string,
  code: string,
  message: string | undefined,
  args: string[]
): void {
  if (code === 'error' || code === '') {
    failures++
    console.error(
      `FAIL ${label} — "${code}" is not an error code; name the real one`
    )
    return
  }
  const run = cli(...args)
  const actual = run.json?.error?.code
  const actualMessage = String(run.json?.error?.message ?? '')
  const messageOk = message == null || actualMessage.includes(message)
  if (run.status !== 0 && actual === code && messageOk) {
    passes++
    console.log(
      `OK   ${label} (refused with ${code}${
        message == null ? '' : `: ${message}`
      })`
    )
  } else {
    failures++
    console.error(
      `FAIL ${label} — expected ${code}${
        message == null ? '' : ` / ${message}`
      }, got ${String(actual)} / ${run.out.replace(/\s+/g, ' ').slice(0, 140)}`
    )
  }
}

/**
 * A command the fake world cannot serve.
 *
 * Asserted rather than skipped, so that if `makeFakeEdgeWorld` ever grows the
 * missing piece this fails and the check gets promoted to a real one.
 */
function notInFakeWorld(
  label: string,
  marker: string,
  ...args: string[]
): void {
  const run = cli(...args)
  if (run.status !== 0 && run.out.includes(marker)) {
    passes++
    console.log(`OK   ${label} (fake world cannot serve it yet)`)
  } else {
    failures++
    console.error(
      `FAIL ${label} — expected the fake world to reject with "${marker}"; ` +
        `promote this to a real check. Got: ${run.out
          .replace(/\s+/g, ' ')
          .slice(0, 140)}`
    )
  }
}

/**
 * A double-quoted value holding a backslash survives the prompt.
 *
 * Inside double quotes a shell keeps a backslash before an ordinary
 * character, so `create-account --password="a\b"` has to create the account
 * with `a\b` at the prompt as in one-shot mode, or the user cannot log in
 * again. One-shot mode is the oracle, because a prompt that mangles the
 * value mangles it the same way going in and coming out.
 */
function checkPromptBackslash(
  dir: string,
  user: string,
  password: string
): void {
  const script = [
    `create-account --username=${user} --password="${password}" --pin=${PIN}`,
    'logout',
    ''
  ].join('\n')
  spawnSync('node', [...CLI, '--fake', `--directory=${dir}`], {
    encoding: 'utf8',
    input: script
  })
  const oneShot = spawnSync(
    'node',
    [
      ...CLI,
      '--fake',
      `--directory=${dir}`,
      'login-with-password',
      `--username=${user}`,
      `--password=${password}`
    ],
    { encoding: 'utf8' }
  )
  const out = (oneShot.stdout ?? '') + (oneShot.stderr ?? '')
  check(
    'the prompt passes a double-quoted backslash through unchanged',
    (oneShot.status ?? -1) === 0 && out.includes('"sessionId"'),
    `exit=${String(oneShot.status)} ${out.replace(/\s+/g, ' ').slice(0, 200)}`
  )
}

/**
 * The interactive prompt, driven over stdin.
 *
 * Its own directory, so the shared engine and `session.json` above are not
 * disturbed. A login inside the prompt has to take effect for the commands
 * after it: `docs/EDGE_CLI.md` promises "the engine, session and flags are
 * the same as one-shot mode".
 */
function checkPromptSession(): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edge-cli-prompt-'))
  const user = `prompt${process.pid}`

  // A `$` in the password, unquoted, because that is what a user types and
  // what one-shot mode receives verbatim. A prompt that tokenized with a
  // shell parser would expand `p$55w0rd` against an empty environment and
  // create the account with `p`, and `create-account` would still report
  // success. The `logout` then `login-with-password` round trip is the
  // assertion, since `create-account` alone cannot tell the two apart.
  const dollarPass = 'p$55w0rdZq7'
  // And a double-quoted value holding a backslash, which has to reach the
  // engine as one-shot mode passes it. Checked the same way, with one-shot
  // as the oracle.
  const backslashUser = `slash${process.pid}`
  const backslashPass = 'a\\b7Zq9kk'
  const script = [
    `create-account --username=${user} --password=${dollarPass} --pin=${PIN}`,
    'account-info',
    'logout',
    ''
  ].join('\n')
  const run = spawnSync('node', [...CLI, '--fake', `--directory=${dir}`], {
    encoding: 'utf8',
    input: script
  })
  const out = (run.stdout ?? '') + (run.stderr ?? '')
  // `account-info` needs a session, so it is the assertion: it only answers
  // when the login the prompt just performed reached the context the prompt
  // itself reads.
  const loggedIn = /"loggedIn":\s*true/.test(out)
  const refused = out.includes('Please log in first')
  if (loggedIn && !refused) {
    passes++
    console.log('OK   a login inside the prompt is visible to the next command')
  }
  // The login has to come from *outside* the prompt, because a prompt that
  // mangles the password mangles it identically on the way in and on the way
  // out — a round trip inside the prompt agrees with itself and proves
  // nothing. One-shot mode takes the value verbatim from `process.argv`, so
  // it is the oracle: if these two disagree about what the password is, the
  // prompt rewrote it.
  const oneShot = spawnSync(
    'node',
    [
      ...CLI,
      '--fake',
      `--directory=${dir}`,
      'login-with-password',
      `--username=${user}`,
      `--password=${dollarPass}`
    ],
    { encoding: 'utf8' }
  )
  checkPromptBackslash(dir, backslashUser, backslashPass)
  const oneShotOut = (oneShot.stdout ?? '') + (oneShot.stderr ?? '')
  check(
    'the prompt passes a password containing $ through unchanged',
    (oneShot.status ?? -1) === 0 && oneShotOut.includes('"sessionId"'),
    `exit=${String(oneShot.status)} ${oneShotOut
      .replace(/\s+/g, ' ')
      .slice(0, 200)}`
  )
  // The prompt's own profile directory, taken from the engine rather than
  // recomputed — the same trick `main()` uses, so this cannot drift from
  // however the client resolves appId, test mode and login server. A *set
  // difference* over `runRoot()` would wait on a machine-global directory,
  // which another checkout's suite, a second worktree or an engine
  // respawning mid-run can change, and because `testCliFake` is the first
  // half of `test:cli:offline`, a false failure here would also stop
  // `testCliSubscribe` from running at all.
  const promptStatus = spawnSync(
    'node',
    [...CLI, '--fake', `--directory=${dir}`, 'engine-status'],
    { encoding: 'utf8' }
  )
  const promptSocket = /"socketPath":\s*"([^"]+)"/.exec(
    promptStatus.stdout ?? ''
  )
  check(
    'the prompt engine reports the run directory this suite then waits on',
    promptSocket != null,
    `engine-status did not name a socket: ${(promptStatus.stdout ?? '')
      .replace(/\s+/g, ' ')
      .slice(0, 200)}`
  )
  const profileDir =
    promptSocket == null
      ? path.join(runRoot(), 'no-such-profile')
      : runDirOfSocket(socketPathOf(promptSocket[1]))
  spawnSync('node', [...CLI, '--fake', `--directory=${dir}`, 'engine-stop'], {
    encoding: 'utf8'
  })
  if (loggedIn && !refused) {
    // Reported above.
  } else {
    failures++
    console.error(
      `FAIL a login inside the prompt is visible to the next command — ${out
        .replace(/\s+/g, ' ')
        .slice(0, 200)}`
    )
  }
  // The prompt's own `engine-stop` is answered before the engine finishes
  // tearing down, so wait for its run directory to go rather than leaving one
  // behind on every run — which is the pile `sweepStaleProfiles` exists to
  // stop accumulating.
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    if (!fs.existsSync(profileDir)) break
    spawnSync('sleep', ['0.1'])
  }
  // Asserted rather than hoped for: the whole point of the wait is that the
  // prompt's engine leaves nothing behind, and a silent timeout would leave
  // the leak in place and the suite green.
  check(
    'the prompt engine leaves no run directory behind',
    !fs.existsSync(profileDir),
    `still present: ${path.basename(profileDir)}`
  )
  fs.rmSync(dir, { recursive: true, force: true })
}

/**
 * `-u` chooses the account, in the prompt as in one-shot mode, and a name
 * in another case is the same account.
 *
 * So `echo account-info | edge-cli -u alice -p …` answers for alice whatever
 * `session.json` holds, and `-u ALICE` matches the name core lowercased
 * rather than logging in again on every command and leaving the previous
 * login running in the engine.
 */
function checkNamedSession(): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edge-cli-named-'))
  const runWith = (
    args: string[],
    env: Record<string, string | undefined> = {},
    input?: string
  ): { out: string; status: number | null } => {
    const result = spawnSync(
      'node',
      [...CLI, '--fake', `--directory=${dir}`, ...args],
      {
        encoding: 'utf8',
        input,
        env: { ...process.env, EDGE_CLI_SESSION: undefined, ...env }
      }
    )
    return {
      out: (result.stdout ?? '') + (result.stderr ?? ''),
      status: result.status
    }
  }
  const run = (args: string[], input?: string): string =>
    runWith(args, {}, input).out
  const brief = (text: string): string =>
    text.replace(/\s+/g, ' ').slice(0, 160)
  // A bare array, which `parseLeadingJson` (objects only) does not read.
  const sessions = (): number | undefined => {
    try {
      const listing: unknown = JSON.parse(run(['engine-sessions']))
      return Array.isArray(listing) ? listing.length : undefined
    } catch {
      return undefined
    }
  }
  const alice = `alice${process.pid}`
  const bob = `bob${process.pid}`
  try {
    run([
      'create-account',
      `--username=${alice}`,
      `--password=${PASS}`,
      `--pin=${PIN}`
    ])
    // `session.json` now holds bob's session, from a plain login.
    run([
      'create-account',
      `--username=${bob}`,
      `--password=${PASS}`,
      `--pin=${PIN}`
    ])
    const socket = /"socketPath":\s*"([^"]+)"/.exec(run(['engine-status']))
    const sessionFile =
      socket == null
        ? undefined
        : path.join(runDirOfSocket(socketPathOf(socket[1])), 'session.json')
    // Strict: an unreadable file must fail the checks that compare ids, not
    // make them compare `undefined` with `undefined`.
    const savedId = (): string => {
      if (sessionFile == null) throw new Error('engine-status gave no socket')
      const id: unknown = JSON.parse(
        fs.readFileSync(sessionFile, 'utf8')
      ).sessionId
      if (typeof id !== 'string')
        throw new Error(`no sessionId in ${sessionFile}`)
      return id
    }
    const bobPlainId = savedId()

    check(
      '-u alone over someone else’s session is refused naming both',
      ((r: { out: string; status: number | null }) =>
        r.status === 2 && r.out.includes(alice) && r.out.includes(bob))(
        runWith(['-u', alice, 'account-info'])
      )
    )
    check(
      '-u alone with someone else’s pinned session is refused',
      runWith(['-u', alice, `--session=${String(bobPlainId)}`, 'account-info'])
        .status === 2
    )

    const before = sessions()
    const piped = run(['-u', alice, '-p', PASS], 'account-info\n')
    check(
      '-u chooses the account in the prompt too',
      piped.includes(`"username": "${alice}"`) &&
        !piped.includes(`"username": "${bob}"`),
      brief(piped)
    )
    // A plain login printed bob's id; any shell may have exported it, so
    // `-u` leaves it logged in rather than ending it.
    check(
      '-u never logs out a plain login’s session',
      before != null &&
        sessions() === before + 1 &&
        runWith(
          [],
          { EDGE_CLI_SESSION: bobPlainId },
          'account-info\n'
        ).out.includes(`"username": "${bob}"`),
      `${String(before)} sessions before, ${String(sessions())} after`
    )

    // `-u` replacing a session `-u` itself logged in does log that one out.
    const aliceNamedId = savedId()
    const beforeSwap = sessions()
    run(['-u', bob, '-p', PASS, 'account-info'])
    check(
      '-u logs out the session an earlier -u logged in',
      beforeSwap != null &&
        sessions() === beforeSwap &&
        savedId() !== aliceNamedId &&
        runWith(['account-info'], { EDGE_CLI_SESSION: aliceNamedId }).status !==
          0,
      `${String(beforeSwap)} sessions before, ${String(sessions())} after`
    )

    // A session the caller pinned is theirs, and possibly another shell's.
    const bobLogin = parseLeadingJson(
      run(['login-with-password', `--username=${bob}`, `--password=${PASS}`])
    )
    const pinnedId: string | undefined = bobLogin?.sessionId
    const pinnedRun = (
      args: string[]
    ): { out: string; status: number | null } =>
      runWith(args, { EDGE_CLI_SESSION: pinnedId })
    pinnedRun(['-u', alice, '-p', PASS, 'account-info'])
    const afterFirst = sessions()
    const aliceSaved = savedId()
    // The saved session is now alice's, so the second call uses it rather
    // than logging in over it again.
    const second = pinnedRun(['-u', alice, 'account-info'])
    check(
      '-u uses the saved session when it is the named user’s, past a pin',
      second.status === 0 &&
        second.out.includes(`"username": "${alice}"`) &&
        sessions() === afterFirst &&
        savedId() === aliceSaved,
      brief(second.out)
    )
    const survivor = pinnedRun(['account-info'])
    check(
      'the pinned session survives -u naming someone else',
      pinnedId != null && survivor.out.includes(`"username": "${bob}"`),
      `${String(pinnedId)}: ${brief(survivor.out)}`
    )
    // No `-p`, so only the engine's answer for the pinned id can make this
    // succeed — a broken lookup refuses — and the saved session must not
    // move, which only a login would do.
    const beforeOwn = savedId()
    const own = pinnedRun(['-u', bob, 'account-info'])
    check(
      '-u naming the pinned session’s own user uses it',
      own.status === 0 &&
        own.out.includes(`"username": "${bob}"`) &&
        savedId() === beforeOwn,
      brief(own.out)
    )

    const settled = sessions()
    const savedBefore = savedId()
    run(['-u', alice.toUpperCase(), '-p', PASS, 'account-info'])
    run(['-u', alice.toUpperCase(), '-p', PASS, 'account-info'])
    check(
      '-u in another case reuses the session it names',
      settled != null && sessions() === settled && savedId() === savedBefore,
      `${String(settled)} sessions before, ${String(sessions())} after`
    )

    // The guide promises every secret flag a variable, so the password need
    // not sit on an argv `ps` shows. The file holds alice's session now.
    const fromEnv = runWith(['-u', bob, 'account-info'], {
      EDGE_CLI_PASSWORD: PASS
    })
    check(
      '-u logs in with EDGE_CLI_PASSWORD in place of -p',
      fromEnv.status === 0 && fromEnv.out.includes(`"username": "${bob}"`),
      brief(fromEnv.out)
    )

    // A pin protects even a session `-u` itself logged in, from either
    // source: the file holds bob's `-u` session now.
    const mintedBob = savedId()
    runWith(['-u', alice, '-p', PASS, 'account-info'], {
      EDGE_CLI_SESSION: mintedBob
    })
    const mintedAlice = savedId()
    runWith(['-u', bob, '-p', PASS, `--session=${mintedAlice}`, 'account-info'])
    check(
      '-u never logs out a pinned session, even one -u logged in',
      runWith(['account-info'], { EDGE_CLI_SESSION: mintedBob }).out.includes(
        `"username": "${bob}"`
      ) &&
        runWith(['account-info'], {
          EDGE_CLI_SESSION: mintedAlice
        }).out.includes(`"username": "${alice}"`) &&
        savedId() !== mintedAlice
    )

    // A saved session the engine no longer knows — auto-logged-out while
    // the engine stayed up — is replaced with a password, and without one
    // is refused saying so.
    const writeSaved = (saved: Record<string, unknown>): void => {
      if (sessionFile == null) throw new Error('engine-status gave no socket')
      fs.writeFileSync(
        sessionFile,
        JSON.stringify({ ...saved, updatedAt: new Date().toISOString() }),
        { mode: 0o600 }
      )
    }
    writeSaved({ sessionId: 'dead-session-id', username: alice })
    const deadNoPassword = runWith(['-u', alice, 'account-info'])
    check(
      '-u says a dead saved session is no longer live',
      deadNoPassword.status === 2 &&
        deadNoPassword.out.includes('no longer live'),
      brief(deadNoPassword.out)
    )
    writeSaved({
      sessionId: 'dead-session-id',
      username: alice,
      namedLogin: true
    })
    const deadWithPassword = run(['-u', alice, '-p', PASS, 'account-info'])
    check(
      '-u with a password replaces a dead saved session',
      deadWithPassword.includes(`"username": "${alice}"`) &&
        !deadWithPassword.includes('Could not log out'),
      brief(deadWithPassword)
    )

    // A pinned session that is dead does not stop `-u` using the saved one
    // when that is the named user's: no `-p`, so only that fallback can
    // make this succeed.
    const aliveAlice = savedId()
    const pastDeadPin = runWith(['-u', alice, 'account-info'], {
      EDGE_CLI_SESSION: 'dead-pinned-id'
    })
    check(
      '-u uses the named user’s saved session past a dead pin',
      pastDeadPin.status === 0 &&
        pastDeadPin.out.includes(`"username": "${alice}"`) &&
        savedId() === aliveAlice,
      brief(pastDeadPin.out)
    )
  } finally {
    run(['engine-stop'])
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * The exit code a piped script gets for several failing lines.
 *
 * One rule, the highest code any line produced, whatever kind of failure
 * each line was and in whatever order. The exit code of a piped run is the
 * one thing the other prompt checks do not read.
 */
function checkPromptExitCode(): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edge-cli-pipe-'))
  const user = `pipe${process.pid}`
  const login = `create-account --username=${user} --password=pipePass7x --pin=${PIN}`
  // `--spam-threshold=abc` fails the query cleaner — BAD_REQUEST, exit 5 —
  // and an unknown wallet id is WALLET_NOT_FOUND, exit 4. Two *API*
  // failures, the worse one first, so last-non-zero-wins would report 4
  // where the highest code is 5.
  const badRequest = 'get-transactions --wallet-id=nope --spam-threshold=abc'
  const notFound = 'get-transactions --wallet-id=nope'
  const pipe = (lines: string[]): number => {
    const run = spawnSync('node', [...CLI, '--fake', `--directory=${dir}`], {
      encoding: 'utf8',
      input: lines.join('\n') + '\n'
    })
    return run.status ?? -1
  }
  try {
    const worseFirst = pipe([login, badRequest, notFound])
    // The session the first run created is still on disk, so this one line
    // reaches the engine.
    const alone = pipe([badRequest])
    check(
      'a piped script exits with the highest code, whatever the order',
      worseFirst === 5,
      `5-then-4=${worseFirst}`
    )
    check(
      'a piped script reports a failing line on its own',
      alone === 5,
      `one failure=${alone}`
    )
    // A usage error does not outrank a worse API failure that came first,
    // and does outrank a clean run.
    check(
      'a usage error alone exits 2',
      pipe(['nosuchcommand']) === 2,
      'exit code for an unknown command'
    )
  } finally {
    spawnSync('node', [...CLI, '--fake', `--directory=${dir}`, 'engine-stop'], {
      encoding: 'utf8'
    })
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * `ENGINE_UNAVAILABLE`, which needs the absence of an engine.
 *
 * Its own directory, so the suite's shared engine is not in the way. This is
 * the envelope and the exit code — `EXIT.ENGINE`, 7 — that the guide's
 * exit-code table publishes for the most common failure a first-time caller
 * meets.
 */
function checkEngineUnavailable(): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edge-cli-nospawn-'))
  try {
    const run = spawnSync(
      'node',
      [...CLI, '--fake', `--directory=${dir}`, '--no-spawn', 'engine-status'],
      { encoding: 'utf8' }
    )
    const out = (run.stdout ?? '') + (run.stderr ?? '')
    const json = parseLeadingJson(out)
    check(
      '--no-spawn with no engine reports ENGINE_UNAVAILABLE',
      json?.error?.code === 'ENGINE_UNAVAILABLE',
      out.replace(/\s+/g, ' ').slice(0, 200)
    )
    check(
      '--no-spawn with no engine exits 7',
      run.status === 7,
      `status=${String(run.status)}`
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * `--version`, from the client and the engine alike, is `package.json`'s.
 *
 * Against the bundles, that is the version rollup inlined when it built
 * them, so this fails on a `lib/` built from another version.
 */
function checkVersion(): void {
  const { version } = JSON.parse(fs.readFileSync('package.json', 'utf8'))
  const client = cli('--version')
  check(
    '--version prints the version the CLI was built from',
    client.status === 0 && client.out.trim() === version,
    `status=${String(client.status)} out=${client.out.trim()}`
  )
  const engine = spawnSync('node', [...ENGINE, '--version'], {
    encoding: 'utf8'
  })
  const engineOut = (engine.stdout ?? '') + (engine.stderr ?? '')
  check(
    'the engine prints the same version',
    engine.status === 0 && engineOut.trim() === version,
    `status=${String(engine.status)} out=${engineOut.trim()}`
  )
}

/**
 * A 401 on an overridden session must not clear the persisted one.
 *
 * Runs while a real session is logged in, so the file holds a usable id. The
 * override is syntactically valid and unknown to the engine, which is exactly
 * the shape `forgetDeadSession` reacts to.
 */
function checkSessionFileSurvivesABadOverride(): void {
  if (runProfileDir == null) {
    check('a bad --session leaves session.json alone', false, 'no run dir')
    return
  }
  const file = path.join(runProfileDir, 'session.json')
  let before: string
  try {
    before = fs.readFileSync(file, 'utf8')
  } catch (error: unknown) {
    check(
      'a bad --session leaves session.json alone',
      false,
      `cannot read ${file}: ${String(error)}`
    )
    return
  }
  refuses(
    'account-info with an unknown --session',
    'INVALID_SESSION',
    '--session=sess_000000000000000000000000000000',
    'account-info'
  )
  let after: string | null = null
  try {
    after = fs.readFileSync(file, 'utf8')
  } catch {
    after = null
  }
  check(
    'a bad --session leaves session.json alone',
    after === before,
    after == null ? `${file} was deleted` : 'session.json changed'
  )
}

function main(): void {
  fs.mkdirSync(DIR, { recursive: true })
  try {
    const status = ok('engine-status', 'engine-status')
    // Taken from the engine rather than recomputed, so the leak check below
    // cannot drift from however the client resolves appId and login server.
    const socketMatch = /"socketPath":\s*"([^"]+)"/.exec(status.out)
    if (socketMatch != null)
      runProfileDir = runDirOfSocket(socketPathOf(socketMatch[1]))
    const engineConfig = ok('engine-config', 'engine-config')
    // The call's stated job is to say which configuration the engine is
    // running on, and the one file this suite's engine is *not* started with
    // is the CLI conf — so `cliConfig` is null here, and the field's
    // existence is what this pins.
    check(
      'engine-config names both config files',
      engineConfig.json?.configFiles != null &&
        'cliConfig' in engineConfig.json.configFiles &&
        'appConfig' in engineConfig.json.configFiles &&
        engineConfig.json.configFiles.cliConfig === null,
      `configFiles is ${JSON.stringify(engineConfig.json?.configFiles)}`
    )
    ok('engine-sessions', 'engine-sessions')
    ok('check-password-rules', 'check-password-rules', `--password=${PASS}`)
    ok('fix-username', 'fix-username', '--username=Mixed Case')

    // ---------------------------------------------------------- account
    ok(
      'create-account',
      'create-account',
      `--username=${USER}`,
      `--password=${PASS}`,
      `--pin=${PIN}`
    )
    ok('account-info', 'account-info')
    ok('local-users', 'local-users')
    // Two more published codes, which cost nothing to produce offline.
    refuses(
      'forget-account for an unknown local user',
      'USER_NOT_FOUND',
      'forget-account',
      '--root-login-id=nosuchuser'
    )
    refuses(
      'cancel-request for an unknown pending login',
      'PENDING_LOGIN_NOT_FOUND',
      'cancel-request',
      'pending_nosuchhandle'
    )
    ok('get-login-key', 'get-login-key')
    ok('touch', 'touch')
    ok('sync', 'sync')
    ok('wait-for-all-wallets', 'wait-for-all-wallets')
    ok('pending-vouchers', 'pending-vouchers')
    // Written to the value that is *not* the default, then read back:
    // `spamFilterOn` defaults to `true`, so writing `false` is what catches a
    // handler that answered `ok` and wrote nothing, or wrote the wrong file.
    // This is the only CLI path that writes `Settings.json` on
    // `account.localDisklet`, and the setting it writes changes what
    // `get-transactions` returns.
    ok('local-settings read', 'local-settings')
    ok('local-settings write', 'local-settings', '--spam-filter-on=false')
    const afterWrite = ok('local-settings read after write', 'local-settings')
    check(
      'a local-settings write is readable back',
      afterWrite.json?.spamFilterOn === false,
      `spamFilterOn is ${String(afterWrite.json?.spamFilterOn)}`
    )
    ok('local-settings restore', 'local-settings', '--spam-filter-on=true')
    const restored = ok('local-settings read after restore', 'local-settings')
    check(
      'a local-settings write can be undone',
      restored.json?.spamFilterOn === true,
      `spamFilterOn is ${String(restored.json?.spamFilterOn)}`
    )
    // And the published trust flag, which is how a caller tells the user's
    // choice from the cleaner's default. Only the `true` arm is reachable
    // here, because the fake world's file is readable;
    // `localSettingsRoute.test.ts` drives the other one.
    check(
      'a local-settings read says the values are the user\u2019s',
      restored.json?.trusted === true,
      `trusted is ${String(restored.json?.trusted)}`
    )
    // A write names only what it changes, so the spam filter survives:
    const named = ok(
      'local-settings write nickname',
      'local-settings',
      '--nickname=Ada'
    )
    check(
      'nickname is stored without disturbing the spam filter',
      named.json?.nickname === 'Ada' && named.json?.spamFilterOn === true,
      JSON.stringify(named.json)
    )

    // ------------------------------------------- the persisted session id
    //
    // `--session` and `EDGE_CLI_SESSION` are published as an override of the
    // persisted id, so a 401 on an overridden id must not delete the
    // `session.json` holding a different, still-live one: the only copy of
    // an id for an account the engine still has open.
    checkSessionFileSurvivesABadOverride()
    // `engine-status` rather than a wallet command: the subject is that
    // `help <name>` answers for a registered name, and a newer command
    // would fail this case on any tree that predates it.
    ok('help', 'help', 'engine-status')
    checkVersion()

    // ------------------------------------------------------ credentials
    ok('check-password', 'check-password', `--password=${PASS}`)
    ok('get-pin', 'get-pin')
    ok('check-pin', 'check-pin', `--pin=${PIN}`)
    ok('change-pin', 'change-pin', '--pin=2222')
    ok('check-pin after change', 'check-pin', '--pin=2222')
    // Every login method, each exercised while its credential still exists.
    const key = ok('get-login-key for re-login', 'get-login-key')
    ok('logout before login-with-key', 'logout')
    ok(
      'login-with-key',
      'login-with-key',
      `--username-or-login-id=${USER}`,
      `--login-key=${String(key.json?.loginKey ?? '')}`
    )
    ok('logout before login-with-pin', 'logout')
    ok(
      'login-with-pin',
      'login-with-pin',
      `--username-or-login-id=${USER}`,
      '--pin=2222'
    )
    ok('delete-pin', 'delete-pin')
    ok('change-password', 'change-password', '--password=Zq7WmT4rNs2xVb9d')
    const rec = ok(
      'change-recovery',
      'change-recovery',
      '--question=First pet?',
      '--answer=rex',
      '--question=First street?',
      '--answer=oak'
    )
    ok(
      'fetch-recovery-questions',
      'fetch-recovery-questions',
      `--recovery-key=${String(rec.json?.recoveryKey ?? '')}`,
      `--username=${USER}`
    )
    ok('logout before login-with-recovery', 'logout')
    ok(
      'login-with-recovery',
      'login-with-recovery',
      `--username=${USER}`,
      `--recovery-key=${String(rec.json?.recoveryKey ?? '')}`,
      '--answer=rex',
      '--answer=oak'
    )
    ok('delete-recovery', 'delete-recovery')

    // -------------------------------------------------------------- otp
    ok('otp-key before enabling', 'otp-key')
    ok('enable-otp', 'enable-otp')
    // A number in a JSON body arrives as the flag's raw text, so the flag the
    // help advertises has to be read as a number, or this answers
    // `BAD_REQUEST: Expected a number, got "604800" at .timeout`.
    ok('enable-otp with a timeout', 'enable-otp', '--timeout=604800')
    // `0` is not nullish, so a `??` default would pass it through: a 2FA
    // reset delay of zero seconds, a window in which `cancel-otp-reset`
    // cannot be used. It is refused instead.
    refuses(
      'enable-otp with no reset window',
      'BAD_REQUEST',
      'enable-otp',
      '--timeout=0'
    )
    const otpKey = ok('otp-key', 'otp-key')
    ok(
      'repair-otp',
      'repair-otp',
      `--otp-key=${String(otpKey.json?.otpKey ?? '')}`
    )
    ok('disable-otp', 'disable-otp')

    // -------------------------------------------------------- data store
    ok('set-item', 'set-item', '--store-id=probe', '--item-id=a', '--value=1')
    ok('list-store-ids', 'list-store-ids')
    ok('list-item-ids', 'list-item-ids', '--store-id=probe')
    ok('get-item', 'get-item', '--store-id=probe', '--item-id=a')
    ok('delete-item', 'delete-item', '--store-id=probe', '--item-id=a')
    ok('delete-store', 'delete-store', '--store-id=probe')

    // ----------------------------------------------------------- wallets
    const made = ok(
      'create-currency-wallet',
      'create-currency-wallet',
      '--wallet-type=wallet:bitcoin',
      '--name=Fake BTC'
    )
    const walletId: string = made.json?.walletId ?? ''
    const w = `--wallet-id=${walletId}`

    ok('currency-wallets', 'currency-wallets')
    ok('wallet-info', 'wallet-info', w)
    ok('all-keys', 'all-keys')
    ok('get-wallet-info', 'get-wallet-info', `--id=${walletId}`)
    ok('get-raw-public-key', 'get-raw-public-key', w)
    ok('get-raw-private-key', 'get-raw-private-key', w)
    ok('get-display-public-key', 'get-display-public-key', w)
    ok('get-display-private-key', 'get-display-private-key', w)
    ok('list-splittable-wallet-types', 'list-splittable-wallet-types', w)
    ok('rename-wallet', 'rename-wallet', w, '--name=Renamed')
    ok(
      'set-fiat-currency-code',
      'set-fiat-currency-code',
      w,
      '--fiat-currency-code=iso:EUR'
    )
    ok('change-paused on', 'change-paused', w, '--paused=true')
    ok('change-paused off', 'change-paused', w, '--paused=false')
    ok('change-wallet-states', 'change-wallet-states', w, '--archived=true')
    // Inside the archived window, which is the whole reason `findWalletId`
    // exists. Core builds `account.currencyWallets` from `activeWalletIds`,
    // so an archived wallet is absent from it — and these five routes only
    // need an id. Resolved through the loaded set, `get-raw-private-key`
    // would answer `WALLET_NOT_FOUND` for the exact id `all-keys` had just
    // printed, on the disaster-recovery path a CLI key export is for. Every
    // other key-export check passes a loaded active wallet, so only these
    // cases catch a route that resolves through `findWallet`.
    ok('all-keys while archived', 'all-keys')
    ok('get-raw-private-key while archived', 'get-raw-private-key', w)
    // The display forms are deliberately not here. Core asks the plugin's
    // tools for them and, where the tools do not implement it, falls back to
    // a running engine — and whether an archived wallet still has one
    // depends on how far core has got with tearing it down, so the answer
    // races. `keyRoutes.test.ts` pins both outcomes instead: the key when
    // the engine is there, and `WALLET_NOT_RUNNING` when it is not.
    ok('get-raw-public-key while archived', 'get-raw-public-key', w)
    ok(
      'list-splittable-wallet-types while archived',
      'list-splittable-wallet-types',
      w
    )
    ok(
      'change-wallet-states off',
      'change-wallet-states',
      w,
      '--archived=false'
    )
    // The fake sync server accepts hash-suffixed wallet-repo routes as of
    // core 2.49.0, so a wallet sync completes with no network.
    ok('wallet-sync', 'wallet-sync', w)
    ok('dump-data', 'dump-data', w)
    ok('balance-map', 'balance-map', w)
    // The client-side `--token-id` filter refuses an id the wallet tracks
    // nothing for, rather than answering `{"balances": []}` and exit 0,
    // which a script could not tell from a zero balance.
    refuses(
      'balance-map with a token the wallet does not track',
      'TOKEN_NOT_FOUND',
      'balance-map',
      w,
      '--token-id=deadbeefdeadbeefdeadbeefdeadbeefdeadbeef'
    )
    ok('get-addresses', 'get-addresses', w)
    ok('wallet-tokens', 'wallet-tokens', w)
    // `--remove` of a token that is not enabled leaves the set as it is,
    // which exercises the read-modify-write path without needing a token.
    ok(
      'change-enabled-token-ids',
      'change-enabled-token-ids',
      w,
      '--remove=notatoken'
    )
    // `--add` of an id the plugin does not know is refused. Core ends with
    // `.filter(tokenId => allTokens[tokenId] != null)`, so unchecked it would
    // answer 200 with the unchanged set and exit 0, and a script could not
    // tell a mistyped contract address from a no-op. The sugar makes that
    // likelier, not less: the client posts the whole list back, so a bad id
    // arrives inside a known-good set.
    refuses(
      'change-enabled-token-ids with an id the plugin does not know',
      'TOKEN_NOT_FOUND',
      'change-enabled-token-ids',
      w,
      '--add=deadbeefdeadbeefdeadbeefdeadbeefdeadbeef'
    )
    refuses(
      'change-enabled-token-ids with a null id',
      'BAD_REQUEST',
      'change-enabled-token-ids',
      w,
      '--token-ids=null'
    )
    // "Disable every token on this wallet" is the empty set, spelled
    // `--disable-all`: `--token-ids=` is refused because an empty flag value
    // is a forgotten value everywhere in this CLI, and `--token-ids=,` works
    // but reads as a typo. A no-op here, because the fake world's UTXO wallet
    // has no tokens enabled — the point is that the command is accepted and
    // answers the empty set.
    const cleared = ok(
      'change-enabled-token-ids --disable-all',
      'change-enabled-token-ids',
      w,
      '--disable-all'
    )
    check(
      'disable-all sends the empty set',
      Array.isArray(cleared.json?.enabledTokenIds) &&
        cleared.json.enabledTokenIds.length === 0,
      `enabledTokenIds is ${JSON.stringify(cleared.json?.enabledTokenIds)}`
    )
    refuses(
      'change-enabled-token-ids with --disable-all and --token-ids',
      'USAGE',
      'change-enabled-token-ids',
      w,
      '--disable-all',
      '--token-ids=a'
    )
    refuses(
      'change-enabled-token-ids with --disable-all and --add',
      'USAGE',
      'change-enabled-token-ids',
      w,
      '--disable-all',
      '--add=a'
    )
    // The reader for the one write a GET makes, so a record the CLI puts
    // into the synced `exportTxInfo.json` the GUI reads can be seen.
    const prefsBefore = ok('export-prefs', 'export-prefs', w)
    check(
      'export-prefs answers null for a wallet with nothing saved',
      prefsBefore.json?.prefs === null && prefsBefore.json?.key === 'BTC',
      JSON.stringify(prefsBefore.json)
    )
    ok('get-num-transactions', 'get-num-transactions', w)
    ok('get-transactions', 'get-transactions', w)

    // A key that is a member of `Object.prototype` is caller input like any
    // other. `wallets['__proto__']` is truthy and
    // `allTokens['__proto__'] == null` is false, so a guard written as a
    // plain lookup would skip its 404, and the `TypeError` that follows
    // would surface as 500 with no field name.
    refuses(
      'a prototype key as a walletId',
      'WALLET_NOT_FOUND',
      'get-transactions',
      '--wallet-id=__proto__'
    )
    refuses(
      'a prototype key as a tokenId',
      'TOKEN_NOT_FOUND',
      'get-transactions',
      w,
      '--token-id=__proto__'
    )
    refuses(
      'constructor as a walletId',
      'WALLET_NOT_FOUND',
      'get-transactions',
      '--wallet-id=constructor'
    )
    // `limit` and `offset` index an array, so a negative one would return a
    // silently wrong page beside an unchanged `total`.
    refuses(
      'a negative limit',
      'BAD_REQUEST',
      'get-transactions',
      w,
      '--limit=-1'
    )
    refuses(
      'a negative offset',
      'BAD_REQUEST',
      'get-transactions',
      w,
      '--offset=-1'
    )

    // The export mode: the format-list parse, the `bitwaveAccountId` guards,
    // and the branch that *writes* the wallet's synced `exportTxInfo.json`.
    const exportDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edge-cli-export-'))
    ok(
      'get-transactions --export-format=csv',
      'get-transactions',
      w,
      '--export-format=csv',
      `--out=${path.join(exportDir, 'tx.csv')}`
    )
    ok(
      'get-transactions with two export formats',
      'get-transactions',
      w,
      '--export-format=csv,qbo',
      `--out=${path.join(exportDir, 'tx')}`
    )
    // The files themselves, because `ok()` asserts only `status === 0` and
    // the absence of an error, and the client returns early when
    // `result.files == null`: an engine that stopped assembling `files`, or
    // a `writeExportFiles` that wrote nothing, would pass every `ok()` export
    // check.
    //
    // The wallet is empty in the fake world, which is what makes the two
    // formats differ here: QBO always writes its envelope, and the CSV
    // exporter ends in `csvStringify(items, { header: true })`, which takes
    // its header from the first record's keys — so no records means no
    // header and a zero-byte file. That is intended: an empty range is a
    // successful export of nothing, not a failure, and the route's `@note`
    // publishes it. The GUI reaches a different conclusion from the same
    // empty string — it treats `''` as "nothing to export" and shows a
    // toast (`TransactionsExportScene.tsx`) — so the exporter must keep
    // returning it, and any change here belongs in the engine rather than
    // in the shared formatter.
    const exported = (name: string): string => {
      const file = path.join(exportDir, name)
      return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '<absent>'
    }
    check(
      'a multi-format export writes exactly one file per format',
      fs.existsSync(path.join(exportDir, 'tx.csv')) &&
        fs.existsSync(path.join(exportDir, 'tx.qbo')) &&
        !fs.existsSync(path.join(exportDir, 'tx')),
      fs.readdirSync(exportDir).join(', ')
    )
    check(
      'the QBO file carries its OFX header',
      exported('tx.qbo').startsWith('OFXHEADER:100'),
      exported('tx.qbo').slice(0, 60)
    )
    check(
      'the QBO file is not empty',
      exported('tx.qbo').length > 100,
      String(exported('tx.qbo').length)
    )
    check(
      'an empty wallet exports an empty CSV',
      exported('tx.csv') === '',
      JSON.stringify(exported('tx.csv').slice(0, 60))
    )
    refuses(
      'an unknown export format',
      'USAGE',
      'get-transactions',
      w,
      '--export-format=notaformat'
    )
    refuses(
      'bitwave with no account id',
      'MISSING_BITWAVE_ACCOUNT_ID',
      'get-transactions',
      w,
      '--export-format=bitwave',
      `--out=${path.join(exportDir, 'tx.csv')}`
    )
    refuses(
      'a bitwave account id without the bitwave format',
      'USAGE',
      'get-transactions',
      w,
      '--export-format=csv',
      '--bitwave-account=acct',
      `--out=${path.join(exportDir, 'tx.csv')}`
    )
    ok(
      'bitwave with an account id, saving the preference',
      'get-transactions',
      w,
      '--export-format=bitwave',
      '--bitwave-account=acct',
      '--save-export-prefs',
      `--out=${path.join(exportDir, 'bw.csv')}`
    )
    // Read back through the route, which is what the GUI's export scene
    // sees: the id *and* all three format switches, with the two the caller
    // did not ask for recorded as false rather than left out.
    const prefsAfter = ok('export-prefs after a save', 'export-prefs', w)
    check(
      'export-prefs reads back what --save-export-prefs wrote',
      prefsAfter.json?.prefs?.bitwaveAccountId === 'acct' &&
        prefsAfter.json?.prefs?.isExportBitwave === true &&
        prefsAfter.json?.prefs?.isExportCsv === false &&
        prefsAfter.json?.prefs?.isExportQbo === false,
      JSON.stringify(prefsAfter.json?.prefs)
    )
    // The saved id is what the next call falls back to, which is the whole
    // point of writing it.
    ok(
      'bitwave reuses the saved account id',
      'get-transactions',
      w,
      '--export-format=bitwave',
      `--out=${path.join(exportDir, 'bw2.csv')}`
    )
    // `--save-export-prefs` writes for every format, not only inside the
    // bitwave branches. The bitwave call after it checks that the saved id
    // survived a write that did not mention one — it has no
    // `--bitwave-account` of its own, so it can only succeed from the
    // record. `mergeExportTxInfo` is what preserves it, by reading each
    // field as `patch.x ?? prev?.x`.
    ok(
      'csv and qbo preferences are saved',
      'get-transactions',
      w,
      '--export-format=csv,qbo',
      '--save-export-prefs',
      `--out=${path.join(exportDir, 'prefs')}`
    )
    ok(
      'saving csv preferences keeps the bitwave account id',
      'get-transactions',
      w,
      '--export-format=bitwave',
      `--out=${path.join(exportDir, 'bw3.csv')}`
    )
    fs.rmSync(exportDir, { recursive: true, force: true })
    // A tokenId is free-form caller input over REST, where in the GUI it
    // always comes from a real token. Unvalidated, each of these would
    // destructure an absent token inside core and answer 500 INTERNAL_ERROR
    // with no field name, outside every error list the routes declare.
    refuses(
      'get-transactions with an unknown tokenId',
      'TOKEN_NOT_FOUND',
      'get-transactions',
      w,
      '--token-id=notatoken'
    )
    refuses(
      'get-num-transactions with an unknown tokenId',
      'TOKEN_NOT_FOUND',
      'get-num-transactions',
      w,
      '--token-id=notatoken'
    )
    refuses(
      'get-addresses with an unknown tokenId',
      'TOKEN_NOT_FOUND',
      'get-addresses',
      w,
      '--token-id=notatoken'
    )
    refuses(
      'get-max-spendable with an unknown tokenId',
      'TOKEN_NOT_FOUND',
      'get-max-spendable',
      w,
      '--token-id=notatoken',
      '--to=bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4'
    )
    // ------------------------------------------------------------ rates
    //
    // The success path needs the live rates server, but every refusal here
    // happens before any fetch — the empty-body arm in the handler, and the
    // rest at the declaration. They matter more than their size: this is the
    // only route whose output is a spend amount, and an unparseable date
    // answered inside a 200 as `rate: 0` would be indistinguishable from a
    // rate the server could not supply.
    refuses(
      'rates-query with neither crypto nor fiat',
      'BAD_REQUEST',
      'rates-query'
    )
    refuses(
      'rates-query with an unparseable date',
      'BAD_REQUEST',
      'rates-query',
      `--crypto=${JSON.stringify([
        { pluginId: 'bitcoin', date: 'not-a-date' }
      ])}`
    )
    refuses(
      'rates-usd-to-native with an unparseable date',
      'BAD_REQUEST',
      'rates-usd-to-native',
      '--usd-amount=10',
      '--plugin-id=bitcoin',
      '--multiplier=100000000',
      '--date=not-a-date'
    )
    refuses(
      'rates-usd-to-native with a negative amount',
      'BAD_REQUEST',
      'rates-usd-to-native',
      '--usd-amount=-10',
      '--plugin-id=bitcoin',
      '--multiplier=100000000'
    )
    refuses(
      'rates-usd-to-native with a non-numeric multiplier',
      'BAD_REQUEST',
      'rates-usd-to-native',
      '--usd-amount=10',
      '--plugin-id=bitcoin',
      '--multiplier=abc'
    )

    // The swap quote needs real providers and funded wallets, but its
    // `nativeAmount` is validated at the declaration, which is the field that
    // reaches every swap plugin.
    refuses(
      'fetch-swap-quotes with an unknown fromTokenId',
      'TOKEN_NOT_FOUND',
      'fetch-swap-quotes',
      `--from-wallet-id=${walletId}`,
      `--to-wallet-id=${walletId}`,
      '--native-amount=1',
      '--from-token-id=notatoken'
    )
    refuses(
      'fetch-swap-quotes with an unknown toTokenId',
      'TOKEN_NOT_FOUND',
      'fetch-swap-quotes',
      `--from-wallet-id=${walletId}`,
      `--to-wallet-id=${walletId}`,
      '--native-amount=1',
      '--to-token-id=notatoken'
    )
    refuses(
      'fetch-swap-quotes with a fractional native amount',
      'BAD_REQUEST',
      'fetch-swap-quotes',
      `--from-wallet-id=${walletId}`,
      `--to-wallet-id=${walletId}`,
      '--native-amount=1.5'
    )

    ok(
      'encode-uri',
      'encode-uri',
      w,
      '--public-address=bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4'
    )
    ok(
      'parse-uri',
      'parse-uri',
      w,
      '--uri=bitcoin:bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4?amount=0.001'
    )

    // An empty wallet cannot fund a spend, and saying so is the correct
    // answer — it proves the spend path runs, not just that it errors.
    refuses(
      'make-spend on an empty wallet',
      'INSUFFICIENT_FUNDS',
      'make-spend',
      w,
      '--to=bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
      '--native-amount=100000'
    )

    // A caller-supplied `spendInfo` is free-form input over REST, and core
    // silently drops a target with no `publicAddress`, so unchecked, the
    // first of these would sign and broadcast a *one-output* transaction and
    // answer 200. All three must be refused before the wallet's balance is
    // ever consulted, which is why an empty wallet answering BAD_REQUEST
    // rather than INSUFFICIENT_FUNDS is the assertion.
    // The amount in a URI is scaled by the asset the request spends, so
    // `parseUri` is told which one that is. This asserts the guard around
    // that does not refuse the ordinary case: a native-asset URI carrying an
    // amount must reach the balance check, so INSUFFICIENT_FUNDS rather than
    // BAD_REQUEST is the pass. (The mismatch arm needs a wallet with a
    // token, which the fake world has not got — it is covered by
    // `spendMemo.test.ts`'s sibling unit cases.)
    refuses(
      'make-spend from a native URI carrying an amount',
      'INSUFFICIENT_FUNDS',
      'make-spend',
      w,
      '--to=bitcoin:bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4?amount=0.0001'
    )

    refuses(
      'make-spend with a target missing publicAddress',
      'BAD_REQUEST',
      'make-spend',
      w,
      '--spend-info={"tokenId":null,"spendTargets":[{"publicAddress":"bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4","nativeAmount":"1"},{"nativeAmount":"2"}]}'
    )
    refuses(
      'make-spend with a misspelled publicAddress field',
      'BAD_REQUEST',
      'make-spend',
      w,
      '--spend-info={"tokenId":null,"spendTargets":[{"publicAdress":"bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4","nativeAmount":"1"}]}'
    )
    // Declared `asString`, these would reach biggystring, which throws a
    // plain `Error` that `toErrorBody` has no arm for, so a mistyped amount
    // would answer 500 on routes declaring 400. A fractional one is worse:
    // the UTXO plugin sums fees with biggystring but builds the output with
    // `parseInt`, so "1.5" would fund the fee math at 1.5 and pay out 1.
    for (const [label, amount] of [
      ['non-numeric', 'abc'],
      ['fractional', '1.5'],
      ['negative', '-1000']
    ]) {
      refuses(
        `make-spend with a ${label} native amount`,
        'BAD_REQUEST',
        'make-spend',
        w,
        '--to=bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
        `--native-amount=${amount}`
      )
    }
    refuses(
      'get-transactions with a non-numeric spam threshold',
      'BAD_REQUEST',
      'get-transactions',
      w,
      '--spam-threshold=abc'
    )
    refuses(
      'encode-uri with a fractional native amount',
      'BAD_REQUEST',
      'encode-uri',
      w,
      '--public-address=bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
      '--native-amount=0.5'
    )

    refuses(
      'spend with a target missing nativeAmount',
      'BAD_REQUEST',
      'spend',
      w,
      '--spend-info={"tokenId":null,"spendTargets":[{"publicAddress":"bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4"}]}'
    )

    // All three spend entries, because each needs the guard: core hands an
    // empty `spendTargets` to the plugin, which throws a plain `Error`, a
    // 500 on routes that declare BAD_REQUEST, for a one-flag mistake on a
    // documented command.
    for (const command of ['make-spend', 'spend', 'spend-max']) {
      refuses(`${command} with no destination`, 'BAD_REQUEST', command, w)
    }
    refuses(
      'get-max-spendable with no destination',
      'BAD_REQUEST',
      'get-max-spendable',
      w
    )

    // A URL that can never work is a BAD_REQUEST. A `NETWORK_ERROR` with
    // status 503 exits 6, which the published table presents as the
    // retryable class, so it would tell a script to retry for ever. A string
    // that is not a URL fails inside the plugin before any socket is opened,
    // which is why this one is safe offline.
    refuses(
      'get-payment-protocol-info with a URL that is not one',
      'BAD_REQUEST',
      'get-payment-protocol-info',
      w,
      '--payment-protocol-url=not-a-url'
    )

    // ------------------------------------------------- local / no server
    ok('currency-configs', 'currency-configs')
    ok('admin-hash-username', 'admin-hash-username', `--username=${USER}`)
    ok('create-wallet', 'create-wallet', '--type=wallet:bitcoin')
    ok(
      'create-currency-wallets',
      'create-currency-wallets',
      '--create-wallets=[{"walletType":"wallet:bitcoin","name":"Batch"}]'
    )
    // Partial success, which is what the route publishes: core's batch
    // resolves every type up front and throws for one it cannot find, so a
    // single bad entry would abandon the whole call and create nothing. The
    // route answers a type no plugin claims itself, before core, so the good
    // one is created and the bad one reports its own failure.
    const batch = ok(
      'create-currency-wallets with one bad entry',
      'create-currency-wallets',
      '--create-wallets=[{"walletType":"wallet:bitcoin","name":"Partial"},{"walletType":"wallet:bogusbogus"}]'
    )
    check(
      'a bad entry fails on its own without taking the batch down',
      Array.isArray(batch.json?.results) &&
        batch.json.results.length === 2 &&
        batch.json.results[0]?.ok === true &&
        batch.json.results[1]?.ok === false &&
        typeof batch.json.results[1]?.error === 'string',
      JSON.stringify(batch.json?.results)
    )
    ok('split', 'split', w, '--split-wallets=[]')
    // The caller mistake the route's own description sends them to
    // `list-splittable-wallet-types` to avoid.
    refuses(
      'split into a wallet type no plugin claims',
      'BAD_REQUEST',
      'split',
      w,
      '--split-wallets=[{"walletType":"wallet:bogusbogus"}]'
    )

    // ---------------------------------------------------- wallet sharing
    // Two accounts in one fake world: the lobby lives on the fake login
    // server, so both sides have to be talking to the same one. The CLI
    // persists a single session, so each command names the account it acts
    // as with `--session`.
    const sessionA: string = cli('account-info').json?.sessionId ?? ''
    const shareUser = `${USER}share`
    const madeB = ok(
      'create-account (share recipient)',
      'create-account',
      `--username=${shareUser}`,
      `--password=${PASS}`,
      `--pin=${PIN}`
    )
    const sessionB: string = madeB.json?.sessionId ?? ''
    const asA = `--session=${sessionA}`
    const asB = `--session=${sessionB}`

    // Flow 1: the recipient publishes a link, the sharer answers it.
    const request = ok(
      'request-wallet-share',
      asB,
      'request-wallet-share',
      '--display-name=Bob'
    )
    const requestLobby: string = request.json?.lobbyId ?? ''
    const requestShareId: string = request.json?.shareId ?? ''
    if (
      !/^https:\/\/deep\.edge\.app\/request-wallets\/[^?]+\?name=Bob$/.test(
        request.json?.uri ?? ''
      )
    ) {
      failures++
      console.error(
        `FAIL request-wallet-share uri — expected a deep.edge.app link naming Bob, got ${String(
          request.json?.uri
        )}`
      )
    } else {
      passes++
      console.log('OK   request-wallet-share uri names the asker')
    }

    ok(
      'approve-wallet-share',
      asA,
      'approve-wallet-share',
      requestLobby,
      `--wallets=[{"walletId":"${walletId}","mode":"viewOnly"}]`,
      '--display-name=Alice',
      '--counterparty-name=Bob'
    )
    let polled = ok(
      'poll-wallet-share',
      asB,
      'poll-wallet-share',
      requestShareId
    )
    for (let i = 0; i < 20 && polled.json?.state !== 'done'; i++) {
      spawnSync('sleep', ['1'])
      polled = cli(asB, 'poll-wallet-share', requestShareId)
    }
    if (polled.json?.state === 'done') {
      passes++
      console.log('OK   poll-wallet-share reached done')
    } else {
      failures++
      console.error(
        `FAIL poll-wallet-share — expected state done, got ${String(
          polled.json?.state
        )}`
      )
    }

    // The recipient learns who sent the wallets, and the wallet arrives
    // view-only with the exchange recorded against it:
    check(
      'poll-wallet-share names the sharer',
      polled.json?.counterpartyName === 'Alice',
      String(polled.json?.counterpartyName)
    )
    const sharedWallet =
      cli(asB, 'wallet-info', `--wallet-id=${walletId}`).json ?? {}
    check(
      'shared wallet is viewOnly',
      sharedWallet.viewOnly === true && sharedWallet.canSign === false,
      `viewOnly=${String(sharedWallet.viewOnly)} canSign=${String(
        sharedWallet.canSign
      )}`
    )
    const sharedFrom = sharedWallet.sharingState?.sharedFrom ?? []
    check(
      'recipient recorded who shared it',
      sharedFrom.length === 1 &&
        sharedFrom[0].name === 'Alice' &&
        sharedFrom[0].shareType === 'viewOnly' &&
        !Number.isNaN(Date.parse(String(sharedFrom[0].sharingDate))),
      JSON.stringify({ sharedFrom, sharingState: sharedWallet.sharingState })
    )
    const sharerWallet =
      cli(asA, 'wallet-info', `--wallet-id=${walletId}`).json ?? {}
    const sharedWith = sharerWallet.sharingState?.sharedWith ?? []
    check(
      'sharer recorded who received it',
      sharedWith.length === 1 &&
        sharedWith[0].name === 'Bob' &&
        sharedWith[0].shareType === 'viewOnly',
      JSON.stringify(sharedWith)
    )
    check(
      'sharer wallet is not viewOnly',
      sharerWallet.viewOnly === false && sharerWallet.canSign === true,
      JSON.stringify({
        viewOnly: sharerWallet.viewOnly,
        canSign: sharerWallet.canSign,
        id: sharerWallet.walletId,
        name: sharerWallet.name
      })
    )

    // Flow 2: the sharer publishes a link, the recipient answers it. This is
    // the two-lobby handshake, so it proves the second lobby round trips.
    const offer = ok(
      'offer-wallet-share',
      asA,
      'offer-wallet-share',
      `--wallets=[{"walletId":"${walletId}","mode":"spend"}]`,
      '--display-name=Alice'
    )
    check(
      'offer-wallet-share uri names the offerer',
      /^https:\/\/deep\.edge\.app\/share-wallets\/[^?]+\?name=Alice$/.test(
        offer.json?.uri ?? ''
      ),
      String(offer.json?.uri)
    )
    ok(
      'accept-wallet-share',
      asB,
      'accept-wallet-share',
      offer.json?.lobbyId ?? '',
      '--display-name=Bob',
      '--counterparty-name=Alice'
    )

    // The spend share upgrades the wallet the recipient held view-only:
    let upgraded = cli(asB, 'wallet-info', `--wallet-id=${walletId}`).json ?? {}
    for (let i = 0; i < 20 && upgraded.viewOnly !== false; i++) {
      spawnSync('sleep', ['1'])
      upgraded = cli(asB, 'wallet-info', `--wallet-id=${walletId}`).json ?? {}
    }
    check(
      'spend share upgrades a viewOnly wallet',
      upgraded.viewOnly === false && upgraded.canSign === true,
      `viewOnly=${String(upgraded.viewOnly)}`
    )
    check(
      'the second share earns its own audit entry',
      (upgraded.sharingState?.sharedFrom ?? []).length === 2,
      JSON.stringify(upgraded.sharingState?.sharedFrom)
    )

    // A request for one type of wallet marks its link, which does not name the
    // type, since that travels encrypted.
    const typed = ok(
      'request-wallet-share (one type)',
      asB,
      'request-wallet-share',
      '--display-name=Bob',
      '--wallet-type=secrets-vault'
    )
    check(
      'a typed request marks its link, without the type',
      /^https:\/\/deep\.edge\.app\/request-wallets\/[^?]+\?name=Bob&details=1$/.test(
        typed.json?.uri ?? ''
      ) && typed.json?.state === 'pending',
      String(typed.json?.uri)
    )
    ok(
      'cancel-wallet-share (one type)',
      asB,
      'cancel-wallet-share',
      typed.json?.shareId ?? ''
    )

    // Cancelling closes a lobby that was published by mistake.
    const doomed = ok(
      'request-wallet-share (to cancel)',
      asB,
      'request-wallet-share'
    )
    check(
      'a nameless request publishes a bare link',
      /^https:\/\/deep\.edge\.app\/request-wallets\/[^?]+$/.test(
        doomed.json?.uri ?? ''
      ),
      String(doomed.json?.uri)
    )
    ok(
      'cancel-wallet-share',
      asB,
      'cancel-wallet-share',
      doomed.json?.shareId ?? ''
    )

    // Nobody can answer it any more, and the sharer keeps no record of trying:
    const historyBefore = JSON.stringify(cli(asA, 'wallet-info', w).json)
    const late = cli(
      asA,
      'approve-wallet-share',
      doomed.json?.lobbyId ?? '',
      `--wallets=[{"walletId":"${walletId}","mode":"viewOnly"}]`,
      '--counterparty-name=Late'
    )
    check(
      'approving a cancelled request is refused',
      late.status !== 0 &&
        String(late.json?.error?.message).includes('no longer open'),
      late.out.slice(0, 200)
    )
    check(
      'a refused share leaves no history',
      JSON.stringify(cli(asA, 'wallet-info', w).json) === historyBefore
    )

    // The login server drops replies past 64 KiB, so core refuses them first:
    const tooMany = JSON.stringify(
      Array.from({ length: 400 }, () => ({ walletId, mode: 'spend' }))
    )
    const oversized = cli(asA, 'offer-wallet-share', `--wallets=${tooMany}`)
    check(
      'a share too large for the login server is refused',
      oversized.status !== 0 &&
        String(oversized.json?.error?.message).includes(
          'Too many wallets to share at once'
        ),
      oversized.out.slice(0, 200)
    )

    // Creating the recipient persisted its session. Everything after this
    // acts on the sharer's wallet, so put that session back.
    ok(
      'login-with-password (back as the sharer)',
      'login-with-password',
      `--username=${USER}`,
      '--password=Zq7WmT4rNs2xVb9d'
    )
    ok('resync-blockchain', 'resync-blockchain', w)
    // No transaction exists to annotate, and saying so proves the path runs.
    refusesInternal(
      'save-tx-metadata for an unknown txid',
      'missing tx',
      'save-tx-metadata',
      w,
      '--txid=deadbeef',
      '--token-id=null',
      '--metadata={"name":"x"}'
    )
    refusesInternal(
      'save-tx-action for an unknown txid',
      'missing tx',
      'save-tx-action',
      w,
      '--txid=deadbeef',
      '--token-id=null',
      // A complete `EdgeTxActionSwap`. `{"actionType":"swap"}` alone is
      // refused for the missing `swapInfo` before it can be written into the
      // synced transaction file.
      `--saved-action=${JSON.stringify({
        actionType: 'swap',
        swapInfo: {
          pluginId: 'fakeswap',
          displayName: 'Fake Swap',
          supportEmail: 'support@example.com'
        },
        fromAsset: { pluginId: 'bitcoin', tokenId: null },
        toAsset: { pluginId: 'bitcoin', tokenId: null },
        payoutAddress: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
        payoutWalletId: w
      })}`
    )
    refuses(
      'save-tx-action with an incomplete savedAction',
      'BAD_REQUEST',
      'save-tx-action',
      w,
      '--txid=deadbeef',
      '--saved-action={"actionType":"swap"}'
    )
    // `actionType` is dispatched through a plain object literal, so these two
    // names would resolve `Object.prototype.toString` and `Object` rather
    // than missing, skip the "unknown actionType" guard, and return a
    // string, or the unvalidated body, as an `EdgeTxAction`.
    for (const actionType of ['toString', 'constructor']) {
      refuses(
        `save-tx-action with actionType "${actionType}"`,
        'BAD_REQUEST',
        'save-tx-action',
        w,
        '--txid=deadbeef',
        `--saved-action={"actionType":"${actionType}"}`
      )
    }
    // Core treats an unknown wallet id as new and writes a state file for it
    // without error, so unrefused these would answer 204 while changing
    // nothing and leave a bogus record to sync to every device.
    // Flags the published usage advertises, each the route's own field, so
    // the parser accepts it; `docs:api:verify` fails on a published flag a
    // parser rejects.
    ok(
      'change-wallet-states with the whole walletStates map',
      'change-wallet-states',
      `--wallet-states=${JSON.stringify({ [walletId]: { hidden: false } })}`
    )
    refuses(
      'change-wallet-states with both --wallet-states and --wallet-id',
      'USAGE',
      'change-wallet-states',
      '--wallet-states={}',
      w,
      '--archived=true'
    )
    // The per-wallet flags without `--wallet-id` are refused, rather than
    // applied as the map and silently ignored with no diagnostic.
    refuses(
      'change-wallet-states with --wallet-states and a per-wallet flag',
      'USAGE',
      'change-wallet-states',
      `--wallet-states=${JSON.stringify({ [walletId]: { hidden: false } })}`,
      '--archived=true'
    )
    refuses(
      'change-wallet-states with malformed --wallet-states',
      'USAGE',
      'change-wallet-states',
      '--wallet-states={bad'
    )

    refuses(
      'change-wallet-states with an unknown wallet id',
      'WALLET_NOT_FOUND',
      'change-wallet-states',
      '--wallet-id=nosuchwalletid',
      '--archived=true'
    )

    refuses(
      'save-tx-metadata with a non-object metadata',
      'BAD_REQUEST',
      'save-tx-metadata',
      w,
      '--txid=deadbeef',
      '--metadata=[]'
    )

    // Published contracts the routes state, which they enforce.
    refuses(
      'change-recovery with more questions than answers',
      'BAD_REQUEST',
      'change-recovery',
      '--question=first',
      '--question=second',
      '--answer=only-one'
    )
    // The empty case is unreachable from the CLI — the parser requires
    // `--question` — so the route's guard is there for a raw REST caller.

    // ------------------------------------------------------ login server
    ok('fetch-login-messages', 'fetch-login-messages')
    notInFakeWorld('fetch-challenge', 'Unknown API endpoint', 'fetch-challenge')
    ok(
      'change-username',
      'change-username',
      `--username=${USER}b`,
      '--password=Zq7WmT4rNs2xVb9d'
    )
    // 2FA was disabled above, so refusing is the correct answer.
    refusesInternal(
      'cancel-otp-reset with 2FA off',
      'not enabled',
      'cancel-otp-reset'
    )

    // ------------------------------------------------- object handles
    const pending = ok('request-edge-login', 'request-edge-login', '--no-wait')
    const pendingId: string = pending.json?.pendingId ?? ''
    const lobbyId: string = pending.json?.lobbyId ?? ''
    ok('poll-edge-login', 'poll-edge-login', pendingId)
    // A pending edge login belongs to no session — there is no session until
    // the login completes — so it is reachable through the un-scoped
    // `poll-edge-login` and `cancel-request` above and below, and *not*
    // through the account-scoped object routes. Skipping the ownership
    // comparison for an owner-less handle would let any logged-in session
    // read another's pending login out of `object-get` and cancel it through
    // `object-delete`.
    refuses(
      'object-get on a handle that belongs to no session',
      'OBJECT_SESSION_MISMATCH',
      'object-get',
      pendingId
    )
    ok('fetch-lobby', 'fetch-lobby', lobbyId)
    ok('approve-login-request', 'approve-login-request', lobbyId)
    ok('cancel-request', 'cancel-request', pendingId)

    // `--show-qr` prints the JSON first and then, on the same stdout, the QR
    // code of its `uri`.
    {
      const shown = spawnSync(
        'node',
        [...CLI, ...BASE, 'request-edge-login', '--no-wait', '--show-qr'],
        {
          encoding: 'utf8',
          env: { ...process.env, EDGE_CLI_CHECK_RESPONSES: 'strict' }
        }
      )
      const uri = String(parseLeadingJson(shown.stdout)?.uri ?? '')
      const qr = renderTerminalQr(uri).lines.join('\n') + '\n'
      check(
        'request-edge-login --show-qr prints the JSON first',
        shown.status === 0 && uri.startsWith('edge://edge/'),
        shown.stdout.slice(0, 160)
      )
      check(
        'request-edge-login --show-qr then draws the uri as a QR code',
        uri !== '' && shown.stdout.endsWith(qr),
        shown.stdout.replace(/\s+/g, ' ').slice(-160)
      )
    }

    // ------------------------------------------------------------ admin
    // Seconds, converted to the milliseconds core takes, with a floor: zero
    // would poll Edge's production login server as fast as it would answer.
    ok(
      'admin-make-lobby with a period',
      'admin-make-lobby',
      '--period-seconds=30'
    )
    refuses(
      'admin-make-lobby with a zero period',
      'BAD_REQUEST',
      'admin-make-lobby',
      '--period-seconds=0'
    )
    // And a ceiling, because `setTimeout` keeps its delay in a 32-bit signed
    // int: a period above that clamps to 1 ms after a warning, so "poll once
    // a month" would become the fastest poll the loop could make.
    refuses(
      'admin-make-lobby with a period past the 32-bit timer ceiling',
      'BAD_REQUEST',
      'admin-make-lobby',
      '--period-seconds=2592000'
    )
    const lobby = ok('admin-make-lobby', 'admin-make-lobby')
    const handle: string = lobby.json?.objectId ?? ''
    ok(
      'admin-fetch-lobby-request',
      'admin-fetch-lobby-request',
      lobby.json?.lobbyId ?? ''
    )
    // An admin lobby is created empty, so it has no `loginRequest` — which
    // makes this the one offline way to reach `NO_LOGIN_REQUEST`, a published
    // code.
    refuses(
      'approve-login-request on a lobby with no request',
      'NO_LOGIN_REQUEST',
      'approve-login-request',
      lobby.json?.lobbyId ?? ''
    )
    // A caller's typo in a base58 key is bad argv, not an engine fault, so it
    // answers the `BAD_REQUEST` each of these routes declares.
    refuses(
      'admin-sync-repo with a non-base58 sync key',
      'BAD_REQUEST',
      'admin-sync-repo',
      'abc0OIl'
    )
    refuses(
      'admin-repo-get with a non-base58 data key',
      'BAD_REQUEST',
      'admin-repo-get',
      '11111111111111111111',
      '--data-key=not!base58',
      '--path=Keys/x.json'
    )
    // Base64 as well, because `get-raw-private-key`, the only command that
    // produces these two values, emits them base64, and the group has to be
    // drivable from the CLI's own output. An unwritten repo lists empty,
    // which is the same answer the base58 case above it gets; the point is
    // that the key was *read* rather than refused as bad argv.
    ok(
      'admin-repo-list with a base64 key',
      'admin-repo-list',
      'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=',
      '--data-key=BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc='
    )

    ok('admin-lobby-handle-delete', 'admin-lobby-handle-delete', handle)

    // ------------------------------------------------- refusals that prove
    // the path runs even though the fake world cannot fund a wallet
    ok(
      'get-max-spendable',
      'get-max-spendable',
      w,
      '--to=bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4'
    )
    refuses(
      'sign-tx with an unknown handle',
      'OBJECT_NOT_FOUND',
      'sign-tx',
      'tx_nosuchhandle'
    )
    refuses(
      'broadcast-tx with an unknown handle',
      'OBJECT_NOT_FOUND',
      'broadcast-tx',
      'tx_nosuchhandle'
    )
    refuses(
      'save-tx with an unknown handle',
      'OBJECT_NOT_FOUND',
      'save-tx',
      'tx_nosuchhandle'
    )
    refuses(
      'object-delete with an unknown handle',
      'OBJECT_NOT_FOUND',
      'object-delete',
      'tx_nosuchhandle'
    )
    refuses(
      'swap-quote-get with an unknown handle',
      'OBJECT_NOT_FOUND',
      'swap-quote-get',
      'swap_nosuchhandle'
    )

    // --------------------------------------------------- signing / admin
    const addr = ok(
      'get-addresses for signing',
      'get-addresses',
      w,
      '--token-id=null'
    )
    const publicAddress: string = addr.json?.addresses?.[0]?.publicAddress ?? ''
    ok(
      'sign-bytes',
      'sign-bytes',
      w,
      '--bytes=aGVsbG8=',
      `--other-params={"publicAddress":"${publicAddress}"}`
    )
    ok(
      'admin-auth-request',
      'admin-auth-request',
      '--method=POST',
      '--path=/v2/messages',
      '--body={"loginIds":[]}'
    )

    // These need state the fake world cannot produce, so the refusal is what
    // proves the route runs at all.
    // Core accepts any voucher id without complaint, so the engine refuses
    // an id `pendingVouchers` does not hold rather than forwarding it: a
    // voucher is a pending login the login server *approves on a timer*
    // unless it is rejected, so answering `ok` for an arbitrary string would
    // tell the caller an unrecognised device had been denied while that
    // device's login went on to succeed.
    refuses(
      'approve-voucher with no such voucher',
      'NOT_FOUND',
      'approve-voucher',
      '--voucher-id=nosuchvoucher'
    )
    refuses(
      'reject-voucher with no such voucher',
      'NOT_FOUND',
      'reject-voucher',
      '--voucher-id=nosuchvoucher'
    )
    refuses(
      'request-otp-reset with a bad token',
      'PASSWORD_ERROR',
      'request-otp-reset',
      `--username=${USER}b`,
      '--otp-reset-token=nosuchtoken'
    )
    refuses(
      'admin-repo-get on a repo with no such file',
      'NOT_FOUND',
      'admin-repo-get',
      '11111111111111111111',
      '--data-key=11111111111111111111',
      '--path=x'
    )
    // Succeeds with an empty listing: a repo nobody has written to is not
    // an error to list.
    ok(
      'admin-repo-list on an unwritten repo is empty',
      'admin-repo-list',
      '11111111111111111111',
      '--data-key=11111111111111111111'
    )
    refuses(
      'admin-repo-set with a bad key',
      'INTERNAL_ERROR',
      'admin-repo-set',
      '11111111111111111111',
      '--data-key=11111111111111111111',
      '--path=x',
      '--text=y'
    )
    // Also succeeds: deleting a path that is not there is a no-op, which is
    // what disklet's `delete` does.
    ok(
      'admin-repo-delete of an absent path is a no-op',
      'admin-repo-delete',
      '11111111111111111111',
      '--data-key=11111111111111111111',
      '--path=x'
    )
    refuses(
      'admin-sync-repo with a bad key',
      'INTERNAL_ERROR',
      'admin-sync-repo',
      '11111111111111111111'
    )
    // A real compressed secp256k1 point, base64: 33 bytes, leading `0x03`.
    // Public by definition — it is the key a lobby publishes so the other
    // party can encrypt to it — and fixed rather than generated so the case
    // tests the same bytes every run.
    const LOBBY_PUBLIC_KEY_BASE64 =
      'A5TtBTRQirwe15Yjdeq2xShERYJSy9fmo+iCXjy7swpi'
    // `{}` is a `400` from the declaration, not a `500` from inside core:
    // core encrypts the reply *before* it fetches the lobby, so a missing key
    // would throw from `secp256k1.keyFromPublic`.
    refuses(
      'admin-send-lobby-reply without a lobby public key',
      'BAD_REQUEST',
      'admin-send-lobby-reply',
      'nosuchlobby',
      '--lobby-request={}'
    )
    // And a well-formed request gets *past* the declaration and all the way
    // to the login server, which the fake world answers for an unknown lobby
    // with `USERNAME_ERROR`. That is the assertion worth having: core
    // encrypts the reply *before* it fetches the lobby, so reaching the
    // server at all is proof that `encryptLobbyReply` →
    // `secp256k1.keyFromPublic` accepted the key. The key is 33 bytes of
    // compressed secp256k1 point, base64, exactly as
    // `admin-fetch-lobby-request` publishes it.
    refuses(
      'admin-send-lobby-reply reaches the server with a usable key',
      'USERNAME_ERROR',
      'admin-send-lobby-reply',
      'nosuchlobby',
      `--lobby-request=${JSON.stringify({
        publicKey: LOBBY_PUBLIC_KEY_BASE64,
        timeout: 600
      })}`
    )
    refuses(
      'spend with save but no broadcast',
      'BAD_REQUEST',
      'spend',
      w,
      '--to=bc1qnotarealaddressatall',
      '--native-amount=1000',
      '--broadcast=false',
      '--save=true'
    )
    refuses(
      'spend on an empty wallet',
      'INSUFFICIENT_FUNDS',
      'spend',
      w,
      '--to=bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
      '--native-amount=100000'
    )
    refuses(
      'spend-max on an empty wallet',
      'INSUFFICIENT_FUNDS',
      'spend-max',
      w,
      '--to=bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4'
    )
    refuses(
      'sweep-private-keys with no funds',
      'INTERNAL_ERROR',
      'sweep-private-keys',
      w,
      '--spend-info={"tokenId":null,"privateKeys":["x"]}'
    )
    refuses(
      'accelerate an unknown transaction',
      'OBJECT_NOT_FOUND',
      'accelerate',
      w,
      '--object-id=tx_nosuchhandle'
    )

    // Rates, swap quotes and payment requests reach third-party APIs over the
    // real internet, which the fake world does not intercept. They belong to
    // `npm run test:cli:network`, not to a hook that must work offline.
    refuses(
      'approve-swap-quote with an unknown handle',
      'OBJECT_NOT_FOUND',
      'approve-swap-quote',
      'swap_nosuchhandle'
    )
    refuses(
      'close-swap-quote with an unknown handle',
      'OBJECT_NOT_FOUND',
      'close-swap-quote',
      'swap_nosuchhandle'
    )

    // ------------------------------------------------------------- login
    ok('logout', 'logout')
    ok(
      'login-with-password',
      'login-with-password',
      `--username=${USER}b`,
      '--password=Zq7WmT4rNs2xVb9d'
    )
    ok('username-available', 'username-available', `--username=${USER}nobody`)
    // Core refuses while the account is open, which is the interesting half
    // of the contract; forgetting it for real would end the session the rest
    // of this suite still needs.
    refusesInternal(
      'forget-account while logged in',
      'Cannot remove logged-in user',
      'forget-account',
      `--root-login-id=${USER}b`
    )

    // Last, because it leaves the account with no password to log in with.
    ok('delete-password', 'delete-password')

    // ---------------------------------------------------------- teardown
    // The fake login server implements no /api/v2/login/delete.
    notInFakeWorld(
      'delete-remote-account',
      'Unknown API endpoint',
      'delete-remote-account',
      '--yes'
    )
    ok('engine-stop', 'engine-stop')
  } finally {
    cli('engine-stop')
    // A clean stop must leave nothing behind in `~/.edge-cli/run`. Every run
    // of this suite uses a fresh data directory and therefore a fresh profile
    // hash, so a leak here is permanent — and each leaked directory may
    // still hold a `session.json`, which is a bearer token.
    if (runProfileDir != null) {
      // `engine-stop` answers *before* the teardown finishes — it has to, or
      // the caller would wait out the drain — so the directory goes away a
      // moment later. Poll rather than assert immediately, or this check
      // fails on whichever run the shutdown happens to be slowest.
      const deadline = Date.now() + 10_000
      while (fs.existsSync(runProfileDir) && Date.now() < deadline) {
        spawnSync('sleep', ['0.1'])
      }
      if (!fs.existsSync(runProfileDir)) {
        passes++
        console.log('OK   engine-stop leaves no profile directory behind')
      } else {
        failures++
        console.error(
          `FAIL engine-stop leaves no profile directory behind — ${runProfileDir} still holds ${fs
            .readdirSync(runProfileDir)
            .join(', ')}`
        )
      }
    }
    fs.rmSync(DIR, { recursive: true, force: true })
  }

  checkPromptSession()
  checkNamedSession()
  checkPromptExitCode()
  checkEngineUnavailable()

  console.log(`\ntestCliFake: ${passes} passed, ${failures} failed`)
  if (failures > 0) process.exit(1)
}

main()
