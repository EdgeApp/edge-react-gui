// What a build's own file says of itself, read before it is installed: the app
// it is, who signed it and, for an APK, its version code. A phone installs a
// build over another only when these fit (namedBuilds.ts), and says so in its
// own words, after minutes of setup. Node's zlib and crypto read them, since a
// machine that runs the suite may have no Android or Apple tools:
//
//   - an APK's package and version code are in its binary AndroidManifest.xml,
//     and its signing certificate in the APK Signing Block before the zip's
//     central directory (scheme v3, else v2; v3.1, which only a rotated key
//     adds, is not read: these builds share one keystore, never rotated);
//   - an IPA's app id and team are the `application-identifier` of its
//     embedded.mobileprovision, `<team>.<app id>`.

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { inflateRawSync } from 'node:zlib'

import { base16 } from 'rfc4648'

import { errorMessage } from '../../src/util/errorMessage'
import { HarnessFault } from './errors'

export interface AppFile {
  appId: string
  /** An iPhone build's team, or the SHA-256 of an APK's signing certificate, in hex. */
  signer: string
  /** An APK's version code; an iPhone build has none. */
  versionCode?: number
}

/**
 * Reads one part of a build. This file's own errors say what is missing; one
 * of zlib's or a Buffer's, which has a code, does not say where, so the part
 * is named.
 */
function readPart<T>(part: string, read: () => T): T {
  try {
    return read()
  } catch (error) {
    if ((error as { code?: unknown } | undefined)?.code == null) throw error
    throw new Error(`its ${part} could not be read: ${errorMessage(error)}`)
  }
}

// ---- the zip ---------------------------------------------------------------

const END_SIGNATURE = 0x06054b50
const END_SIZE = 22
const ENTRY_SIGNATURE = 0x02014b50
const DEFLATED = 8

interface Zip {
  bytes: Buffer
  /** Where the central directory starts. */
  directory: number
  entries: Map<string, { method: number; size: number; offset: number }>
}

function readZip(bytes: Buffer): Zip {
  let end = bytes.length - END_SIZE
  while (end >= 0 && bytes.readUInt32LE(end) !== END_SIGNATURE) --end
  if (end < 0) throw new Error('it is no zip file')
  const count = bytes.readUInt16LE(end + 10)
  const directory = bytes.readUInt32LE(end + 16)
  const entries: Zip['entries'] = new Map()
  for (let i = 0, at = directory; i < count; ++i) {
    if (bytes.readUInt32LE(at) !== ENTRY_SIGNATURE)
      throw new Error('its zip directory is broken')
    const nameLength = bytes.readUInt16LE(at + 28)
    const name = bytes.toString('utf8', at + 46, at + 46 + nameLength)
    entries.set(name, {
      method: bytes.readUInt16LE(at + 10),
      size: bytes.readUInt32LE(at + 20),
      offset: bytes.readUInt32LE(at + 42)
    })
    at +=
      46 +
      nameLength +
      bytes.readUInt16LE(at + 30) +
      bytes.readUInt16LE(at + 32)
  }
  return { bytes, directory, entries }
}

/** The bytes of the first entry whose name fits. */
function entryOf(zip: Zip, name: RegExp, called: string): Buffer {
  for (const [key, { method, size, offset }] of zip.entries) {
    if (!name.test(key)) continue
    const { bytes } = zip
    const start =
      offset +
      30 +
      bytes.readUInt16LE(offset + 26) +
      bytes.readUInt16LE(offset + 28)
    const data = bytes.subarray(start, start + size)
    return method === DEFLATED ? inflateRawSync(data) : data
  }
  throw new Error(`it has no ${called}`)
}

// ---- an APK ----------------------------------------------------------------

const BLOCK_MAGIC = 'APK Sig Block 42'
/** The signing schemes read, in this order: v3, then v2. */
const SCHEMES = [0xf05368c0, 0x7109871a]

/** The bytes a 32-bit length before them says there are. */
const prefixed = (bytes: Buffer, at: number): Buffer =>
  bytes.subarray(at + 4, at + 4 + bytes.readUInt32LE(at))

/** The SHA-256 of the first signer's certificate, by v3, else v2. */
function certificateOf({ bytes, directory }: Zip): string {
  const magicAt = directory - BLOCK_MAGIC.length
  if (
    magicAt < 8 ||
    bytes.toString('latin1', magicAt, directory) !== BLOCK_MAGIC
  )
    throw new Error('it has no APK signing block')
  // The block is `size, pairs, size, magic`, and `size` leaves its first
  // field out:
  const end = magicAt - 8
  const start = directory - Number(bytes.readBigUInt64LE(end))
  const pairs = new Map<number, Buffer>()
  for (let at = start; at < end; ) {
    const length = Number(bytes.readBigUInt64LE(at))
    pairs.set(
      bytes.readUInt32LE(at + 8),
      bytes.subarray(at + 12, at + 8 + length)
    )
    at += 8 + length
  }
  const scheme = SCHEMES.map(id => pairs.get(id)).find(value => value != null)
  if (scheme == null)
    throw new Error('its signing block has no v2 or v3 signature')
  // signers > signer > signed data > digests, then certificates > certificate:
  const signed = prefixed(prefixed(prefixed(scheme, 0), 0), 0)
  const digests = signed.readUInt32LE(0)
  const certificate = prefixed(prefixed(signed, 4 + digests), 0)
  return base16
    .stringify(createHash('sha256').update(certificate).digest())
    .toLowerCase()
}

const START_ELEMENT = 0x0102
const UTF8_STRINGS = 0x100
const STRING_VALUE = 3

/** The attributes of a binary manifest's first element, `<manifest>`. */
function manifestAttributes(xml: Buffer): Map<string, string | number> {
  // The file's header is 8 bytes, and the string pool is its first chunk:
  const pool = 8
  const isUtf8 = (xml.readUInt32LE(pool + 16) & UTF8_STRINGS) !== 0
  const strings = pool + xml.readUInt32LE(pool + 20)
  const stringAt = (index: number): string => {
    let at = strings + xml.readUInt32LE(pool + 28 + 4 * index)
    if (!isUtf8) {
      const length = xml.readUInt16LE(at)
      return xml.toString('utf16le', at + 2, at + 2 + 2 * length)
    }
    // Its length in characters, then in bytes, each one byte or two:
    at += (xml[at] & 0x80) === 0 ? 1 : 2
    let length = xml[at++]
    if ((length & 0x80) !== 0) length = ((length & 0x7f) << 8) | xml[at++]
    return xml.toString('utf8', at, at + length)
  }
  let at = pool + xml.readUInt32LE(pool + 4)
  while (at + 8 <= xml.length && xml.readUInt16LE(at) !== START_ELEMENT) {
    const size = xml.readUInt32LE(at + 4)
    if (size < 8) break
    at += size
  }
  const out = new Map<string, string | number>()
  if (at + 36 > xml.length || xml.readUInt16LE(at) !== START_ELEMENT) return out
  const first = at + 16 + xml.readUInt16LE(at + 24)
  const count = xml.readUInt16LE(at + 28)
  for (let i = 0; i < count; ++i) {
    const attribute = first + 20 * i
    const value = xml.readUInt32LE(attribute + 16)
    out.set(
      stringAt(xml.readUInt32LE(attribute + 4)),
      xml[attribute + 15] === STRING_VALUE ? stringAt(value) : value
    )
  }
  return out
}

function readApk(bytes: Buffer): AppFile {
  const zip = readPart('zip directory', () => readZip(bytes))
  const xml = 'AndroidManifest.xml'
  const manifest = readPart(xml, () =>
    manifestAttributes(entryOf(zip, /^AndroidManifest\.xml$/, xml))
  )
  const appId = manifest.get('package')
  const versionCode = manifest.get('versionCode')
  if (typeof appId !== 'string') throw new Error('its manifest has no package')
  if (typeof versionCode !== 'number')
    throw new Error('its manifest has no version code')
  const signer = readPart('APK signing block', () => certificateOf(zip))
  return { appId, signer, versionCode }
}

// ---- an IPA ----------------------------------------------------------------

function readIpa(bytes: Buffer): AppFile {
  // Signed data around a plain property list:
  const zip = readPart('zip directory', () => readZip(bytes))
  const called = 'embedded.mobileprovision'
  const profile = readPart(called, () =>
    entryOf(zip, /^Payload\/[^/]+\.app\/embedded\.mobileprovision$/, called)
  ).toString('latin1')
  const id =
    /<key>application-identifier<\/key>\s*<string>([^.<]+)\.([^<]+)<\/string>/.exec(
      profile
    )
  if (id == null)
    throw new Error(
      'its embedded.mobileprovision has no application-identifier'
    )
  return { appId: id[2], signer: id[1] }
}

/** Reads a downloaded build; a file that does not say is a harness error naming what it lacks. */
export function readAppFile(
  path: string,
  platform: 'ios' | 'android'
): AppFile {
  try {
    const bytes = readFileSync(path)
    return platform === 'ios' ? readIpa(bytes) : readApk(bytes)
  } catch (error) {
    throw new HarnessFault(
      `cannot read the build ${path}: ${errorMessage(error)}`
    )
  }
}
