// The number a signed payment carries, on the chains that count a wallet's
// payments: XRP's and Stellar's sequence, a Cosmos signer's, Base's nonce. It
// is read back from what `sign-tx` answers, since no route shows the plugin's
// own. Bytes that are cut, or in any form but the plugins', give no number.
//
// Also the coins that a payment spends and its outputs, on Bitcoin's chains.

import { asMaybe, asObject } from 'cleaners'

import type { StagedTx } from './engineClient'
import { asNativeAmount } from './money'

/** What `sign-tx` answers of the transaction. */
export type SignedTx = Pick<StagedTx['transaction'], 'signedTx'> &
  Partial<Pick<StagedTx['transaction'], 'otherParams'>>

/** Reads the number of a signed payment. Bytes that are cut can throw. */
export type NumberReader = (tx: SignedTx) => string | undefined

const asBaseParams = asObject({ nonceUsed: asNativeAmount })

export const baseNonce: NumberReader = tx =>
  asMaybe(asBaseParams)(tx.otherParams)?.nonceUsed
export const cosmosNumber: NumberReader = tx =>
  cosmosSequence(fromHex(tx.signedTx))
export const stellarNumber: NumberReader = tx =>
  stellarSequence(fromBase64(tx.signedTx))
export const xrpNumber: NumberReader = tx => xrpSequence(fromHex(tx.signedTx))

function fromHex(text: string): Bytes {
  if (!/^([0-9a-f]{2})+$/i.test(text)) throw new TypeError('Expected hex')
  return new Bytes(Buffer.from(text, 'hex'))
}

function fromBase64(text: string): Bytes {
  const bytes = Buffer.from(text, 'base64')
  if (bytes.toString('base64') !== text) throw new TypeError('Expected base64')
  return new Bytes(bytes)
}

/** Bytes read from the front. Reading past the end throws. */
class Bytes {
  private at = 0

  constructor(private readonly bytes: Buffer) {}

  get left(): number {
    return this.bytes.length - this.at
  }

  take(length: number): Buffer {
    if (length > this.left) throw new RangeError('The bytes are cut')
    this.at += length
    return this.bytes.subarray(this.at - length, this.at)
  }

  byte(): number {
    return this.take(1)[0]
  }

  uint32(): number {
    return this.take(4).readUInt32BE()
  }

  /** A count in a transaction with coins. None is as large as four bytes. */
  count(): number {
    const first = this.byte()
    if (first < 0xfd) return first
    if (first === 0xfd) return this.take(2).readUInt16LE()
    throw new RangeError('The count is too large')
  }

  /** A protobuf number: seven bits a byte, the lowest first. */
  varint(): bigint {
    let value = BigInt(0)
    for (let shift = 0; shift < 70; shift += 7) {
      const byte = this.byte()
      value |= BigInt(byte & 0x7f) << BigInt(shift)
      if (byte < 0x80) return value
    }
    throw new RangeError('The number is too long')
  }
}

// ---------------------------------------------------------------------------
// XRP: fields in the order of their types, each with a header of one to
// three bytes
// (https://xrpl.org/docs/references/protocol/binary-format)

const XRP_SEQUENCE = '2.4'
const XRP_SIGNATURE = '7.4'
/** The last field of a payment with no memo. */
const XRP_DESTINATION = '8.3'

function xrpSequence(blob: Bytes): string | undefined {
  const fields = new Map<string, Buffer>()
  while (blob.left > 0) {
    const header = blob.byte()
    const type = header >> 4 === 0 ? blob.byte() : header >> 4
    const field = (header & 15) === 0 ? blob.byte() : header & 15
    fields.set(`${type}.${field}`, xrpValue(type, blob))
  }
  if (!fields.has(XRP_SIGNATURE) || !fields.has(XRP_DESTINATION)) return
  return fields.get(XRP_SEQUENCE)?.readUInt32BE().toString()
}

function xrpValue(type: number, blob: Bytes): Buffer {
  switch (type) {
    case 1:
      return blob.take(2)
    case 2:
      return blob.take(4)
    case 6: {
      // The top bit is set for a token, whose code and issuer follow:
      const amount = blob.take(8)
      if (amount[0] >= 0x80) blob.take(40)
      return amount
    }
    case 7:
    case 8: {
      const length = blob.byte()
      return blob.take(
        length <= 192 ? length : 193 + (length - 193) * 256 + blob.byte()
      )
    }
    default:
      throw new TypeError('A payment has no such field')
  }
}

// ---------------------------------------------------------------------------
// Stellar: an envelope of version 1, in XDR

const ENVELOPE_TX = 2
const ED25519 = 0
const MUXED_ED25519 = 0x100

/** One signature: how many, whose, how long, and its 64 bytes. */
const STELLAR_SIGNATURE = 4 + 4 + 4 + 64

function stellarSequence(envelope: Bytes): string | undefined {
  if (envelope.uint32() !== ENVELOPE_TX) return
  const account = envelope.uint32()
  if (account === MUXED_ED25519) envelope.take(8)
  else if (account !== ED25519) return
  envelope.take(32)
  envelope.take(4) // the fee
  const sequence = envelope.take(8).readBigInt64BE()

  // The operations are not read, but the end must be one whole signature:
  envelope.take(envelope.left - STELLAR_SIGNATURE)
  if (envelope.uint32() !== 1) return
  envelope.take(4)
  if (envelope.uint32() !== 64) return
  return sequence.toString()
}

// ---------------------------------------------------------------------------
// Cosmos: a `TxRaw`, in protobuf

/** A message's fields. One that is given twice, or no such form, throws. */
function protobuf(message: Bytes): Map<number, bigint | Buffer> {
  const fields = new Map<number, bigint | Buffer>()
  while (message.left > 0) {
    const tag = Number(message.varint())
    const field = tag >> 3
    if (fields.has(field)) throw new TypeError('A field is given twice')
    if ((tag & 7) === 0) fields.set(field, message.varint())
    else if ((tag & 7) === 2)
      fields.set(field, message.take(Number(message.varint())))
    else throw new TypeError('A payment has no such field')
  }
  return fields
}

function inner(message: Map<number, bigint | Buffer>, field: number): Bytes {
  const value = message.get(field)
  if (!Buffer.isBuffer(value)) throw new TypeError('A field is missing')
  return new Bytes(value)
}

function cosmosSequence(raw: Bytes): string | undefined {
  // body_bytes = 1, auth_info_bytes = 2, signatures = 3:
  const tx = protobuf(raw)
  if (inner(tx, 1).left === 0 || inner(tx, 3).left !== 64) return
  // signer_infos = 1, fee = 2:
  const signer = protobuf(inner(protobuf(inner(tx, 2)), 1))
  // public_key = 1, mode_info = 2, sequence = 3:
  inner(signer, 1)
  inner(signer, 2)
  // Protobuf leaves out a number that is zero:
  const sequence = signer.get(3) ?? BigInt(0)
  return typeof sequence === 'bigint' ? sequence.toString() : undefined
}

// ---------------------------------------------------------------------------
// Bitcoin and the chains made from it: version, inputs, outputs

/** Reads up to the outputs. */
function readCoins(tx: Bytes): { coins: string[]; hasWitness: boolean } {
  tx.take(4) // the version
  let count = tx.count()
  // No inputs and a 1 say that witnesses follow the outputs:
  const hasWitness = count === 0 && tx.byte() === 1
  if (hasWitness) count = tx.count()
  const coins: string[] = []
  while (coins.length < count) {
    const txid = Buffer.from(tx.take(32)).reverse().toString('hex')
    coins.push(`${txid}:${tx.take(4).readUInt32LE()}`)
    tx.take(tx.count()) // the script
    tx.take(4) // the input's sequence
  }
  return { coins, hasWitness }
}

/** The coins a signed transaction spends, or undefined when unreadable. */
export function signedCoins(signedTx: string): string[] | undefined {
  try {
    const tx = fromHex(signedTx)
    const { coins } = readCoins(tx)
    return coins.length > 0 && tx.left > 0 ? coins : undefined
  } catch {
    // It ran past the end of the bytes.
  }
}

/** What a signed transaction pays, and to what script. */
export interface SignedOutput {
  amount: bigint
  script: Buffer
}

/** Its outputs, and the size that its fee is counted by. */
export function signedOutputs(
  signedTx: string
): { outputs: SignedOutput[]; vbytes: number } | undefined {
  try {
    const tx = fromHex(signedTx)
    const whole = tx.left
    const { hasWitness } = readCoins(tx)
    const count = tx.count()
    const outputs: SignedOutput[] = []
    while (outputs.length < count) {
      const amount = tx.take(8).readBigUInt64LE()
      outputs.push({ amount, script: tx.take(tx.count()) })
    }
    // The witnesses, and behind them the four bytes of the lock time:
    const witness = tx.left - 4
    if (count === 0 || (hasWitness ? witness <= 0 : witness !== 0)) return
    // With the two bytes that announce them, they count a quarter:
    const cheap = hasWitness ? witness + 2 : 0
    return { outputs, vbytes: Math.ceil(whole - (cheap * 3) / 4) }
  } catch {
    // It ran past the end of the bytes.
  }
}
