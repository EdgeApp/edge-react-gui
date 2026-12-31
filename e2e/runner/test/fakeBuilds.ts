// Test helpers for the builds a run installs: a tiny APK and IPA, holding only
// what appFile.ts reads, made here so that no real build is kept.

import { deflateRawSync } from 'node:zlib'

export interface FakeEntry {
  name: string
  data: Buffer
  deflated?: boolean
}

const uint16 = (value: number): Buffer => {
  const out = Buffer.alloc(2)
  out.writeUInt16LE(value)
  return out
}
const uint32 = (value: number): Buffer => {
  const out = Buffer.alloc(4)
  out.writeUInt32LE(value)
  return out
}
const uint64 = (value: number): Buffer => {
  const out = Buffer.alloc(8)
  out.writeBigUInt64LE(BigInt(value))
  return out
}
/** The bytes after their 32-bit length. */
const prefixed = (...parts: Buffer[]): Buffer => {
  const data = Buffer.concat(parts)
  return Buffer.concat([uint32(data.length), data])
}

/** A zip of the entries, with `block` before its central directory. */
export function makeZip(
  entries: FakeEntry[],
  block: Buffer = Buffer.alloc(0)
): Buffer {
  const files: Buffer[] = []
  const directory: Buffer[] = []
  let offset = 0
  for (const { name, data, deflated = false } of entries) {
    const stored = deflated ? deflateRawSync(data) : data
    const method = uint16(deflated ? 8 : 0)
    // The extra field is there so that a reader must skip it:
    const extra = Buffer.from([1, 0, 0, 0])
    const sizes = [uint32(stored.length), uint32(data.length)]
    const names = [uint16(name.length), uint16(extra.length)]
    const file = Buffer.concat([
      uint32(0x04034b50),
      Buffer.alloc(4),
      method,
      Buffer.alloc(8),
      ...sizes,
      ...names,
      Buffer.from(name),
      extra,
      stored
    ])
    files.push(file)
    directory.push(
      uint32(0x02014b50),
      Buffer.alloc(6),
      method,
      Buffer.alloc(8),
      ...sizes,
      ...names,
      Buffer.alloc(10),
      uint32(offset),
      Buffer.from(name),
      extra
    )
    offset += file.length
  }
  const central = Buffer.concat(directory)
  return Buffer.concat([
    ...files,
    block,
    central,
    uint32(0x06054b50),
    Buffer.alloc(4),
    uint16(entries.length),
    uint16(entries.length),
    uint32(central.length),
    uint32(offset + block.length),
    uint16(0)
  ])
}

/** An APK Signing Block with a certificate under each scheme id given. */
export function makeSigningBlock(certificates: Record<number, string>): Buffer {
  const pairs = Object.entries(certificates).map(([id, certificate]) => {
    const digests = prefixed(prefixed(Buffer.from('a digest')))
    const signed = prefixed(
      digests,
      prefixed(prefixed(Buffer.from(certificate)))
    )
    const value = prefixed(prefixed(signed))
    return Buffer.concat([uint64(value.length + 4), uint32(Number(id)), value])
  })
  const body = Buffer.concat(pairs)
  const size = uint64(body.length + 8 + 16)
  return Buffer.concat([size, body, size, Buffer.from('APK Sig Block 42')])
}

/** A binary AndroidManifest.xml whose `<manifest>` has these attributes. */
export function makeManifest(
  attributes: Record<string, string | number>,
  utf8 = false
): Buffer {
  const strings: string[] = []
  const indexOf = (text: string): number => {
    if (!strings.includes(text)) strings.push(text)
    return strings.indexOf(text)
  }
  const rows = Object.entries(attributes).map(([name, value]) =>
    Buffer.concat([
      uint32(0xffffffff),
      uint32(indexOf(name)),
      uint32(0xffffffff),
      Buffer.from([8, 0, 0, typeof value === 'string' ? 3 : 16]),
      uint32(typeof value === 'string' ? indexOf(value) : value)
    ])
  )
  const encoded = strings.map(text => {
    if (!utf8)
      return Buffer.concat([
        uint16(text.length),
        Buffer.from(text, 'utf16le'),
        uint16(0)
      ])
    const length =
      text.length < 0x80
        ? [text.length]
        : [0x80 | (text.length >> 8), text.length & 0xff]
    return Buffer.concat([
      Buffer.from([...length, ...length]),
      Buffer.from(text),
      Buffer.from([0])
    ])
  })
  let at = 0
  const offsets = encoded.map(bytes => {
    const offset = uint32(at)
    at += bytes.length
    return offset
  })
  const data = Buffer.concat(encoded)
  const start = 28 + 4 * strings.length
  const pool = Buffer.concat([
    uint16(1),
    uint16(28),
    uint32(start + data.length),
    uint32(strings.length),
    uint32(0),
    uint32(utf8 ? 0x100 : 0),
    uint32(start),
    uint32(0),
    ...offsets,
    data
  ])
  // A chunk to skip, as a real manifest's resource map is:
  const map = Buffer.concat([uint16(0x0180), uint16(8), uint32(12), uint32(0)])
  const element = Buffer.concat([
    uint16(0x0102),
    uint16(16),
    uint32(36 + 20 * rows.length),
    Buffer.alloc(8),
    uint32(0xffffffff),
    uint32(0),
    uint16(20),
    uint16(20),
    uint16(rows.length),
    Buffer.alloc(6),
    ...rows
  ])
  const chunks = Buffer.concat([pool, map, element])
  return Buffer.concat([
    uint16(3),
    uint16(8),
    uint32(chunks.length + 8),
    chunks
  ])
}

export const V2 = 0x7109871a
export const V3 = 0xf05368c0

export const makeApk = ({
  appId = 'app.edge.develop',
  versionCode = 100,
  certificate = 'edge'
}: {
  appId?: string
  versionCode?: number
  certificate?: string
} = {}): Buffer =>
  makeZip(
    [
      {
        name: 'AndroidManifest.xml',
        data: makeManifest({ versionCode, package: appId }),
        deflated: true
      }
    ],
    makeSigningBlock({ [V2]: certificate })
  )

export const makeIpa = ({
  appId = 'app.edge.develop',
  team = 'TEAM123456'
}: { appId?: string; team?: string } = {}): Buffer =>
  makeZip([
    {
      name: 'Payload/edge.app/embedded.mobileprovision',
      data: Buffer.from(
        `\x30\x82<plist><dict>\n<key>application-identifier</key>\n\t<string>${team}.${appId}</string></dict></plist>`,
        'latin1'
      ),
      deflated: true
    }
  ])
