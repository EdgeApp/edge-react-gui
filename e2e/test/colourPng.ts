import { deflateSync } from 'node:zlib'

import { base64 } from 'rfc4648'

/**
 * The Display P3 profile an Android phone's screenshot carries when its
 * display is in a wide-colour mode, as one was captured.
 */
export const P3_PROFILE = Buffer.from(
  base64.parse(
    'AAACCAAAAAAEMAAAbW50clJHQiBYWVogB+AAAQABAAAAAAAAYWNzcAAAAAAAAAAAAAAAAAAA' +
      'AAAAAAAAAAAAAAAAAAEAAPbWAAEAAAAA0y0AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
      'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAJZGVzYwAAAPAAAABkclhZWgAAAVQAAAAUZ1hZWgAA' +
      'AWgAAAAUYlhZWgAAAXwAAAAUd3RwdAAAAZAAAAAUclRSQwAAAaQAAAAoZ1RSQwAAAaQAAAAo' +
      'YlRSQwAAAaQAAAAoY3BydAAAAcwAAAA8bWx1YwAAAAAAAAABAAAADGVuVVMAAABGAAAAHABE' +
      'AGkAcwBwAGwAYQB5ACAAUAAzACAARwBhAG0AdQB0ACAAdwBpAHQAaAAgAHMAUgBHAEIAIABU' +
      'AHIAYQBuAHMAZgBlAHIAAFhZWiAAAAAAAACD3gAAPb7///+7WFlaIAAAAAAAAEq+AACxNgAA' +
      'CrlYWVogAAAAAAAAKDsAABEMAADIzVhZWiAAAAAAAAD21gABAAAAANMtcGFyYQAAAAAABAAA' +
      'AAJmZgAA8qcAAA1ZAAAT0AAAClsAAAAAAAAAAG1sdWMAAAAAAAAAAQAAAAxlblVTAAAAIAAA' +
      'ABwARwBvAG8AZwBsAGUAIABJAG4AYwAuACAAMgAwADEANg=='
  )
)

/** A PNG chunk's checksum: the CRC-32 of its type and data. */
function crc32(bytes: Buffer): number {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; ++bit) {
      crc = (crc & 1) === 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

/** Where a PNG's first chunk, its fixed-size header, ends. */
const HEADER_END = 33

/** The same PNG with a chunk put right after its header. */
export function withChunk(png: Buffer, type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([
    png.subarray(0, HEADER_END),
    length,
    body,
    crc,
    png.subarray(HEADER_END)
  ])
}

/** The same PNG, its pixels untouched, said to be in an ICC profile. */
export const withProfile = (
  png: Buffer,
  profile: Buffer = P3_PROFILE,
  name: string = 'Skia'
): Buffer =>
  withChunk(
    png,
    'iCCP',
    Buffer.concat([Buffer.from(name + '\0\0', 'latin1'), deflateSync(profile)])
  )
