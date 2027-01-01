// A fake bench for the runner's own end-to-end check: a fake Mason (the builds server's builds and runs, and a
// devices target with one iPhone and one Android phone), a fake control
// server and a fake testing bucket, on local ports (PORTS when started by
// hand, ports the OS assigns when a test starts it), and the files a run
// reads, so `npm run e2e -- run` drives the real runner against them:
//
//   node -r sucrase/register e2e/runner/test/fakeBench.ts --out <dir>
//     [--fail listing-outage|step-outage|exclude-ios] [--pin-into <gui checkout>]
//     [--checkout <gui checkout>]
//
// It writes, then waits until killed:
//
//   <dir>/config.json   the settings: apps, runs, builds and stacks under
//                       <dir>; no key and no server (local.json holds none)
//   <dir>/servers.env   the runner environment for the fake: MASON_URL,
//                       MASON_PIN, MASON_API_KEY (the fake's work key) and
//                       MASON_SECRETS_KEY (its tester key), for
//                       `set -a; . <dir>/servers.env`. The fake's
//                       fixture-project holds the testing secrets (no real key is
//                       read or sent). TESTING_SPACE's endpoint is a real
//                       region's, so the fake bucket is reached only by a
//                       caller that passes `s3For` (the tests do)
//   <dir>/stack.json    a stack handle file for `--stack`, its control URL
//                       the fake control server
//   <dir>/pins/         the pin file of the one pinned golden image the
//                       bucket holds (the tour's `settings-scrolled` on
//                       `ios-phone` with iOS 26, as the fake iPhone reports;
//                       the hello world has no golden). The GUI checkout carries
//                       its own pins; `--pin-into` copies these into a
//                       checkout (a scratch copy) that has none, since a
//                       pin must name the image's own hash.
//
// With `--checkout`, the GUI checkout's repository is cloned bare into
// `<dir>/remotes/edge-react-gui.git`, with its HEAD as the branch
// `fake-bench`, and the settings' `moduleRemotes` and `cacheDir` (under
// <dir>) point the module cache there, so `run --with
// edge-react-gui=fake-bench` resolves the composition with no network. Its
// checkout is only read.
//
// The fake builds server lists no build at first: the run requests one, which
// finishes at its first poll and publishes builds for whatever branch and
// commit the run resolved. `--fail` scripts its failure cases:
//
//   listing-outage  `GET devices` answers PEER_UNAVAILABLE for 10 s
//   step-outage     `tapOn` answers PEER_UNAVAILABLE for 10 s
//   exclude-ios     the settings exclude the iPhone
//
// A test helper under e2e/runner/test/, outside c8's count.

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, join, relative } from 'node:path'

import { type SpacesClient, spacesClient } from '../spaces'
import { fakeMason, PNG, TEST_TESTER_KEY } from './fakeMason'

/** The fixed ports of a bench started by hand. */
export const PORTS = { mason: 47_300, control: 47_301, bucket: 47_302 }
/** Port 0 for each server: the OS assigns a free port, so benches can run at once. */
const ANY_PORTS: typeof PORTS = { mason: 0, control: 0, bucket: 0 }
export const IPHONE = 'iphone-1@bench'
export const PIXEL = 'pixel-1@bench'
const CONTROL_TOKEN = 'fake-control-token-0001'
const STACK_NAME = 'p01'
const HOST = (service: string): string =>
  `https://${service}.${STACK_NAME}.stack.example.test`

/** The golden key of the one pinned image: the tour's Settings on an iPhone. */
export const PINNED = [
  'platform/devices/tour#tour/settings-scrolled-ios-phone-iPhone15-10x40-ios26'
]

const readBody = async (req: IncomingMessage): Promise<Buffer> => {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks)
}

/** Listens on 127.0.0.1 and returns the bound port: with port 0, the one the OS chose. */
export const listen = async (server: Server, port = 0): Promise<number> => {
  await new Promise<void>(resolve => {
    server.listen(port, '127.0.0.1', resolve)
  })
  return (server.address() as AddressInfo).port
}

/** The fake control server: health, restore, the access log, and the rest answered empty. */
export function controlServer(
  stackName = STACK_NAME,
  token = CONTROL_TOKEN
): Server {
  return createServer((req, res) => {
    readBody(req).then(
      () => {
        if (req.headers.authorization !== `Bearer ${token}`) {
          res.writeHead(401)
          res.end('{"error":"no token"}')
          return
        }
        const path = (req.url ?? '/').split('?')[0]
        const answer =
          path === '/health'
            ? { active: true, units: {} }
            : path === '/world/restore'
            ? { restored: {} }
            : path === '/server-log'
            ? {
                from: 0,
                to: 1,
                text: ['login', 'info', 'sync']
                  .map(
                    service =>
                      `{"request":{"host":"${service}.${stackName}.stack.example.test"}}`
                  )
                  .join('\n')
              }
            : path === '/couch/find'
            ? { docs: [] }
            : {}
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify(answer))
      },
      () => undefined
    )
  })
}

/** The fake testing bucket: path-style S3 reads, writes and listings, unsigned checks. */
function bucketServer(objects: Map<string, Buffer>): Server {
  return createServer((req, res) => {
    readBody(req).then(
      body => {
        const url = new URL(`http://bucket${req.url ?? '/'}`)
        const [, bucket, ...rest] = url.pathname.split('/')
        const key = decodeURIComponent(rest.join('/'))
        if (bucket !== 'fixture-bucket') {
          res.writeHead(404)
          res.end()
          return
        }
        if (req.method === 'GET' && key === '') {
          const prefix = url.searchParams.get('prefix') ?? ''
          const keys = [...objects.keys()].filter(name =>
            name.startsWith(prefix)
          )
          res.writeHead(200, { 'content-type': 'application/xml' })
          res.end(
            `<ListBucketResult>${keys
              .map(name => `<Contents><Key>${name}</Key></Contents>`)
              .join('')}</ListBucketResult>`
          )
          return
        }
        if (req.method === 'PUT') {
          objects.set(key, body)
          res.writeHead(200)
          res.end()
          return
        }
        if (req.method === 'DELETE') {
          objects.delete(key)
          res.writeHead(204)
          res.end()
          return
        }
        const object = objects.get(key)
        res.writeHead(object == null ? 404 : 200)
        res.end(req.method === 'HEAD' ? undefined : object)
      },
      () => undefined
    )
  })
}

const write = (path: string, value: unknown): void => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(
    path,
    typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`,
    { mode: 0o600 }
  )
}

/** The runner environment for the fake: its address, pin and two keys. */
export const serversEnv = (
  mason: { url: string; pin: string },
  workKey: string
): Record<string, string> => ({
  MASON_URL: mason.url,
  MASON_PIN: mason.pin,
  MASON_API_KEY: workKey,
  MASON_SECRETS_KEY: TEST_TESTER_KEY
})

export async function startBench(options: {
  out: string
  fail?: string
  pinInto?: string
  /** A GUI checkout whose HEAD becomes the local remote's `fake-bench` branch. */
  checkout?: string
  /** The ports to listen on; by default the OS assigns each one (tests). */
  ports?: typeof PORTS
}): Promise<{
  close: () => Promise<void>
  fake: ReturnType<typeof fakeMason>
  servers: Record<string, string>
  /** The S3 client for any Space: the fake bucket. */
  s3For: () => SpacesClient
}> {
  const { out, fail, ports = ANY_PORTS } = options
  const fake = fakeMason()
  fake.devices.addPhone({ id: IPHONE, platform: 'ios', name: 'Bench iPhone' })
  fake.devices.addPhone({
    id: PIXEL,
    platform: 'android',
    name: 'Bench Pixel'
  })
  const windowMs = 10_000
  let outageFrom: number | undefined
  const outage = (
    match: boolean
  ): { status: number; code: string; message: string } | undefined => {
    if (!match) return undefined
    outageFrom = outageFrom ?? Date.now()
    return Date.now() - outageFrom < windowMs
      ? {
          status: 503,
          code: 'PEER_UNAVAILABLE',
          message: 'the bench node is relinking'
        }
      : undefined
  }
  if (fail === 'listing-outage')
    fake.devices.fail = ({ method, path }) =>
      outage(method === 'GET' && path === 'devices')
  if (fail === 'step-outage')
    fake.devices.fail = ({ path }) => outage(path.endsWith('/commands/tapOn'))

  const objects = new Map<string, Buffer>()
  const sha = createHash('sha256').update(PNG).digest('hex')
  for (const goldenKey of PINNED) {
    objects.set(`goldens/develop/edge/${goldenKey}.${sha}.png`, PNG)
    write(join(out, 'pins', 'edge', `${goldenKey}.sha256`), `${sha}\n`)
    if (options.pinInto != null) {
      const pin = join(
        options.pinInto,
        'e2e',
        'goldens',
        'edge',
        `${goldenKey}.sha256`
      )
      if (!existsSync(pin)) {
        mkdirSync(dirname(pin), { recursive: true })
        copyFileSync(join(out, 'pins', 'edge', `${goldenKey}.sha256`), pin)
      }
    }
  }

  let moduleRemotes: Record<string, string> = {}
  if (options.checkout != null) {
    const remote = join(out, 'remotes', 'edge-react-gui.git')
    const head = execFileSync(
      'git',
      ['-C', options.checkout, 'rev-parse', 'HEAD'],
      { encoding: 'utf8' }
    ).trim()
    const common = execFileSync(
      'git',
      [
        '-C',
        options.checkout,
        'rev-parse',
        '--path-format=absolute',
        '--git-common-dir'
      ],
      { encoding: 'utf8' }
    ).trim()
    if (!existsSync(remote)) {
      mkdirSync(dirname(remote), { recursive: true })
      execFileSync('git', ['clone', '--bare', '--quiet', common, remote])
    }
    execFileSync('git', ['-C', remote, 'branch', '--force', 'fake-bench', head])
    moduleRemotes = { 'edge-react-gui': remote }
  }

  // Everything below names the bound ports, which differ from `ports` when
  // the OS assigned them:
  const mason = await fake.serve(ports.mason)
  const control = controlServer()
  const controlPort = await listen(control, ports.control)
  const bucket = bucketServer(objects)
  const bucketPort = await listen(bucket, ports.bucket)

  write(
    join(out, 'servers.env'),
    `${Object.entries(serversEnv(mason, fake.devices.key))
      .map(([name, value]) => `${name}=${value}`)
      .join('\n')}\n`
  )
  write(join(out, 'config.json'), {
    apps: {
      'edge-ios': 'co.edgesecure.app',
      'edge-android': 'co.edgesecure.app'
    },
    deviceWaitMinutes: 1,
    excludeDevices: fail === 'exclude-ios' ? [IPHONE] : [],
    runsDir: join(out, 'runs'),
    buildsDir: join(out, 'builds'),
    ...(options.checkout == null
      ? {}
      : { cacheDir: join(out, 'modules'), moduleRemotes })
  })
  write(join(out, 'stack.json'), {
    name: STACK_NAME,
    hosts: {
      login: HOST('login'),
      sync: HOST('sync'),
      info: HOST('info'),
      change: HOST('change'),
      control: HOST('control')
    },
    control: {
      url: `http://127.0.0.1:${controlPort}`,
      token: CONTROL_TOKEN
    },
    commits: {}
  })
  return {
    fake,
    servers: serversEnv(mason, fake.devices.key),
    s3For: () =>
      spacesClient({
        endpoint: `http://127.0.0.1:${bucketPort}`,
        region: 'fixture-1'
      }),
    close: async () => {
      await mason.close()
      for (const server of [control, bucket]) {
        server.closeAllConnections()
        await new Promise(resolve => server.close(resolve))
      }
    }
  }
}

/* c8 ignore start */
if (require.main === module) {
  const args = process.argv.slice(2)
  const flag = (name: string): string | undefined => {
    const at = args.indexOf(`--${name}`)
    return at < 0 ? undefined : args[at + 1]
  }
  const out = flag('out')
  if (out == null) {
    console.error(
      'usage: fakeBench.ts --out <dir> [--fail listing-outage|step-outage|exclude-ios] [--pin-into <gui checkout>]'
    )
    process.exit(2)
  }
  startBench({
    out,
    fail: flag('fail'),
    pinInto: flag('pin-into'),
    checkout: flag('checkout'),
    ports: PORTS
  }).then(
    ({ close }) => {
      console.log(
        `fake bench up; EDGE_E2E_CONFIG=${join(
          out,
          'config.json'
        )} (pins under ${relative(process.cwd(), join(out, 'pins'))})`
      )
      const stop = (): void => {
        close().then(
          () => process.exit(0),
          () => process.exit(1)
        )
      }
      process.on('SIGINT', stop)
      process.on('SIGTERM', stop)
    },
    (error: unknown) => {
      const { stack } = (error ?? {}) as { stack?: unknown }
      console.error(String(stack ?? error))
      process.exit(1)
    }
  )
}
/* c8 ignore stop */
