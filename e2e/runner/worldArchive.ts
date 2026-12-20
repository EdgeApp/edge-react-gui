// A secret world's blob, `<sha256>.tar.zst`: `accounts.json` and
// `couch/<db>.jsonl`, packed and unpacked in memory, so that no plain copy of
// its credentials is ever on a disk.
//
// The tar holds regular files only, each under one of those names, so an
// entry can name no other path. The caller has checked the blob's hash before
// it is unpacked (secretWorlds.ts). No error here quotes what a blob holds.

import * as zlib from 'node:zlib'

import { isUtcTime, pluginIdOf } from '../core/worlds'
import {
  asWorldFiles,
  parseJsonl,
  stringifyJsonl,
  WORLD_DATABASES,
  type WorldFiles,
  type WorldWallet
} from '../stack/world'
import { Blocked } from './errors'
import { isEvmAddress, spendReaderOf } from './spendReaders'

/** The most a blob may unpack to. */
export const MAX_UNPACKED_BYTES = 64 * 1024 * 1024

const BLOCK = 512
const ACCOUNTS = 'accounts.json'
const couchName = (db: string): string => `couch/${db}.jsonl`
const NAMES = [ACCOUNTS, ...WORLD_DATABASES.map(couchName)]

/** Node's own Zstandard calls, which `@types/node` 22.10 does not have. */
interface Zstd {
  zstdCompressSync: (data: Buffer) => Buffer
  zstdDecompressSync: (
    data: Buffer,
    options: { maxOutputLength: number }
  ) => Buffer
}

/** Node's Zstandard, or a refusal that names the version with it. */
export function zstdOf(lib: object = zlib): Zstd {
  const { zstdCompressSync, zstdDecompressSync } = lib as Partial<Zstd>
  if (zstdCompressSync == null || zstdDecompressSync == null) {
    throw new Blocked(
      `a secret world needs Node 22.15 or later, which reads Zstandard; this is ${process.version}`
    )
  }
  return { zstdCompressSync, zstdDecompressSync }
}

// ---- tar ----

/** The header's sum, its own eight bytes read as spaces. */
function checksumOf(header: Buffer): number {
  let sum = 0
  for (let i = 0; i < BLOCK; ++i) {
    sum += i >= 148 && i < 156 ? 0x20 : header[i]
  }
  return sum
}

/** One file's ustar entry, its times and owners zero, so a world always packs alike. */
function tarEntry(name: string, body: Buffer): Buffer[] {
  const header = Buffer.alloc(BLOCK)
  const octal = (value: number, at: number, digits: number): void => {
    header.write(value.toString(8).padStart(digits, '0'), at, 'latin1')
  }
  header.write(name, 0, 'latin1')
  octal(0o600, 100, 7)
  octal(0, 108, 7)
  octal(0, 116, 7)
  octal(body.length, 124, 11)
  octal(0, 136, 11)
  header.write('0', 156, 'latin1')
  header.write('ustar\0' + '00', 257, 'latin1')
  octal(checksumOf(header), 148, 6)
  header.write('\0 ', 154, 'latin1')
  return [header, body, Buffer.alloc((BLOCK - (body.length % BLOCK)) % BLOCK)]
}

const isZero = (bytes: Buffer): boolean => bytes.every(byte => byte === 0)

/** The files of a tar, each a regular one under an expected name, and once. */
function readTar(
  tar: Buffer,
  refuse: (why: string) => Blocked
): Map<string, Buffer> {
  const out = new Map<string, Buffer>()
  const text = (header: Buffer, at: number, length: number): string =>
    header
      .subarray(at, at + length)
      .toString('latin1')
      .replace(/\0[^]*$/, '')
  let at = 0
  while (true) {
    const header = tar.subarray(at, at + BLOCK)
    if (header.length < BLOCK) throw refuse('it is cut off')
    at += BLOCK
    if (isZero(header)) break
    const size = text(header, 124, 12).trim()
    if (
      text(header, 257, 6) !== 'ustar' ||
      parseInt(text(header, 148, 8), 8) !== checksumOf(header) ||
      !/^[0-7]+$/.test(size)
    ) {
      throw refuse('it is no ustar archive')
    }
    const name = text(header, 0, 100)
    if (text(header, 345, 155) !== '' || !NAMES.includes(name)) {
      throw refuse('it holds a file no world has')
    }
    if (text(header, 156, 1) !== '0') {
      throw refuse(`${name} is not a regular file`)
    }
    if (out.has(name)) throw refuse(`it holds ${name} twice`)
    const length = parseInt(size, 8)
    const body = tar.subarray(at, at + length)
    if (body.length < length) throw refuse('it is cut off')
    out.set(name, body)
    at += Math.ceil(length / BLOCK) * BLOCK
  }
  // An archive ends in two empty blocks, and nothing follows them:
  const rest = tar.subarray(at)
  if (rest.length < BLOCK) throw refuse('it is cut off')
  if (!isZero(rest)) throw refuse('something follows its end')
  return out
}

// ---- A world ----

/** A world as its blob. */
export function packWorld(files: WorldFiles): Buffer {
  const json = JSON.stringify(files.accounts, null, 2) + '\n'
  const tar = [tarEntry(ACCOUNTS, Buffer.from(json))]
  for (const db of WORLD_DATABASES) {
    const docs = files.couch[db]
    if (docs == null) continue
    tar.push(tarEntry(couchName(db), Buffer.from(stringifyJsonl(docs))))
  }
  return zstdOf().zstdCompressSync(
    Buffer.concat([...tar.flat(), Buffer.alloc(2 * BLOCK)])
  )
}

/** What is wrong with a wallet: its address could not be hidden, or a spend from it told. */
function walletProblem(wallet: WorldWallet): string | undefined {
  const reader = spendReaderOf(wallet.type)
  if (reader == null) {
    return `no reader tells a spend on ${pluginIdOf(wallet.type)}`
  }
  const { nonce, receiveAddress } = wallet
  // Without one, nothing would hide the address in a run's lines and files:
  if (receiveAddress == null) return `${wallet.type} has no address`
  if (reader.reader !== 'evm-nonce') return
  if (!isEvmAddress(receiveAddress)) return `${wallet.type} has no EVM address`
  if (!Number.isSafeInteger(nonce) || Number(nonce) < 0) {
    return `${wallet.type} has no nonce`
  }
}

/** The world a blob holds, checked as a committed world's files are. */
export function unpackWorld(
  blob: Buffer,
  world: string,
  maxBytes = MAX_UNPACKED_BYTES
): WorldFiles {
  const refuse = (why: string): Blocked =>
    new Blocked(`the blob of world ${world} cannot be used: ${why}`)
  const { zstdDecompressSync } = zstdOf()
  let tar: Buffer
  try {
    tar = zstdDecompressSync(blob, { maxOutputLength: maxBytes })
  } catch (error: unknown) {
    const { code } = error as { code?: unknown }
    throw refuse(
      code === 'ERR_BUFFER_TOO_LARGE'
        ? `it unpacks to more than ${maxBytes} bytes`
        : 'it is not whole Zstandard data'
    )
  }

  const entries = readTar(tar, refuse)
  const couch: WorldFiles['couch'] = {}
  let raw: unknown
  try {
    raw = JSON.parse(String(entries.get(ACCOUNTS)))
    for (const db of WORLD_DATABASES) {
      const body = entries.get(couchName(db))
      if (body != null) couch[db] = parseJsonl(body.toString('utf8'))
    }
  } catch {
    // The parser's message quotes the text:
    throw refuse('a file in it is missing or not JSON')
  }

  let files: WorldFiles
  try {
    files = asWorldFiles({ accounts: raw, couch }, world)
  } catch (error: unknown) {
    throw refuse((error as Error).message)
  }
  const { accounts } = files
  if (accounts.world !== world) throw refuse('it is of another world')
  if (!isUtcTime(accounts.capturedAt)) throw refuse('it has no capturedAt')
  for (const { role, wallets } of accounts.accounts) {
    for (const wallet of wallets) {
      const problem = walletProblem(wallet)
      if (problem != null) throw refuse(`${role}: ${problem}`)
    }
  }
  return files
}
