// The world that fundsBench.ts runs commands in, all of it on this computer:
//
//   - the fund pool's own service, as a process, beside its fake engine, whose
//     chains make a block a second;
//   - the escrow's Space, a small S3 server that refuses a request whose
//     signature is wrong or missing, and lists 1,000 objects a page;
//   - a fake Mason with the testing secrets and two phones, and a fake control
//     server of a stack;
//   - the accounts that a scenario makes, as its CLI shows them, and what a
//     phone does in them. Their wallets are on the engine's chains, so the pool
//     pays them and empties them for real.
//
// The process that runs a command reaches the last of these over `control`.

import assert from 'node:assert/strict'
import { type ChildProcess, spawn } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type RequestListener } from 'node:http'
import { join } from 'node:path'

import {
  makePeriodicTask,
  type PeriodicTask
} from '../../../src/util/PeriodicTask'
import { realClock } from '../../fundPool/engineClient'
import { pinOf } from '../../fundPool/server'
import {
  FakeEngine,
  IMPORT_FORMATS,
  importedAddress
} from '../../fundPool/test/fakeEngine'
import {
  chainSettings,
  freePort,
  type Install,
  installPool,
  TS_CHILD
} from '../../fundPool/test/install'
import { KEY, TLS } from '../../fundPool/test/service'
import { Escrow, type EscrowFolder, type RunNote } from '../escrow'
import { type SpacesClient, spacesClient } from '../spaces'
import { makeWif } from '../wif'
import { controlServer, listen, serversEnv } from './fakeBench'
import {
  type FakeFundedPeer,
  fakeFundedPeer,
  type PhoneFile
} from './fakeFundedPeer'
import { type FakeMason, fakeMason, spaceJson, without } from './fakeMason'
import { fixtureCheckout, STACK, STACK_KEYS } from './fakeRun'
import { fixtureSpace } from './fakes'
import { listingOf, standardSignature } from './s3Parts'

const SECONDS = 1000
const REGION = 'fixture-1'
export const HOURS = 60 * 60 * SECONDS

const POOL_SECRETS = ['E2E_POOL_URL', 'E2E_POOL_KEY', 'E2E_ESCROW_SPACE']
const ESCROW = fixtureSpace('ESCROWACCESS', 'bench-escrow-secret-0001')
/** What each chain of the pool costs, in USD a coin. */
const RATES = { litecoin: 80, dogecoin: 0.1 }
const LENT = 'litecoinSpend1'
const LENT_KEY = 'made up seed words of the spend wallet end'
/** The swap partner, which is on every chain. */
const PARTNER = 'swapPartner'

/** Answers a JSON body with a JSON answer. */
const jsonRoute =
  (work: (body: any) => Promise<unknown>): RequestListener =>
  (request, response) => {
    const parts: Buffer[] = []
    request.on('data', (part: Buffer) => parts.push(part))
    request.on('end', () => {
      work(JSON.parse(Buffer.concat(parts).toString('utf8'))).then(
        answer => response.end(JSON.stringify(answer ?? {})),
        (error: unknown) => {
          response.writeHead(500)
          response.end(String(error))
        }
      )
    })
  }

// The clock ------------------------------------------------------------------

/** How many times faster than the real one a command's clock goes. */
const SPEED = 20
/**
 * The same for a command that waits for the service, whose own clock is the real
 * one: it lends a wallet again only some minutes after its return.
 */
export const SLOW = 2

/** A command's clock: it begins `shiftMs` from now, and goes faster. */
export interface FastTime {
  base: number
  shiftMs: number
  speed: number
}

export const fastClock = ({
  base,
  shiftMs,
  speed
}: FastTime): { now: () => Date; sleep: (ms: number) => Promise<void> } => ({
  now: () => new Date(base + shiftMs + (Date.now() - base) * speed),
  sleep: async ms => {
    await new Promise(resolve => setTimeout(resolve, ms / speed))
  }
})

// The Space ------------------------------------------------------------------

class BenchSpace {
  readonly objects = new Map<string, Buffer>()
  readonly reads: string[] = []
  readonly writes: string[] = []
  /** Every request that was refused for its signature. */
  refused = 0
  /** The pages after a first one that were asked for. */
  morePages = 0
  refusesWrites = false
  /** Told of each key file that is written, and of each that is read. */
  onKey: (how: 'written' | 'read', name: string, body: Buffer) => void =
    () => {}

  private readonly server = createServer((request, response) => {
    const parts: Buffer[] = []
    request.on('data', (part: Buffer) => parts.push(part))
    request.on('end', () => {
      const { status, body = '' } = this.answer(
        request.method ?? '',
        request.url ?? '',
        request.headers as Record<string, string>,
        Buffer.concat(parts)
      )
      response.writeHead(status)
      response.end(body)
    })
  })

  port = 0

  async start(): Promise<void> {
    this.port = await listen(this.server)
  }

  stop(): void {
    this.server.closeAllConnections()
    this.server.close()
  }

  client(): SpacesClient {
    return spacesClient({
      endpoint: `http://127.0.0.1:${this.port}`,
      region: REGION
    })
  }

  names(prefix = ''): string[] {
    return [...this.objects.keys()].filter(n => n.startsWith(prefix)).sort()
  }

  private isSigned(
    method: string,
    url: URL,
    headers: Record<string, string>,
    body: Buffer
  ): boolean {
    const { accessKey, secretKey } = ESCROW.key
    const [, access, signedNames = '', signature] =
      /Credential=([^/]+)\/.*SignedHeaders=([^,]+), Signature=(\w+)$/.exec(
        headers.authorization ?? ''
      ) ?? []
    // By the standard, and with none of the client's own code:
    const expected = standardSignature({
      ...{ method, url, body, headers, signedNames },
      ...{ secret: secretKey, region: REGION }
    })
    return access === accessKey && signature === expected
  }

  private answer(
    method: string,
    path: string,
    headers: Record<string, string>,
    body: Buffer
  ): { status: number; body?: string | Buffer } {
    const url = new URL(path, `http://${headers.host}`)
    if (!this.isSigned(method, url, headers, body)) {
      ++this.refused
      return { status: 403 }
    }
    const [, bucket, ...rest] = url.pathname.split('/')
    if (bucket !== ESCROW.bucket) return { status: 404 }
    const name = decodeURIComponent(rest.join('/'))
    const isKey = !name.endsWith('/run.json')
    if (method === 'PUT') {
      if (this.refusesWrites) return { status: 403 }
      if (headers['x-amz-acl'] !== 'private') return { status: 400 }
      this.objects.set(name, body)
      this.writes.push(name)
      if (isKey) this.onKey('written', name, body)
      return { status: 200 }
    }
    if (method === 'DELETE') {
      this.objects.delete(name)
      return { status: 204 }
    }
    if (name === '') {
      const page = listingOf([...this.objects.keys()], url.searchParams)
      if (page == null) return { status: 400 }
      if (page.number > 0) ++this.morePages
      return { status: 200, body: page.xml }
    }
    this.reads.push(name)
    const object = this.objects.get(name)
    if (object == null) return { status: 404 }
    if (isKey) this.onKey('read', name, object)
    return { status: 200, body: object }
  }
}

// The world ------------------------------------------------------------------

/** What the phone does in the account of a CLI session. */
export type PhoneDeed =
  /** Sends Litecoin to another wallet of the account. */
  | { do: 'send'; from: string; to: string; amount: string }
  /** Sweeps a one-run key into a wallet. */
  | { do: 'sweep'; address: string; to: string }
  /**
   * Swaps Litecoin into a Dogecoin wallet. What it saves of that is pushed so
   * long after, or never.
   */
  | {
      do: 'swap'
      from: string
      to: string
      amount: string
      received: string
      pushedMs?: number
    }
  /** Waits for a block with all that was sent. */
  | { do: 'wait' }

/** What a command's process is told. */
export interface CommandWorld {
  time: FastTime
  controlUrl: string
  spaceUrl: string
  handle: string
  checkout: string
  builds: Array<{ id: number; platform: string }>
}

/** An entry of the pool's ledger. */
export type LedgerLine = Record<string, any> & { kind: string }

export interface SeedSpec {
  ageMs: number
  wallets?: number
  wifs?: number
  ended?: 'passed' | 'failed' | 'died'
  lane?: string
  change?: (run: RunNote) => void
}

export class BenchWorld {
  readonly mason: FakeMason = fakeMason()
  readonly space = new BenchSpace()
  readonly fake: FakeEngine
  readonly pool: Install
  /** Every address that a wallet or a one-run key has. */
  readonly addresses = new Set<string>()
  /** Every secret of a key that was in the escrow. */
  readonly keys = new Set<string>()
  readonly wifs = new Set<string>()
  /** The accounts, by the CLI session that made each. */
  readonly peers = new Map<string, FakeFundedPeer>()
  time: FastTime = { base: Date.now(), shiftMs: 0, speed: SPEED }
  serviceLog = ''
  /** The session of the account that each CLI session saved last. */
  private readonly saved = new Map<string, string>()
  private readonly shown = new Set<string>()
  /** The keys that were written and not read yet. */
  private readonly notReadBack = new Set<string>()
  private service!: ChildProcess
  /** Ends with the service, whenever that is. */
  private ended: Promise<void> = Promise.resolve()
  /** What went wrong in the world itself, and not in a command. */
  private readonly errors: unknown[] = []
  private readonly tasks: PeriodicTask[] = []
  private readonly control = createServer(
    jsonRoute(async body => await this.command(body))
  )

  private readonly stackControl = controlServer(STACK.name, STACK.control.token)

  private controlUrl = ''
  private handle = ''
  private checkout = ''
  private seeds = 0
  private closeMason = async (): Promise<void> => {}
  env: Record<string, string> = {}

  static async open(dir: string): Promise<BenchWorld> {
    const world = new BenchWorld(dir, await freePort())
    await world.start()
    return world
  }

  private constructor(readonly dir: string, readonly port: number) {
    const maxFund = '1000000'
    const asset = (name: string): object => ({
      assets: { [name]: { tokenId: null, maxFund, floor: '0' } }
    })
    this.pool = installPool(join(dir, 'pool'), {
      port,
      chains: {
        litecoin: chainSettings('litecoin', {
          ...asset('litecoin'),
          activation: '500000',
          spendWallets: [{ walletId: LENT, inServiceSince: '2026-12-03' }]
        }),
        dogecoin: chainSettings('dogecoin', asset('dogecoin'))
      }
    })
    this.fake = new FakeEngine({
      runDir: this.pool.engineRunDir,
      clock: realClock
    })
  }

  private async start(): Promise<void> {
    const { fake, space, mason, dir } = this
    for (const [pluginId, rate] of Object.entries(RATES)) {
      fake.chain(pluginId)
      fake.rates.set(pluginId, rate)
      const id = `${pluginId}Funding`
      const { address } = fake.addWallet({ id, pluginId })
      // One coin for each payment that may wait for a block:
      for (let i = 0; i < 40; ++i) {
        fake.chain(pluginId).add(address, null, BigInt(1e9))
      }
      fake.chain(pluginId).add(PARTNER, null, BigInt(1e12))
    }
    fake.addWallet({
      ...{ id: LENT, pluginId: 'litecoin' },
      address: importedAddress('litecoin', LENT_KEY),
      keys: { litecoinKey: LENT_KEY, ...IMPORT_FORMATS.litecoin }
    })
    this.keys.add(LENT_KEY)
    fake
      .chain('litecoin')
      .add(importedAddress('litecoin', LENT_KEY), null, BigInt(500000))
    await fake.start()
    const onError = (error: unknown): void => {
      this.errors.push(error)
    }
    this.tasks.push(
      makePeriodicTask(
        () => {
          fake.pollAll()
          this.showPayments()
        },
        200,
        { onError }
      ),
      makePeriodicTask(
        () => {
          for (const chain of fake.chains.values()) chain.mine()
        },
        SECONDS,
        { onError }
      )
    )
    for (const task of this.tasks) task.start()
    this.service = spawn(
      process.execPath,
      [
        ...TS_CHILD,
        join(__dirname, '..', '..', 'fundPool', 'cli.ts'),
        ...['serve', '--config', this.pool.configPath]
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    )
    this.ended = new Promise(resolve => {
      this.service.once('close', () => {
        resolve()
      })
    })
    await new Promise<void>((resolve, reject) => {
      const hear = (part: unknown): void => {
        this.serviceLog += String(part)
        if (this.serviceLog.includes('The service has started')) resolve()
      }
      this.service.stdout?.on('data', hear)
      this.service.stderr?.on('data', hear)
      this.service.on('close', () => {
        reject(new Error(`The service ended: ${this.serviceLog}`))
      })
    })

    space.onKey = (how, name, body) => {
      if (how === 'written') this.keyWritten(name, body)
      // The escrow reads each one back as it is written, which is no way home:
      else if (!this.notReadBack.delete(name)) this.onKeyRead()
    }
    await space.start()
    this.controlUrl = `http://127.0.0.1:${await listen(this.control)}`
    const stackUrl = `http://127.0.0.1:${await listen(this.stackControl)}`

    const master = await mason.serve()
    this.closeMason = master.close
    for (const n of [1, 2, 3]) {
      mason.devices.addPhone({ id: `iphone-${n}@bench`, platform: 'ios' })
    }
    mason.devices.addPhone({ id: 'pixel-1@bench', platform: 'android' })
    this.setPoolSecrets(true)

    const home = join(dir, 'home')
    const tmp = join(dir, 'tmp')
    for (const path of [home, tmp]) mkdirSync(path, { recursive: true })
    const config = join(home, 'local.json')
    writeFileSync(
      config,
      JSON.stringify({
        runsDir: join(dir, 'runs'),
        buildsDir: join(dir, 'builds'),
        apps: { 'edge-ios': 'co.edgesecure.app' }
      })
    )
    this.handle = join(home, 'stack.json')
    writeFileSync(
      this.handle,
      JSON.stringify({
        ...STACK,
        control: { ...STACK.control, url: stackUrl },
        apiKeys: STACK_KEYS
      })
    )
    this.checkout = fixtureCheckout().checkout
    // The real harness reads the world's accounts, and this one needs none:
    writeFileSync(
      join(this.checkout, 'e2e/fixtures/worlds/hello/accounts.json'),
      JSON.stringify({ accounts: [] })
    )
    this.env = {
      ...{ PATH: process.env.PATH ?? '', HOME: home, TMPDIR: tmp },
      EDGE_E2E_CONFIG: config,
      ...serversEnv(master, mason.devices.key)
    }
  }

  async stop(): Promise<void> {
    for (const task of this.tasks) task.stop()
    this.service.kill('SIGTERM')
    await this.ended
    await this.fake.stop()
    this.space.stop()
    for (const server of [this.control, this.stackControl]) {
      server.closeAllConnections()
      server.close()
    }
    await this.closeMason()
  }

  /** Throws when the service has died, or the world itself had an error. */
  checkAlive(): void {
    if (this.errors.length > 0) throw this.errors[0]
    const { exitCode, signalCode } = this.service
    if (exitCode == null && signalCode == null) return
    throw new Error(`The service ended: ${exitCode ?? signalCode ?? ''}`)
  }

  /** Told as a way home or a sweep reads a key. */
  onKeyRead: () => void = () => {}

  /** Puts the pool's three secrets in Mason, or takes them out. */
  setPoolSecrets(on: boolean): void {
    for (const name of POOL_SECRETS) without(this.mason, name)
    if (!on) return
    const url = `https://127.0.0.1:${this.port}`
    const { key, bucket } = ESCROW
    const values = [
      JSON.stringify({ url, pin: this.pin }),
      KEY,
      spaceJson(key.accessKey, key.secretKey, bucket)
    ]
    POOL_SECRETS.forEach((name, i) => this.mason.addSecret(name, values[i]))
  }

  readonly pin = pinOf(TLS.cert)
  readonly clientKey = KEY
  readonly spaceSecret = ESCROW.key.secretKey

  /** What a command's process is told, for a clock that begins now. */
  commandWorld(shiftMs: number, speed = SPEED): CommandWorld {
    this.time = { base: Date.now(), shiftMs, speed }
    const commit = 'c'.repeat(40)
    return {
      time: this.time,
      controlUrl: this.controlUrl,
      spaceUrl: `http://127.0.0.1:${this.space.port}`,
      handle: this.handle,
      checkout: this.checkout,
      builds: ['ios', 'android'].map(platform => ({
        ...{ platform },
        id: this.mason.addBuild({ branch: 'b', commit, platform }).id
      }))
    }
  }

  // What the bench looks at.

  ledger(): LedgerLine[] {
    const { ledgerDir } = this.pool
    return readdirSync(ledgerDir)
      .filter(name => name.endsWith('.jsonl'))
      .sort()
      .flatMap(name =>
        readFileSync(join(ledgerDir, name), 'utf8')
          .split('\n')
          .filter(line => line !== '')
          .map(line => JSON.parse(line))
      )
  }

  /** The payments that the pool made and that the ledger has as sent. */
  sent(purpose: string): LedgerLine[] {
    const lines = this.ledger()
    return lines.filter(
      line =>
        line.kind === 'intent' &&
        line.purpose === purpose &&
        lines.some(({ kind, intent }) => kind === 'sent' && intent === line.id)
    )
  }

  /** How often a route of the pool's was answered. */
  asked(route: string): number {
    return this.serviceLog.split(`"route":"${route}"`).length - 1
  }

  /** What a folder's run.json says. */
  runOf(folder: string, place = 'open'): RunNote {
    const body = this.space.objects.get(`${place}/${folder}/run.json`)
    assert.ok(body != null, `${place}/${folder} has no run.json`)
    return JSON.parse(body.toString())
  }

  /** The key files of a folder. */
  keysOf(folder: string, place = 'open'): string[] {
    return this.space
      .names(`${place}/${folder}/`)
      .filter(name => !name.endsWith('/run.json'))
  }

  // What was there before a command.

  /** Makes a folder of an earlier run, with money on each of its keys. */
  async seed(spec: SeedSpec): Promise<EscrowFolder> {
    const { ageMs, wallets = 1, wifs = 0, ended = 'died', lane = 'old' } = spec
    const opened = new Date(Date.now() - ageMs)
    const folder = await new Escrow(this.space.client(), ESCROW).open(
      {
        ...{ runId: `run-${++this.seeds}`, lane, surface: 'ios-app' },
        scenario: 'cat/old#plain'
      },
      opened
    )
    const chain = this.fake.chain('litecoin')
    const walletType = 'wallet:litecoin'
    for (let i = 0; i < wallets; ++i) {
      const text = `made up seed words of old wallet ${++this.seeds} end`
      await folder.addKey(
        { name: 'My Litecoin', walletType, kind: 'wallet' },
        { litecoinKey: text, ...IMPORT_FORMATS.litecoin }
      )
      chain.add(importedAddress('litecoin', text), null, BigInt(100000))
    }
    for (let i = 0; i < wifs; ++i) {
      const { wif, address } = makeWif('litecoin')
      await folder.addKey(
        { name: 'One-run key', walletType, kind: 'wif', address },
        { wif }
      )
      chain.add(address, null, BigInt(100000))
    }
    await folder.note(run => {
      run.funds = run.keys.map(({ n }) => ({
        requestId: `old-${n}`,
        key: n,
        currency: 'litecoin',
        nativeAmount: '100000',
        state: 'paid',
        txid: `oldtx${n}`
      }))
      if (ended !== 'died') {
        const at = new Date(opened.getTime() + 60 * SECONDS).toISOString()
        run.ended = { at, passed: ended === 'passed' }
      }
      spec.change?.(run)
    })
    return folder
  }

  // The accounts and the phone.

  private keyWritten(name: string, body: Buffer): void {
    this.notReadBack.add(name)
    const contents = JSON.parse(body.toString())
    for (const [field, value] of Object.entries(contents)) {
      if (field.endsWith('Key')) this.keys.add(String(value))
    }
    const { wif } = contents
    if (wif == null) return
    this.wifs.add(wif)
    // run.json came first, and names the address:
    const [place, folder, , file] = name.split('/')
    const { keys } = this.runOf(folder, place)
    const { address = '' } = keys.find(({ n }) => file.startsWith(`${n}-`))!
    this.addresses.add(address)
    this.fake.paperKeys.set(wif, address)
  }

  private async command(body: any): Promise<unknown> {
    const { session } = body
    if (body.args == null) return this.phone(this.peers.get(session)!, body)
    let peer = this.peers.get(session)
    if (peer == null) {
      peer = fakeFundedPeer(
        () => fastClock(this.time).now(),
        (pluginId, text) => {
          const address = importedAddress(pluginId, text)
          this.addresses.add(address)
          return address
        }
      )
      this.peers.set(session, peer)
    }
    if (body.withhold === true) peer.withholdAnswers()
    this.showPayments()
    // As the CLI does, without a session named it takes the last one saved:
    const saved = this.saved.get(session) ?? ''
    const answer = await peer.run(body.args, {
      EDGE_CLI_SESSION: saved,
      ...body.env
    })
    if (answer.code === 0) {
      const { sessionId } = JSON.parse(answer.stdout)
      if (sessionId != null) this.saved.set(session, sessionId)
    }
    return answer
  }

  /** Shows each account what its wallets were paid, and what is in a block. */
  private showPayments(): void {
    for (const peer of this.peers.values()) {
      for (const { walletId, type, address, rows } of peer.wallets.values()) {
        const pluginId = type.replace('wallet:', '')
        const { txs } = this.fake.chain(pluginId)
        for (const { txid, to, amount, fee } of txs) {
          const id = `${walletId} ${txid}`
          if (to !== address || this.shown.has(id)) continue
          this.shown.add(id)
          peer.receive(walletId, pluginId, String(amount), txid, {
            ...{ fee: String(fee), inBlock: false }
          })
        }
        for (const row of rows.get('') ?? []) {
          const tx = txs.find(({ txid }) => txid === row.txid)
          row.blockHeight = tx?.height ?? row.blockHeight
        }
      }
    }
  }

  private phone(peer: FakeFundedPeer, deed: PhoneDeed): unknown {
    const chain = this.fake.chain('litecoin')
    const fee = String(chain.fee)
    const base = { currency: 'litecoin', fee, inBlock: false }
    switch (deed.do) {
      case 'wait':
        for (const each of this.fake.chains.values()) each.mine()
        this.showPayments()
        return {}
      case 'send': {
        const { from, to, amount } = deed
        const txid = chain.pay({
          from: peer.walletOf(from).address,
          to: peer.walletOf(to).address,
          amount: BigInt(amount)
        })
        this.shown.add(`${to} ${txid}`)
        peer.send({ ...base, from, to, amount, txid })
        return { txid }
      }
      case 'sweep': {
        const { address, to } = deed
        const amount = chain.balance(address) - chain.fee
        const txid = chain.pay({
          ...{ from: address, to: peer.walletOf(to).address, amount }
        })
        this.showPayments()
        return { txid }
      }
      case 'swap': {
        const { from, to, amount, received, pushedMs } = deed
        const txid = chain.pay({
          from: peer.walletOf(from).address,
          ...{ to: PARTNER, amount: BigInt(amount) }
        })
        const side = (pluginId: string, nativeAmount: string): object => ({
          ...{ pluginId, tokenId: null, nativeAmount }
        })
        const file: PhoneFile = {
          savedAction: {
            ...{ actionType: 'swap', payoutWalletId: to, payoutAddress: 'x' },
            fromAsset: side('litecoin', amount),
            toAsset: side('dogecoin', received)
          }
        }
        const pushed = pushedMs ?? 'never'
        peer.send({ ...base, from, amount, txid, file, pushed })
        this.fake.chain('dogecoin').pay({
          from: PARTNER,
          to: peer.walletOf(to).address,
          amount: BigInt(received)
        })
        this.showPayments()
        return { txid }
      }
    }
  }
}
