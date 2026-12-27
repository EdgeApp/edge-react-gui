import { makeMemoryDisklet } from 'disklet'
import type { EdgeDataStore } from 'edge-core-js'

/**
 * Keeps account data in memory. Like the core's data store, `getItem` rejects
 * when an item is missing.
 */
export const makeFakeDataStore = (): EdgeDataStore => {
  const disklet = makeMemoryDisklet()
  const list = async (folder?: string): Promise<string[]> =>
    Object.keys(await disklet.list(folder)).map(path =>
      path.replace(/^.*\//, '')
    )
  return {
    deleteItem: async (storeId, itemId) => {
      await disklet.delete(`${storeId}/${itemId}`)
    },
    deleteStore: async storeId => {
      await disklet.delete(storeId)
    },
    getItem: async (storeId, itemId) =>
      await disklet.getText(`${storeId}/${itemId}`),
    listItemIds: list,
    listStoreIds: list,
    setItem: async (storeId, itemId, value) => {
      await disklet.setText(`${storeId}/${itemId}`, value)
    }
  }
}
