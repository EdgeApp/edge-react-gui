'use strict'
/**
 * A stand-in for the engine: a run file, a socket and a log.
 *
 * `state/engine.json` may set `stubborn`, to ignore SIGTERM; `dies`, to exit
 * at once, or to end by the signal it names; `log`, a line for its log; and
 * `startup`, one for its startup log, which a stop moves as the real one does.
 */
const fs = require('fs')
const net = require('net')
const path = require('path')

const settings = path.join(__dirname, 'state/engine.json')
const { stubborn, dies, log, startup } = fs.existsSync(settings)
  ? JSON.parse(fs.readFileSync(settings, 'utf8'))
  : {}
if (typeof dies === 'string') process.kill(process.pid, dies)
else if (dies) process.exit(1)

const HOME = path.join(process.env.HOME, '.edge-cli')
const RUN = path.join(HOME, 'run/profile')
const RUN_FILE = path.join(RUN, 'engine.json')
const SOCKET = path.join(RUN, 'engine.sock')
const STARTUP_LOG = path.join(RUN, 'engine-startup.log')

fs.mkdirSync(RUN, { recursive: true })
fs.mkdirSync(path.join(HOME, 'logs'), { recursive: true })
fs.appendFileSync(
  path.join(HOME, 'logs/engine-profile.log'),
  `${log ?? 'started'}\n`
)
if (startup != null) fs.writeFileSync(STARTUP_LOG, `${startup}\n`)
fs.rmSync(SOCKET, { force: true })
fs.writeFileSync(
  RUN_FILE,
  JSON.stringify({ pid: process.pid, socketPath: SOCKET })
)
net.createServer(socket => socket.end()).listen(SOCKET)

process.on('SIGTERM', () => {
  if (stubborn) return
  fs.rmSync(SOCKET, { force: true })
  fs.rmSync(RUN_FILE, { force: true })
  if (startup != null) {
    fs.renameSync(
      STARTUP_LOG,
      path.join(HOME, 'logs/engine-profile-startup.log')
    )
  }
  process.exit(0)
})
