'use strict'
/**
 * A stand-in for the CLI, for the unit tests of the suite's own parts: it
 * keeps "the servers" in a `state` directory beside itself, and talks to
 * `edgeEngine.js` only by starting and stopping it.
 *
 * `state/faults.json` maps a command to what goes wrong with it:
 * `{ code, exit, reason }` refuses it, `hang` never answers, `signal` ends the
 * client by that signal, and `waits` answers once there is a `state/go`, or
 * after a minute.
 */
const { spawn } = require('child_process')
const fs = require('fs')
const path = require('path')

const STATE = path.join(__dirname, 'state')
const HOME = process.env.HOME
const RUN = path.join(HOME, '.edge-cli/run/profile')
const SESSION = path.join(HOME, 'session')

const readJson = (file, otherwise) =>
  fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : otherwise
const faults = readJson(path.join(STATE, 'faults.json'), {})
const accountFile = id => path.join(STATE, `account-${id}`)

function refuse(code, exit, reason) {
  console.error(
    JSON.stringify(
      { error: { code, message: 'refused', status: 400, details: { reason } } },
      null,
      2
    )
  )
  process.exit(exit)
}

function enginePid() {
  const pid = readJson(path.join(RUN, 'engine.json'), {}).pid
  try {
    process.kill(pid, 0)
    return pid
  } catch {}
}

const sleep = async ms => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

async function startEngine(data, noSpawn) {
  if (enginePid() != null) return
  if (noSpawn) refuse('ENGINE_UNAVAILABLE', 7)
  spawn(
    process.execPath,
    [path.join(__dirname, 'edgeEngine.js'), '--stack=p01', '-d', data],
    { detached: true, stdio: 'ignore' }
  ).unref()
  while (!fs.existsSync(path.join(RUN, 'engine.sock'))) await sleep(20)
}

async function main() {
  const argv = process.argv.slice(2)
  const globals = []
  while (argv[0]?.startsWith('-')) {
    const flag = argv.shift()
    globals.push(flag)
    if (flag === '-d' || flag === '--stack') globals.push(argv.shift())
  }
  const data = globals[globals.indexOf('-d') + 1]
  if (argv.length === 0) {
    const line = fs.readFileSync(0, 'utf8').trim()
    argv.push(...JSON.parse(`[${line.replace(/" "/g, '","')}]`))
  }
  const [command, ...args] = argv
  const flag = name =>
    args.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3)
  fs.appendFileSync(path.join(STATE, 'calls.log'), `${command}\n`)

  if (command !== 'help') {
    await startEngine(data, globals.includes('--no-spawn'))
  }
  const fault = faults[command] ?? {}
  if (fault.code != null) refuse(fault.code, fault.exit, fault.reason)
  if (fault.signal != null) process.kill(process.pid, fault.signal)
  if (fault.hang || fault.signal != null) await sleep(600000)

  const mayGo = () =>
    !fs.existsSync(STATE) || fs.existsSync(path.join(STATE, 'go'))
  const limit = Date.now() + 60000
  while (fault.waits && !mayGo() && Date.now() < limit) await sleep(20)

  const signIn = id => {
    if (!fs.existsSync(accountFile(id))) refuse('USERNAME_ERROR', 5)
    fs.writeFileSync(SESSION, id)
    return { sessionId: `sess_${id}`, rootLoginId: id }
  }
  const session = () => {
    if (!fs.existsSync(SESSION)) refuse('USAGE', 2)
    return fs.readFileSync(SESSION, 'utf8')
  }
  const env = process.env
  const answers = {
    'show-call': () => ({ args, globals, env, cwd: process.cwd() }),
    'say-key': () => ({ loginKey: 'key-that-the-cli-printed' }),
    'username-available': () => ({
      username: flag('username'),
      available: !fs.existsSync(accountFile(flag('username')))
    }),
    'create-account': () => {
      const id = flag('username')
      const { EDGE_CLI_NEW_PASSWORD: password } = env
      fs.writeFileSync(accountFile(id), JSON.stringify({ password }))
      return signIn(id)
    },
    'login-with-password': () => {
      const id = flag('username')
      if (readJson(accountFile(id), {}).password !== env.EDGE_CLI_PASSWORD) {
        refuse('PASSWORD_ERROR', 3)
      }
      return signIn(id)
    },
    'all-keys': () => ({ allKeys: [{ id: `repo-of-${session()}` }] }),
    // 32 bytes each, in base64, as the core's are:
    'get-raw-private-key': () => ({
      dataKey: Buffer.alloc(32, 1).toString('base64'),
      syncKey: Buffer.alloc(32, 2).toString('base64')
    }),
    'account-info': () => ({ rootLoginId: session() }),
    'delete-remote-account': () => {
      fs.unlinkSync(accountFile(session()))
      fs.unlinkSync(SESSION)
      return { ok: true }
    },
    'engine-stop': () => {
      process.kill(enginePid(), 'SIGTERM')
      return { ok: true }
    }
  }
  const answer = (answers[command] ?? (() => ({ ok: true })))()
  console.log(JSON.stringify(answer, null, 2))
}

main()
