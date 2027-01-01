import { damageAccountDatabases, type EdgeDatabaseDamage } from 'edge-core-js'
import { sprintf } from 'sprintf-js'

import { lstrings } from '../locales/strings'

/**
 * Follows an `edge://e2e/database` link: damages the account databases on
 * this device, or only counts them, so an end-to-end test can log in over
 * broken files. Returns what to tell the user.
 *
 * Only a build with `ENABLE_E2E_STACKS` parses the link, and only such a
 * build has the core's native code for it: every other one rejects the call.
 */
export async function damageDatabasesFromLink(
  damage: EdgeDatabaseDamage,
  loggedIn: boolean
): Promise<{ title: string; message: string }> {
  // A login holds its database open, and would write over the damage:
  if (loggedIn) {
    return {
      title: lstrings.e2e_database_refused_title,
      message: lstrings.e2e_database_refused_message
    }
  }
  try {
    const { files, marked } = await damageAccountDatabases(damage)
    return {
      title: lstrings.e2e_database_title,
      message: sprintf(
        lstrings.e2e_database_message_2s,
        String(files),
        String(marked)
      )
    }
  } catch (error: unknown) {
    return {
      title: lstrings.e2e_database_failed_title,
      message: error instanceof Error ? error.message : String(error)
    }
  }
}
