import type { EngineClient, RouteName } from '../engineClient'

/** One call of each route, by its name. */
export const EACH_ROUTE: Record<
  RouteName,
  (engine: EngineClient) => Promise<unknown>
> = {
  touch: async engine => {
    await engine.touch()
  },
  resync: async engine => {
    await engine.resync('spend')
  },
  currencyWallets: async engine => await engine.currencyWallets(),
  wallet: async engine => await engine.wallet('spend'),
  walletTokens: async engine => await engine.walletTokens('spend'),
  balanceMap: async engine => await engine.balances('spend'),
  getAddresses: async engine => await engine.addresses('spend'),
  getNumTransactions: async engine =>
    await engine.countTransactions('spend', 'base-usdcId'),
  getTransactions: async engine =>
    await engine.transactions({
      walletId: 'spend',
      tokenId: 'base-usdcId',
      since: new Date(0)
    }),
  ratesQuery: async engine =>
    await engine.rates([{ pluginId: 'base', tokenId: null }]),
  getMaxSpendable: async engine =>
    await engine.maxSpendable('spend', {
      tokenId: 'base-usdcId',
      spendTargets: [{ publicAddress: 'payee' }],
      memos: [{ type: 'text', value: 'memo' }]
    }),
  makeSpend: async engine =>
    await engine.makeSpend('spend', {
      tokenId: 'base-usdcId',
      spendTargets: [{ publicAddress: 'payee', nativeAmount: '1' }],
      memos: [{ type: 'text', value: 'memo' }],
      networkFeeOption: 'custom',
      customNetworkFee: { satPerByte: '1.5' }
    }),
  sweepPrivateKeys: async engine => await engine.sweep('spend', ['paper']),
  signTx: async engine => await engine.sign('tx'),
  broadcastTx: async engine => await engine.broadcast('tx', 60000),
  saveTx: async engine => {
    await engine.save('tx')
  },
  createCurrencyWallet: async engine =>
    await engine.createWallet({
      walletType: 'wallet:base',
      name: 'made',
      importText: 'seed words'
    }),
  renameWallet: async engine => {
    await engine.rename('spend', 'another name')
  },
  changeWalletStates: async engine => {
    await engine.setArchived('spend', true)
  },
  changeEnabledTokenIds: async engine => {
    await engine.enableTokens('spend', ['base-usdcId'])
  },
  getRawPrivateKey: async engine => await engine.rawPrivateKey('spend')
}
