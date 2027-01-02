// An app without an Edge account that asks for one type of wallet, for a
// scenario's `ctx.walletRequester()`. It is edge-core-js in this process,
// through the lobby and repo calls core keeps for the CLI and for tests:
//
//   - the lobby in its link takes handshakes, and it answers each with the
//     type and the id of a second lobby, which takes the wallets, as core's
//     `requestWalletShare` does. Or it holds its answers back until told to;
//   - redact.ts remembers the keys of what arrives before anything else is
//     done with it. No key leaves this file: a wallet is handed on as its type,
//     its name, and what writes and reads a file in it;
//   - each has a disk of its own in the run directory, so a file that one
//     reads and another wrote came from the sync server. It goes with the
//     scenario.

import { rmSync } from 'node:fs'
import { join } from 'node:path'

import {
  asArray,
  asMaybe,
  asObject,
  asString,
  asUnknown,
  asValue
} from 'cleaners'
import { base16, base64 } from 'rfc4648'

import { getInternalStuff } from '../../src/cli/engine/internal'
import { errorMessage } from '../../src/util/errorMessage'
import { walletRequestLinkOf } from '../core/appLinks'
import type {
  MakeWalletRequester,
  ReceivedWallet,
  WalletRequester
} from '../core/context'
import { CheckpointFailure, HarnessError } from '../core/result'
import type { OpenContext, OpenContextOptions } from '../core/worlds'
import { remember } from './redact'

/** What a phone sends to the lobby in the link. */
const asHandshake = asObject({ version: asValue(1), lobbyId: asString })

/** What a phone sends to the second lobby. */
const asSharedWallets = asObject({
  version: asValue(1),
  wallets: asArray(asObject({ type: asString, keys: asObject(asUnknown) }))
})
const asStorageKeys = asObject({
  dataKey: asString,
  name: asString,
  syncKey: asString
})

export interface WalletRequestersDeps
  extends Pick<OpenContextOptions, 'hosts' | 'key'> {
  openContext: OpenContext
  /** Where the disks go. */
  runDir: string
  log: (line: string) => void
}

/** One scenario's `ctx.walletRequester`, and the end of all it made. */
export interface WalletRequesters {
  walletRequester: MakeWalletRequester
  /** Stops asking, and removes the disks. None is made after. */
  close: () => Promise<void>
}

export function makeWalletRequesters(
  deps: WalletRequestersDeps
): WalletRequesters {
  const { hosts, key, log, openContext, runDir } = deps
  /** What undoes each step taken, in the order they were taken. */
  const cleanups: Array<() => Promise<void> | void> = []
  let closed = false
  let count = 0

  const checkOpen = (): void => {
    if (closed) throw new HarnessError('The scenario has ended')
  }

  return {
    async walletRequester(opts): Promise<WalletRequester> {
      const { displayName, holdAnswers = false, walletType } = opts
      checkOpen()
      const title = `wallet requester ${++count}`
      const path = join(runDir, `wallet-requester-${count}`)
      cleanups.push(() => {
        rmSync(path, { recursive: true, force: true, maxRetries: 3 })
      })
      const context = await openContext({
        hosts,
        key,
        log,
        onLog: () => {},
        path,
        pluginIds: []
      })
      cleanups.push(async () => {
        await context.close()
      })
      const internal = getInternalStuff(context)

      /** Opens a lobby, and hands on each reply once. */
      const openLobby = async (
        onReply: (reply: unknown) => void
      ): Promise<string> => {
        checkOpen()
        const lobby = await internal.makeLobby({})
        cleanups.push(() => {
          lobby.close()
        })
        lobby.on('error', error => {
          log(`${title}: ${errorMessage(error)}`)
        })
        let seen = 0
        lobby.watch('replies', () => {
          // Core lists a reply only after it has told of it:
          queueMicrotask(() => {
            while (seen < lobby.replies.length) {
              const reply = lobby.replies[seen++]
              rememberKeys(reply)
              onReply(reply)
            }
          })
        })
        return lobby.lobbyId
      }

      let received: ReceivedWallet[] | undefined
      let failure: CheckpointFailure | undefined
      const fail = (why: string): void => {
        failure ??= new CheckpointFailure(`The phone sent ${why}`)
      }

      const walletLobbyId = await openLobby(reply => {
        // Like core, this takes the first reply alone:
        if (received != null || failure != null) return
        try {
          received = readWallets(reply)
        } catch {
          // Not the cleaner's message, which may quote what it was given:
          fail('something other than storage wallets with their keys')
          return
        }
        log(
          `${title}: received ${received
            .map(({ name, type }) => `${type} "${name}"`)
            .join(', ')}`
        )
      })

      const readWallets = (reply: unknown): ReceivedWallet[] => {
        return asSharedWallets(reply).wallets.map(({ keys, type }) => {
          const { dataKey, name, syncKey } = asStorageKeys(keys)
          const syncBytes = base64.parse(syncKey)
          const dataBytes = base64.parse(dataKey)
          const disklet = internal.getRepoDisklet(syncBytes, dataBytes)
          // The caller may use the wallet much later, or never:
          disklet.catch(() => {})
          return {
            type,
            name,
            async writeFile(path, text) {
              await (await disklet).setText(path, text)
              await internal.syncRepo(syncBytes)
            },
            async readFile(path) {
              await internal.syncRepo(syncBytes)
              return await (await disklet).getText(path)
            }
          }
        })
      }

      /** The phones' lobbies that wait for an answer; none once it answers. */
      let held: string[] | undefined = holdAnswers ? [] : undefined
      const answer = (lobbyId: string): void => {
        internal
          .fetchLobbyRequest(lobbyId)
          .then(async request => {
            await internal.sendLobbyReply(lobbyId, request, {
              version: 1,
              lobbyId: walletLobbyId,
              displayName,
              walletType
            })
            log(`${title}: answered a handshake`)
          })
          .catch((error: unknown) => {
            // The phone may have given up, and may ask again:
            log(`${title}: could not answer: ${errorMessage(error)}`)
          })
      }

      const handshakeLobbyId = await openLobby(reply => {
        let handshake: ReturnType<typeof asHandshake>
        try {
          handshake = asHandshake(reply)
        } catch {
          fail('something other than a handshake')
          return
        }
        if (held == null) {
          answer(handshake.lobbyId)
        } else {
          held.push(handshake.lobbyId)
          log(`${title}: holds back an answer`)
        }
      })

      return {
        uri: walletRequestLinkOf(handshakeLobbyId, displayName),
        answer() {
          const waiting = held ?? []
          held = undefined
          for (const lobbyId of waiting) answer(lobbyId)
        },
        received() {
          if (failure != null) throw failure
          return received
        }
      }
    },

    async close() {
      closed = true
      // The last step first, so no disk goes while core may write there:
      for (const cleanup of cleanups.splice(0).reverse()) {
        try {
          await cleanup()
        } catch (error: unknown) {
          log(`a wallet requester did not close: ${errorMessage(error)}`)
        }
      }
    }
  }
}

/**
 * Has the keys of any wallets in a reply hidden in every line from now on. A
 * name is no key, and the log must show it.
 */
function rememberKeys(reply: unknown): void {
  for (const { keys } of asMaybe(asSharedWallets)(reply)?.wallets ?? []) {
    const { name, ...secrets } = keys
    remember(secrets)
    // The sync server has the key in its path, in hexadecimal:
    const { syncKey } = secrets
    if (typeof syncKey !== 'string') continue
    try {
      remember(base16.stringify(base64.parse(syncKey)).toLowerCase())
    } catch {
      // Not base64, which is refused where the wallet is read.
    }
  }
}
