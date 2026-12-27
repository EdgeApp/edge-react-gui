// The fake engine as a process of its own, for trying the finished service by
// hand:
//
//   node -r sucrase/register e2e/fundPool/test/runFakeEngine.ts <pool.json> <port>
//
// It makes the wallets that the settings name, each with money, and writes the
// run files where the settings say. Every second its chains make a block and
// its wallets read them. The port, on this computer only, takes the test's
// side of it as JSON, one command a request:
//
//   {"do":"state"}                          what was called, sent and archived
//   {"do":"fault","route":r,"fault":f}      has the next call of a route go wrong
//   {"do":"pay","wallet":w,"to":a,"amount":n,"tokenId":t}   a lane's own payment
//   {"do":"give","pluginId":p,"to":a,"amount":n,"tokenId":t}   money from nowhere
//   {"do":"paperKey","key":k,"address":a}   what a lone key opens
//   {"do":"importedAddress","pluginId":p,"importText":t}
//   {"do":"hold","wallet":w,"on":true}      a wallet stops showing what it holds
//   {"do":"restart"}                        a new token and session

import { createServer } from 'node:http'

import { makePeriodicTask } from '../../../src/util/PeriodicTask'
import { readPoolConfig } from '../config'
import { realClock } from '../engineClient'
import { FakeEngine, importedAddress } from './fakeEngine'

const COIN = BigInt(1e12)
const TOKENS = BigInt(1e9)
const TOKEN_DECIMALS = 6

function command(fake: FakeEngine, input: any): unknown {
  const { tokenId = null, pluginId } = input
  switch (input.do) {
    case 'state':
      return {
        calls: fake.calls.reduce<Record<string, number>>(
          (counts, { route }) => ({
            ...counts,
            [route]: (counts[route] ?? 0) + 1
          }),
          {}
        ),
        strays: fake.strays,
        sent: [...fake.chains].flatMap(([chain, { txs }]) =>
          txs.map(({ txid, from, to, tokenId, amount }) => ({
            ...{ chain, txid, from, to, tokenId },
            amount: String(amount)
          }))
        ),
        archived: [...fake.wallets.values()]
          .filter(wallet => wallet.archived)
          .map(({ id }) => id)
      }
    case 'fault':
      fake.next(input.route, input.fault)
      return {}
    case 'pay': {
      const { address, pluginId } = fake.wallet(input.wallet)
      const amount = BigInt(input.amount)
      return {
        txid: fake
          .chain(pluginId)
          .pay({ from: address, to: input.to, amount, tokenId })
      }
    }
    case 'give':
      fake.chain(pluginId).add(input.to, tokenId, BigInt(input.amount))
      return {}
    case 'paperKey':
      fake.paperKeys.set(input.key, input.address)
      return {}
    case 'importedAddress':
      return { address: importedAddress(pluginId, input.importText) }
    case 'hold': {
      const { held } = fake.wallet(input.wallet)
      if (input.on === true) held.add('balance')
      else held.clear()
      return {}
    }
    case 'restart':
      fake.restart()
      return {}
    default:
      throw new Error('There is no such command')
  }
}

async function main(configPath: string, port: number): Promise<void> {
  const { chains, engineRunDir } = readPoolConfig(configPath)
  const fake = new FakeEngine({ runDir: engineRunDir, clock: realClock })
  for (const { pluginId, fundingWalletId, spendWallets, assets } of [
    ...chains.values()
  ]) {
    const tokens = [...assets].flatMap(([code, { tokenId }]) =>
      tokenId == null ? [] : [{ code, tokenId }]
    )
    for (const { code, tokenId } of tokens) {
      const name = `${pluginId} ${tokenId}`
      fake.tokens.set(name, { code, decimals: TOKEN_DECIMALS })
      fake.rates.set(name, 1)
    }
    const chain = fake.chain(pluginId)
    for (const id of [
      fundingWalletId,
      ...(spendWallets ?? []).map(({ walletId }) => walletId)
    ]) {
      const enabledTokenIds = tokens.map(({ tokenId }) => tokenId)
      const { address } = fake.addWallet({ id, pluginId, enabledTokenIds })
      // Two coins on a chain that has them, so two payments can differ:
      chain.add(address, null, COIN)
      chain.add(address, null, COIN)
      for (const tokenId of enabledTokenIds) chain.add(address, tokenId, TOKENS)
    }
  }
  await fake.start()
  fake.pollAll()
  makePeriodicTask(() => {
    for (const chain of fake.chains.values()) chain.mine()
    fake.pollAll()
  }, 1000).start()

  createServer((request, response) => {
    const parts: Buffer[] = []
    request.on('data', (part: Buffer) => parts.push(part))
    request.on('end', () => {
      try {
        const input = JSON.parse(Buffer.concat(parts).toString('utf8'))
        response.end(`${JSON.stringify(command(fake, input))}\n`)
      } catch (error) {
        response.statusCode = 400
        response.end(`${String(error)}\n`)
      }
    })
  }).listen(port, '127.0.0.1', () => {
    console.log('The fake engine runs')
  })
}

main(process.argv[2], Number(process.argv[3])).catch((error: unknown) => {
  console.error(String(error))
  process.exit(1)
})
