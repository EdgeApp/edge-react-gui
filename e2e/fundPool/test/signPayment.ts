// Payments signed by the libraries the plugins sign with, resolved as the
// plugins' own package resolves them, with keys made on the spot. So the bytes
// have each chain's real form, and a new plugin version brings its own.

import { randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'

const plugins = createRequire(
  require.resolve('edge-currency-accountbased/package.json')
)

function lazily<T>(make: () => T): () => T {
  let made: { value: T } | undefined
  return () => (made ??= { value: make() }).value
}

const xrp = lazily(() => {
  const { Wallet } = plugins('xrpl')
  return { from: Wallet.generate(), to: Wallet.generate().address }
})

/** As `RippleEngine.signTx` does. A token's amount has a code and an issuer. */
export function signXrp(
  sequence: number,
  opts: { token?: boolean; tag?: number } = {}
): { signedTx: string; txid: string } {
  const { from, to } = xrp()
  const { tx_blob: signedTx, hash } = from.sign({
    TransactionType: 'Payment',
    Account: from.address,
    Destination: to,
    DestinationTag: opts.tag,
    Amount:
      opts.token === true
        ? {
            currency: '524C555344000000000000000000000000000000',
            issuer: to,
            value: '1.5'
          }
        : '1000000',
    Fee: '12',
    Flags: 0,
    Sequence: sequence,
    LastLedgerSequence: 99000020
  })
  return { signedTx, txid: hash.toLowerCase() }
}

const stellar = lazily(() => {
  const sdk = plugins('@stellar/stellar-sdk')
  return { sdk, from: sdk.Keypair.random(), to: sdk.Keypair.random() }
})

/** As `StellarEngine.makeSpend` and `signTx` do. */
export function signStellar(sequence: string, memo?: string): string {
  const { sdk, from, to } = stellar()
  // The account's last number: the builder takes the next one.
  const last = (BigInt(sequence) - BigInt(1)).toString()
  const builder = new sdk.TransactionBuilder(
    new sdk.Account(from.publicKey(), last),
    { fee: '100', networkPassphrase: sdk.Networks.PUBLIC }
  )
    .setTimeout(sdk.TimeoutInfinite)
    .addOperation(
      sdk.Operation.payment({
        destination: to.publicKey(),
        asset: sdk.Asset.native(),
        amount: '1'
      })
    )
  if (memo != null) builder.addMemo(sdk.Memo.text(memo))
  const transaction = builder.build()
  transaction.sign(from)
  return transaction.toXdr()
}

const cosmos = lazily(() => {
  const { makeAuthInfoBytes, encodePubkey } = plugins('@cosmjs/proto-signing')
  const { encodeSecp256k1Pubkey } = plugins('@cosmjs/amino')
  const { TxBody, TxRaw } = plugins('cosmjs-types/cosmos/tx/v1beta1/tx')
  const { MsgSend } = plugins('cosmjs-types/cosmos/bank/v1beta1/tx')
  const pubkey = encodePubkey(
    encodeSecp256k1Pubkey(Buffer.concat([Buffer.from([2]), randomBytes(32)]))
  )
  return { makeAuthInfoBytes, pubkey, TxBody, TxRaw, MsgSend }
})

/** As `CosmosEngine.signTx` does. */
export function signCosmos(sequence: number, memo = ''): string {
  const { makeAuthInfoBytes, pubkey, TxBody, TxRaw, MsgSend } = cosmos()
  const bodyBytes = TxBody.encode(
    TxBody.fromPartial({
      messages: [
        {
          typeUrl: '/cosmos.bank.v1beta1.MsgSend',
          value: MsgSend.encode(
            MsgSend.fromPartial({
              fromAddress: 'from',
              toAddress: 'to',
              amount: [{ denom: 'uatom', amount: '1' }]
            })
          ).finish()
        }
      ],
      memo
    })
  ).finish()
  const authInfoBytes = makeAuthInfoBytes(
    [{ pubkey, sequence }],
    [{ denom: 'uatom', amount: '500' }],
    100000,
    undefined,
    undefined,
    1
  )
  const raw = TxRaw.encode(
    TxRaw.fromPartial({
      bodyBytes,
      authInfoBytes,
      signatures: [randomBytes(64)]
    })
  ).finish()
  return Buffer.from(raw).toString('hex').toUpperCase()
}

const altcoin = lazily(() => {
  const { Transaction } = createRequire(
    require.resolve('edge-currency-plugins/package.json')
  )('altcoin-js')
  return Transaction
})

/** The script of a wrapped address, which a wallet of Edge's has at first. */
export const wrappedScript = (): Buffer =>
  Buffer.from(`a914${randomBytes(20).toString('hex')}87`, 'hex')

/**
 * The bytes of a payment that spends these coins, each `<txid>:<index>`, as
 * the UTXO plugins' library writes them. Nobody checks its signatures.
 */
export function signCoins(
  coins: string[],
  amount: bigint,
  opts: {
    segwit?: boolean
    scriptBytes?: number
    change?: bigint
    script?: Buffer
  } = {}
): string {
  const { segwit = true, scriptBytes = 23, change = BigInt(0) } = opts
  const Transaction = altcoin()
  const tx = new Transaction()
  tx.version = 2
  for (const [i, coin] of coins.entries()) {
    const [txid, index] = coin.split(':')
    tx.addInput(Buffer.from(txid, 'hex').reverse(), Number(index))
    tx.setInputScript(i, randomBytes(scriptBytes))
    if (segwit) tx.setWitness(i, [randomBytes(71), randomBytes(33)])
  }
  tx.addOutput(opts.script ?? wrappedScript(), Number(amount))
  if (change > 0) tx.addOutput(wrappedScript(), Number(change))
  return tx.toHex()
}
