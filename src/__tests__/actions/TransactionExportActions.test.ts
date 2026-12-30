import { expect, test } from '@jest/globals'
import type { EdgeTransaction } from 'edge-core-js'
import fs from 'fs'

import {
  exportTransactionsToBitwave,
  exportTransactionsToCSVInner,
  exportTransactionsToQBO
} from '../../util/txExport'

const csvResult = fs.readFileSync('./src/__tests__/exportCsvResult.csv', {
  encoding: 'utf8'
})
const qboResult = fs.readFileSync('./src/__tests__/exportQboResult.qbo', {
  encoding: 'utf8'
})
const bitwaveResult = fs.readFileSync(
  './src/__tests__/exportBitwaveResult.csv',
  { encoding: 'utf8' }
)

const BITWAVE_ACCOUNT_ID = 'pgM8cDt7bySnWTzs2MyI'

const edgeTxs: EdgeTransaction[] = [
  {
    blockHeight: 500000,
    currencyCode: 'BTC',
    date: 1524476980,
    deviceDescription: 'iphone12',
    isSend: false,
    memos: [],
    metadata: {
      name: 'Crazy Person',
      category: 'Income:Mo Money',
      exchangeAmount: { 'iso:USD': 12000.45 },
      notes: 'Hell yeah! Thanks for the fish <<&&>>'
    },
    nativeAmount: '123000000',
    networkFee: '1000',
    networkFees: [],
    ourReceiveAddresses: ['receiveaddress1', 'receiveaddress2'],
    parentNetworkFee: '10002',
    signedTx: '298t983y4t983y4t93y4g98oeshfgi4t89w394t',
    tokenId: null,
    txid: 'txid1',
    walletId: ''
  },
  {
    blockHeight: 500000,
    currencyCode: 'BTC',
    date: 1524576980,
    deviceDescription: 'iphone12',
    isSend: true,
    memos: [],
    metadata: {
      name: 'Crazy Person 2',
      category: 'Expense:Less Money',
      exchangeAmount: { 'iso:USD': 36001.45 },
      notes: 'Hell yeah! Here\'s a fish"'
    },
    nativeAmount: '-321000000',
    networkFee: '2000',
    networkFees: [],
    ourReceiveAddresses: ['receiveaddress3', 'receiveaddress4'],
    parentNetworkFee: '20001',
    signedTx: 'fiuwh34f98h3tiuheirgserg',
    tokenId: null,
    txid: 'txid2',
    walletId: ''
  },
  {
    blockHeight: 500000,
    currencyCode: 'BTC',
    date: 1524676980,
    deviceDescription: 'iphone12',
    memos: [],
    metadata: {
      name: 'Transfer',
      category: 'Transfer:Edge',
      exchangeAmount: { 'iso:USD': 36001.45 },
      notes: ''
    },
    nativeAmount: '-321000000',
    networkFee: '2000',
    networkFees: [],
    ourReceiveAddresses: ['receiveaddress3', 'receiveaddress4'],
    isSend: false,
    signedTx: 'fiuwh34f98h3tiuheirgserg',
    tokenId: null,
    txid: 'txid3',
    walletId: ''
  },
  {
    blockHeight: 500000,
    currencyCode: 'BTC',
    date: 1524776980,
    deviceDescription: 'iphone12',
    memos: [],
    metadata: {
      name: 'Transfer but actually income',
      category: 'Transfer:Edge',
      exchangeAmount: { 'iso:USD': 36001.45 },
      notes: ''
    },
    nativeAmount: '321000000',
    networkFee: '2000',
    networkFees: [],
    ourReceiveAddresses: ['receiveaddress3', 'receiveaddress4'],
    isSend: true,
    signedTx: 'fiuwh34f98h3tiuheirgserg',
    tokenId: null,
    txid: 'txid4',
    walletId: ''
  },
  {
    blockHeight: 500000,
    currencyCode: 'USDC',
    date: 1524876980,
    deviceDescription: 'iphone12',
    isSend: true,
    memos: [],
    metadata: {
      name: 'Transfer but no fee',
      category: 'Transfer:Edge',
      exchangeAmount: { 'iso:USD': 36001.45 },
      notes: ''
    },
    nativeAmount: '-321000000',
    networkFee: '0',
    networkFees: [],
    ourReceiveAddresses: ['receiveaddress3', 'receiveaddress4'],
    parentNetworkFee: '20001',
    signedTx: 'fiuwh34f98h3tiuheirgserg',
    tokenId: 'usdc_contract_address',
    txid: 'txid4',
    walletId: ''
  },
  {
    blockHeight: 500000,
    currencyCode: 'BTC',
    date: 1524976980,
    deviceDescription: 'iphone12',
    memos: [],
    metadata: {
      name: 'Transfer but no fiat amount',
      category: 'Transfer:Edge',
      exchangeAmount: { 'iso:USD': 0 },
      notes: ''
    },
    nativeAmount: '-321000000',
    networkFee: '2000',
    networkFees: [],
    ourReceiveAddresses: ['receiveaddress3', 'receiveaddress4'],
    isSend: true,
    signedTx: 'fiuwh34f98h3tiuheirgserg',
    tokenId: null,
    txid: 'txid5',
    walletId: ''
  },
  {
    blockHeight: 500000,
    currencyCode: 'BTC',
    date: 1525076980,
    deviceDescription: 'iphone12',
    isSend: true,
    memos: [],
    metadata: undefined,
    nativeAmount: '-321000000',
    networkFee: '2000',
    networkFees: [],
    ourReceiveAddresses: ['receiveaddress3', 'receiveaddress4'],
    signedTx: 'fiuwh34f98h3tiuheirgserg',
    tokenId: null,
    txid: 'txid6',
    walletId: ''
  }
]

test('export CSV matches reference data', function () {
  const out = exportTransactionsToCSVInner(
    [...edgeTxs],
    'BTC',
    'iso:USD',
    '100'
  )
  expect(out).toEqual(csvResult)
})

test('export CSV labels a token with its own denomination', function () {
  // The column an accounting importer uses to disambiguate `AMT_ASSET`.
  // The export writes the denomination it is given rather than matching the
  // multiplier against `wallet.currencyInfo.denominations`, the *chain's*
  // list, which would label every 18-decimal ERC-20 `DENOMINATION=ETH` and
  // match nothing for a 6-decimal token such as USDC. The scene and
  // `edge-cli get-transactions` both pass the denomination they were given,
  // so they write the same label for the same wallet, token and range.
  const out = exportTransactionsToCSVInner(
    [...edgeTxs],
    'DAI',
    'iso:USD',
    '1000000000000000000',
    'DAI'
  )
  expect(out).toContain('"DENOMINATION"')
  expect(out).toContain('"DAI"')
  expect(out).not.toContain('"ETH"')

  // And a unit the user chose, which is what `selectDisplayDenom` answers.
  const inBits = exportTransactionsToCSVInner(
    [...edgeTxs],
    'BTC',
    'iso:USD',
    '100',
    'bits'
  )
  expect(inBits).toContain('"bits"')
})

test('export QBO matches reference data', function () {
  const out = exportTransactionsToQBO(
    [...edgeTxs],
    'iso:USD',
    '100',
    1524578071304
  )
  expect(out).toEqual(qboResult)
})

test('export QBO keeps its declared charset', function () {
  // The header says `ENCODING:USASCII` / `CHARSET:1252`, which is what
  // accounting importers expect, so the bytes have to match it. A payee or
  // memo holds anything a dapp, `--metadata` or the engine's localized prose
  // puts there, so everything outside printable ASCII is escaped as a
  // numeric reference. Declaring `ENCODING:UNICODE` instead would change the
  // format of every export and is not unambiguously UTF-8 in OFX 1.x.
  const out = exportTransactionsToQBO(
    [
      {
        ...edgeTxs[0],
        metadata: {
          name: 'Café Münster — naïve',
          notes: 'Überweisung ✓',
          category: 'Expense:Food'
        }
      }
    ],
    'iso:USD',
    '100',
    1524578071304
  )
  expect(out).toContain('ENCODING:USASCII')
  expect(out).toContain('CHARSET:1252')
  // Every byte inside the printable-ASCII range, so the declaration is true.
  // eslint-disable-next-line no-control-regex
  expect(/[^\x09\x0a\x0d\x20-\x7e]/.test(out)).toBe(false)
  // And the original characters are recoverable, as numeric references.
  expect(out).toContain('Caf&#233;')
  expect(out).toContain('M&#252;nster')
  expect(out).toContain('&#8212;')
})

test('export QBO escapes characters outside the BMP', function () {
  // Every character in the case above is BMP, so all of them survive a
  // pattern that walks UTF-16 code units. An emoji does not: without the `u`
  // flag `codePointAt(0)` sees half a surrogate pair and 🍕 comes out as
  // `&#55356;&#57173;`, two lone surrogates, which are not characters in
  // SGML, XML or OFX, so an importer could not recover the original. An
  // emoji in a payee or memo is ordinary: a dapp sets it through
  // `edgeProvider`, `--metadata` takes any string, and the notes field is
  // free text.
  const out = exportTransactionsToQBO(
    [
      {
        ...edgeTxs[0],
        metadata: { name: 'Tip 🍕', notes: 'thanks 🙏', category: 'Expense' }
      }
    ],
    'iso:USD',
    '100',
    1524578071304
  )
  // The real code points, not surrogate halves.
  expect(out).toContain('&#127829;')
  expect(out).toContain('&#128591;')
  expect(out).not.toContain('&#55356;')
  expect(out).not.toContain('&#55357;')
  // eslint-disable-next-line no-control-regex
  expect(/[^\x09\x0a\x0d\x20-\x7e]/.test(out)).toBe(false)
})

test('export Bitwave matches reference data', async function () {
  const out = await exportTransactionsToBitwave(
    BITWAVE_ACCOUNT_ID,
    [...edgeTxs],
    'BTC',
    '100'
  )
  expect(out).toEqual(bitwaveResult)
})

/**
 * Splits one CSV row into its fields, unwrapping quoted values and their
 * doubled-quote escapes.
 */
function parseCsvRow(row: string): string[] {
  const fields: string[] = []
  let field = ''
  let quoted = false
  for (let i = 0; i < row.length; i++) {
    const char = row[i]
    if (quoted) {
      if (char !== '"') field += char
      else if (row[i + 1] === '"') {
        field += '"'
        i++
      } else quoted = false
    } else if (char === '"') quoted = true
    else if (char === ',') {
      fields.push(field)
      field = ''
    } else field += char
  }
  fields.push(field)
  return fields
}

// Bitwave column letters, as the importer numbers them:
const COLUMN_A_ID = 0
const COLUMN_G_FEE = 6
const COLUMN_H_FEE_TICKER = 7
const COLUMN_I_TIME = 8
const COLUMN_J_BLOCKCHAIN_ID = 9
const COLUMN_K_MEMO = 10
const COLUMN_M_ACCOUNT_ID = 12
const COLUMN_R_DESCRIPTION = 17
const COLUMN_V_CUSTOM_METADATA1 = 21
const COLUMN_W_CUSTOM_METADATA2 = 22

async function exportBitwaveRows(
  accountId: string = BITWAVE_ACCOUNT_ID,
  txs: EdgeTransaction[] = edgeTxs
): Promise<string[][]> {
  const out = await exportTransactionsToBitwave(
    accountId,
    [...txs],
    'BTC',
    '100'
  )
  const [header, ...rows] = out.split('\n').filter(row => row !== '')

  // Guard the column letters this suite asserts on, so a reordered row object
  // fails here rather than silently invalidating every assertion below:
  const headerFields = parseCsvRow(header)
  expect(headerFields[COLUMN_A_ID]).toEqual('id')
  expect(headerFields[COLUMN_G_FEE]).toEqual('fee')
  expect(headerFields[COLUMN_H_FEE_TICKER]).toEqual('feeTicker')
  expect(headerFields[COLUMN_I_TIME]).toEqual('time')
  expect(headerFields[COLUMN_J_BLOCKCHAIN_ID]).toEqual('blockchainId')
  expect(headerFields[COLUMN_K_MEMO]).toEqual('memo')
  expect(headerFields[COLUMN_M_ACCOUNT_ID]).toEqual('accountId')
  expect(headerFields[COLUMN_R_DESCRIPTION]).toEqual('description')
  expect(headerFields[COLUMN_V_CUSTOM_METADATA1]).toEqual(
    'metadata:myCustomMetadata1'
  )
  expect(headerFields[COLUMN_W_CUSTOM_METADATA2]).toEqual(
    'metadata:myCustomMetadata2'
  )

  expect(rows.length).toBeGreaterThan(0)
  return rows.map(parseCsvRow)
}

test('export Bitwave leaves the fee columns blank', async function () {
  for (const fields of await exportBitwaveRows()) {
    expect(fields[COLUMN_G_FEE]).toEqual('')
    expect(fields[COLUMN_H_FEE_TICKER]).toEqual('')
  }
})

test('export Bitwave duplicates the description into custom metadata 2', async function () {
  for (const fields of await exportBitwaveRows()) {
    expect(fields[COLUMN_W_CUSTOM_METADATA2]).toEqual(
      fields[COLUMN_R_DESCRIPTION]
    )
  }
})

test('export Bitwave writes ISO 8601 UTC timestamps', async function () {
  const rows = await exportBitwaveRows()
  for (const fields of rows) {
    expect(fields[COLUMN_I_TIME]).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/
    )
  }
  // The first transaction's date is 1524476980 (2018-04-23T09:49:40Z):
  expect(rows[0][COLUMN_I_TIME]).toEqual('2018-04-23T09:49:40Z')
})

test('export Bitwave preserves the account id exactly', async function () {
  for (const fields of await exportBitwaveRows()) {
    expect(fields[COLUMN_M_ACCOUNT_ID]).toEqual(BITWAVE_ACCOUNT_ID)
  }
})

/**
 * The id has to be unique across all wallets, even for the two sides of a
 * transfer between two accounts in one Bitwave ledger.
 */
test('C779561: export Bitwave gives each row its own id and keeps its notes', async function () {
  const toAddress = 'bc1qreceiver'
  const sent: EdgeTransaction = {
    ...edgeTxs[1],
    metadata: {
      name: 'Rent',
      category: 'Expense:Housing',
      notes: 'November, flat 4'
    },
    nativeAmount: '-50001000',
    networkFee: '1000',
    ourReceiveAddresses: [],
    spendTargets: [
      {
        currencyCode: 'BTC',
        memo: undefined,
        nativeAmount: '50000000',
        publicAddress: toAddress,
        uniqueIdentifier: undefined
      }
    ],
    txid: 'shared-txid'
  }
  const received: EdgeTransaction = {
    ...edgeTxs[0],
    nativeAmount: '50000000',
    // The receiving wallet names the fee too, though the sender paid it:
    networkFee: '1000',
    ourReceiveAddresses: [toAddress],
    txid: 'shared-txid'
  }
  // The same send to another address. A row names only the first address, and
  // that alone has to change the id:
  const sentElsewhere: EdgeTransaction = {
    ...sent,
    spendTargets: [
      { ...(sent.spendTargets ?? [])[0], publicAddress: 'bc1qother' }
    ]
  }

  // The same payment again, which only the transaction id tells apart:
  const sentAgain: EdgeTransaction = { ...sent, txid: 'second-txid' }

  const sender = await exportBitwaveRows('sender', [
    sent,
    sentElsewhere,
    sentAgain,
    edgeTxs[1]
  ])
  const receiver = await exportBitwaveRows('receiver', [received])
  const ids = [...sender, ...receiver].map(row => row[COLUMN_A_ID])
  expect(new Set(ids).size).toEqual(5)
  for (const id of ids) expect(id).toMatch(/^[0-9a-f]{16}$/)

  // Both sides still name the one chain transaction:
  expect(sender[0][COLUMN_J_BLOCKCHAIN_ID]).toEqual('shared-txid')
  expect(receiver[0][COLUMN_J_BLOCKCHAIN_ID]).toEqual('shared-txid')

  // A second export of the same row must not look like a new transaction:
  const again = await exportBitwaveRows('sender', [sent])
  expect(again[0][COLUMN_A_ID]).toEqual(sender[0][COLUMN_A_ID])

  expect(sender[0][COLUMN_V_CUSTOM_METADATA1]).toEqual('Expense:Housing')
  expect(sender[0][COLUMN_K_MEMO]).toEqual('November, flat 4')
})
