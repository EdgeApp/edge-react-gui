import {
  asBoolean,
  asEither,
  asObject,
  asOptional,
  asString,
  asValue
} from 'cleaners'

import {
  readLocalAccountSettingsForWrite,
  readLocalAccountSettingsOrDefaults,
  writeLocalAccountSettingsToDisk
} from '../../../util/localAccountSettings'
import { serializeByKey } from '../../../util/serializeByKey'
import { doc } from '../doc'
import { engineError, errorMessage } from '../errors'
import { route } from '../route'
import { getAccount } from './helpers'

const SPAM_FILTER_DOC =
  'Hide spam transactions in `get-transactions` results. Defaults to `true`, ' +
  'matching the GUI. The filter hides rows; it never changes stored metadata.'

const NICKNAME_DOC =
  'A stored name for this account, for a caller that wants somewhere to keep ' +
  'one. Arbitrary — it need not be a real name. Empty until one is set.\n\n' +
  'Nothing here reads it. The wallet-share commands take their name from ' +
  '`--display-name` on the call itself, so a caller that wants this value ' +
  'sent must read it and pass it. Setting it changes no other behavior.'

/** Every device-local setting. New ones are added as fields here. */
const asLocalSettings = asObject({
  spamFilterOn: doc(asBoolean, SPAM_FILTER_DOC),
  nickname: doc(asString, NICKNAME_DOC)
})

/** A write names only the settings it means to change. */
const asLocalSettingsPatch = asObject({
  spamFilterOn: asOptional(doc(asBoolean, SPAM_FILTER_DOC)),
  nickname: asOptional(doc(asString, NICKNAME_DOC))
})

/**
 * The same settings, plus whether they are the user's.
 *
 * The read is lenient, so a `Settings.json` that is *there* and cannot be
 * read answers `{ spamFilterOn: true }`, the cleaner's default,
 * indistinguishable from a user who really has the filter on.
 * `localAccountSettings`' own rule is that "a caller that caches must not
 * then mark itself authoritative", and the GUI applies it; `trusted` is what
 * lets a REST caller apply it too.
 */
const asLocalSettingsRead = asObject({
  ...asLocalSettings.shape,
  trusted: doc(
    asBoolean,
    'False when `Settings.json` is present and could not be read, in which case every value here is a default rather than the user\u2019s choice. Do not cache a `false` reading. A `change-local-settings` call against the same file reads it again, twice, and if its *content* still will not parse or decrypt moves it aside (or deletes it, when it will not decrypt) before writing — so every other local setting, `spendingLimits` among them, goes back to its default, and the response\u2019s `recovery` says which happened. A file that cannot be read at all — a permission or I/O failure — or whose move aside or delete itself fails answers `SETTINGS_UNREADABLE`, with nothing written over it.'
  )
})

/**
 * What a write had to do to an unreadable file first, as published.
 *
 * A union rather than an optional path, because a path cannot say "deleted":
 * when the file will not even decrypt there is nothing to move, and an
 * absent path would read the same as an ordinary write.
 */
const asRecovery = asEither(
  asObject({
    kind: doc(asValue('moved'), 'The unreadable file was kept under `to`.'),
    to: doc(
      asString,
      'The name the old file now has on `account.localDisklet`, kept for inspection.'
    )
  }),
  asObject({
    kind: doc(
      asValue('deleted'),
      'The file\u2019s content would not decrypt or parse, so there was nothing to keep and it was deleted.'
    ),
    reason: doc(asString, 'Why the content could not be read.')
  })
)

/**
 * The settings a write produced, and whether it had to recover a file first.
 */
const asLocalSettingsWrite = asObject({
  ...asLocalSettings.shape,
  recovery: doc(
    asOptional(asRecovery),
    'Absent on an ordinary write. Present when `Settings.json` was present and its content would not parse or decrypt on two attempts, so this call recovered a writable file before writing — in which case every other setting in the account is now its default. The write recovers rather than refuses because the file does not repair itself, so every later write would fail the same way. A read failure that is not about the content, or a recovery whose own step fails, is `SETTINGS_UNREADABLE` instead, with nothing written.'
  )
})

/**
 * Local settings.
 *
 * Device-local account settings, stored in `Settings.json` on
 * `account.localDisklet`. They are not synced — a phone and a CLI keep
 * separate copies unless they share an Edge data directory.
 *
 * Settings differ in whether anything acts on them. `spamFilterOn` is read by
 * `get-transactions`; `nickname` is inert, stored and returned and nothing
 * more. In particular it is not wired to the wallet-share commands, which
 * name themselves through `--display-name` on the call.
 *
 * @coreNote GUI code (src/util/localAccountSettings), reached through
 *   account.localDisklet.
 */
export const localSettings = route({
  core: null,
  method: 'GET',
  path: '/account/{sessionId}/local-settings',
  cli: { command: 'local-settings', custom: true },
  returns: asLocalSettingsRead,

  async handler(ctx) {
    // Lenient: a read-only route must not answer 500 for a file it could
    // report defaults for. The read-modify-write below stays strict, because
    // there the defaults would be written back.
    const { settings, trusted } = await readLocalAccountSettingsOrDefaults(
      getAccount(ctx)
    )
    // And reported in the engine log, not only published in the response.
    if (!trusted) {
      ctx.state.logger.warn(
        'local-settings answered defaults: Settings.json is present and unreadable'
      )
    }
    return {
      spamFilterOn: settings.spamFilterOn,
      nickname: settings.nickname,
      trusted
    }
  }
})

/**
 * Change local settings.
 *
 * Writes device-local account settings. Every option is a field on the body,
 * and only the fields present are written.
 *
 * @note A body naming no setting at all is a `400`, so a typo'd flag fails
 *   loudly rather than reporting success while changing nothing.
 * @coreNote GUI code (src/util/localAccountSettings).
 */
export const changeLocalSettings = route({
  core: null,
  method: 'POST',
  path: '/account/{sessionId}/change-local-settings',
  cli: {
    command: 'local-settings',
    custom: true,
    notes: 'With no flag the command reads; with one it writes.'
  },
  body: asLocalSettingsPatch.withRest,
  returns: asLocalSettingsWrite,
  errors: ['BAD_REQUEST', 'SETTINGS_UNREADABLE'],

  async handler(ctx) {
    const { spamFilterOn, nickname } = ctx.body
    if (spamFilterOn == null && nickname == null) {
      throw engineError(
        'BAD_REQUEST',
        'Name at least one setting to change',
        400
      )
    }

    const account = getAccount(ctx)
    // Read-modify-write over the whole `Settings.json`, so two concurrent
    // writes must not interleave: the loser's fields would be silently
    // dropped, and the blast radius grows with every setting the file holds.
    return await serializeByKey(
      `localSettings:${account.rootLoginId}`,
      async () => {
        // Strict, so this write cannot put the defaults over the user's
        // `spendingLimits`, and, after two failed attempts, it moves the
        // unreadable file aside rather than answering the same `500`
        // forever: `Settings.json` does not repair itself, and the file is
        // on `account.localDisklet` where the caller cannot move it by hand.
        const { settings, recovery } = await readLocalAccountSettingsForWrite(
          account
        ).catch((error: unknown) => {
          // The reader recovers only a content failure. What reaches here
          // is a read that failed for another reason, or a recovery whose
          // own step failed — keeping the bytes aside, or the delete — and
          // in either case nothing was written. A declared refusal, not an
          // `INTERNAL_ERROR` carrying the OS message.
          throw engineError(
            'SETTINGS_UNREADABLE',
            `The account\u2019s local Settings.json could not be read or recovered (${errorMessage(
              error
            )}), so nothing was written and the file is where it was.`,
            503
          )
        })
        if (recovery != null) {
          ctx.state.logger.warn(
            recovery.kind === 'moved'
              ? `change-local-settings moved an unreadable Settings.json to ${recovery.to}; other settings are back to their defaults`
              : `change-local-settings deleted a Settings.json that would not decrypt (${recovery.reason}); other settings are back to their defaults`
          )
        }
        const updated = await writeLocalAccountSettingsToDisk(account, {
          ...settings,
          ...(spamFilterOn == null ? {} : { spamFilterOn }),
          ...(nickname == null ? {} : { nickname })
        })
        return {
          spamFilterOn: updated.spamFilterOn,
          nickname: updated.nickname,
          recovery
        }
      }
    )
  }
})
