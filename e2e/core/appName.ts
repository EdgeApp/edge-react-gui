import { HarnessError } from './result'

/**
 * Edge's own app ids: the develop build's and the store app's. The runner has
 * the ids and names too (`DEVELOP_APP` and `PRODUCTION_APP` in
 * `runner/compositions/build/mason.ts`, `CHOOSER_DEVELOP_APP` and
 * `CHOOSER_PRODUCTION_APP` in `runner/apps.ts`), but `core` may not import
 * the runner, so a changed id or name is changed in both.
 */
export const DEVELOP_APP_ID = 'app.edge.develop'
export const PRODUCTION_APP_ID = 'co.edgesecure.app'

const APP_NAMES: Record<string, string> = {
  [DEVELOP_APP_ID]: 'Edge Develop',
  [PRODUCTION_APP_ID]: 'Edge'
}

/** The name the phone itself shows for an installed Edge app. */
export function edgeAppName(appId: string): string {
  const name = APP_NAMES[appId]
  if (name == null) throw new HarnessError(`No app name is known for ${appId}`)
  return name
}
