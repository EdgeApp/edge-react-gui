import { printJson } from '../client/output'
import { command, requireSession } from '../command'
import { parseCommandArgs } from '../commandArgs'
import { accountPath } from './paths'

/**
 * One command over two routes: reading with no flag, writing with one. That
 * dispatch is why this is hand-written rather than generated.
 */
const localSettingsCmd = command(
  'local-settings',
  {
    usage: 'local-settings [--spam-filter-on=true|false] [--nickname=<name>]',
    needsSession: true
  },
  async (ctx, argv) => {
    const args = parseCommandArgs(localSettingsCmd, argv, {
      flags: { 'spam-filter-on': 'boolean', nickname: 'string' }
    })
    const sessionId = requireSession(ctx)
    // Optional on the route, so a `boolean` flag: `--spam-filter-on` and
    // `--spam-filter-on=false` both work, and leaving it out changes nothing.
    const spamFilterOn = args.booleanGiven('spam-filter-on')
      ? args.boolean('spam-filter-on')
      : undefined
    const nickname = args.string('nickname')

    if (spamFilterOn == null && nickname == null) {
      printJson(await ctx.client.get(accountPath(sessionId, '/local-settings')))
      return
    }
    printJson(
      await ctx.client.post(accountPath(sessionId, '/change-local-settings'), {
        ...(spamFilterOn == null ? {} : { spamFilterOn }),
        ...(nickname == null ? {} : { nickname })
      })
    )
  }
)
