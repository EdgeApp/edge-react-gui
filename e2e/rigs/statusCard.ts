import type { EdgeE2eContext } from '../core/context'
import type { ControlClient } from '../core/control'
import { cleanUp } from './cleanUp'

type CouchDoc = Parameters<ControlClient['putDocs']>[1][number]

/** The info server's own database and its document of the cards on a wallet's scene. */
const INFO_DATA = 'info_data'
const CARDS_DOC = 'assetStatusCards2'
/** The app's id on the info server, where its configuration names no other. */
const DEFAULT_APP = 'edge'

/** What the app needs to draw a card at any time, and no more. */
function cardSaying(message: string): object {
  const look = {
    backgroundGradientColors: ['#354d50', '#1ea27b'],
    backgroundGradientStart: { x: 0, y: 0 },
    backgroundGradientEnd: { x: 1, y: 1 },
    imageUri: ''
  }
  return {
    localeMessages: { en_US: message },
    background: { darkMode: look, lightMode: look },
    startIsoDate: '2020-01-01T00:00:00.000Z',
    endIsoDate: '2100-01-01T00:00:00.000Z',
    dismissable: true
  }
}

/** A key that no app has. */
const RELOAD_KEY = { apiKey: 'e2e-status-card', apiSecret: '00' }

/**
 * Has the stack's info server give these assets a status card each, and no
 * other asset any. Answers the steps, for `cleanUp`, that put the server's own
 * cards back and have it read them. The app reads the cards as it starts, so
 * call this before the launch.
 *
 * Each of the server's processes picks up a changed document in its own time
 * (github.com/EdgeApp/edge-info-server/issues/179), and until then an
 * app gets the old cards from it. All of them read it before they listen, so a
 * key is made and deleted to restart them, for as long as that issue is open.
 * Making the key restarts the info server alone. Deleting it restarts the login
 * server too, and so does making it where an earlier run left it behind, so
 * call this before the account is made.
 */
export async function giveStatusCards(
  ctx: EdgeE2eContext,
  messages: Record<string, string>
): Promise<Array<() => Promise<void>>> {
  const { control } = ctx.stack
  const [own] = await control.find(INFO_DATA, { _id: CARDS_DOC })
  const data = (own?.data ?? {}) as Record<string, unknown>
  const cards = Object.fromEntries(
    Object.entries(messages).map(([pluginId, message]) => [
      pluginId,
      [cardSaying(message)]
    ])
  )
  const apps = new Set([DEFAULT_APP, ...Object.keys(data)])
  const putBack = async (): Promise<void> => {
    if (own == null) {
      await control.removeDocs(INFO_DATA, [CARDS_DOC])
      return
    }
    const { _rev, ...doc }: CouchDoc = own
    await control.putDocs(INFO_DATA, [doc as CouchDoc])
  }
  const undo = [
    putBack,
    async () => {
      await control.deleteApiKey(RELOAD_KEY.apiKey)
    }
  ]
  try {
    await control.putDocs(INFO_DATA, [
      {
        _id: CARDS_DOC,
        data: Object.fromEntries([...apps].map(app => [app, cards]))
      }
    ])
    await control.createApiKey(RELOAD_KEY)
  } catch (error: unknown) {
    // A write may have been stored though its reply was lost, and the key is
    // stored before the restart that can fail:
    await cleanUp(ctx, false, undo)
    throw error
  }
  return undo
}
