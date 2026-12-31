import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import type { EdgeAccount } from 'edge-core-js'

import {
  getLocalAccountSettings,
  hasCachedLocalSettings,
  resetLocalAccountSettingsCache,
  updateLocalAccountSettings
} from '../../actions/LocalSettingsActions'
import type { LocalAccountSettings } from '../../types/types'
import { makeFakeDiskletAccount } from '../../util/fake/fakeDisklet'
import { readLocalAccountSettingsFromDisk } from '../../util/localAccountSettings'

jest.mock('../../components/services/AirshipInstance', () => ({
  showError: jest.fn(),
  showToast: jest.fn()
}))

/**
 * A file that is there and cannot be read.
 *
 * `account.localDisklet` is core's `encryptDisklet`, whose `getText` runs
 * `JSON.parse` then `asEdgeBox` then `decryptText`, so an interrupted write
 * surfaces as a parse error — which is neither spelling `isMissingFile`
 * knows.
 */
const corrupt = (): Error => new SyntaxError('Unexpected end of JSON input')

/** A promise the test opens by hand, to hold a read or a write. */
const makeGate = (): { opened: Promise<void>; open: () => void } => {
  let open = (): void => {}
  const opened = new Promise<void>(resolve => {
    open = resolve
  })
  return { opened, open }
}

/** Lets everything that is not held by a gate run. */
const flush = async (): Promise<void> => {
  for (let i = 0; i < 50; ++i) await Promise.resolve()
}

const settingsFiles = (settings: object): Map<string, string> =>
  new Map([['Settings.json', JSON.stringify(settings)]])

const savedSettings = (
  files: Map<string, string>
): Partial<LocalAccountSettings> =>
  JSON.parse(files.get('Settings.json') ?? '{}')

const turnOnDeveloperMode = (
  latest: LocalAccountSettings
): LocalAccountSettings => ({ ...latest, developerModeOn: true })

const turnOffSpamFilter = (
  latest: LocalAccountSettings
): LocalAccountSettings => ({ ...latest, spamFilterOn: false })

/**
 * Every settings write is a read-modify-write, so the base has to be real.
 *
 * The lenient reader answers an unreadable `Settings.json` with the
 * defaults. A settings change made on that base would write those defaults
 * over the file, losing `spendingLimits`, `passwordReminder`, `notifState`,
 * `reviewTrigger`, `developerModeOn`, `isAccountBalanceVisible` and
 * `tokenWarningsShown`.
 */
describe('settings trust', () => {
  beforeEach(() => {
    resetLocalAccountSettingsCache(undefined)
  })

  it('recovers an unreadable file once when two writers race', async () => {
    // The race `serializeByKey` is there for: both writers fail their reads
    // on the unreadable file, the first recovers and writes, and without
    // the key the second's recovery would move that fresh file aside,
    // losing the first change. A disklet with real state, so each read sees
    // the previous write.
    const files = new Map<string, string>([['Settings.json', 'not json']])
    // Counted by write, not by key: two copies made in the same millisecond
    // share a name, so a Map would show one.
    let keptCopies = 0
    const missing = (): Error =>
      Object.assign(new Error('Cannot load "Settings.json"'), {
        code: 'ENOENT'
      })
    const disklet = {
      getText: async (path: string) => {
        await Promise.resolve()
        const text = files.get(path)
        if (text == null) throw missing()
        return text
      },
      setText: async (path: string, text: string) => {
        await Promise.resolve()
        if (path.startsWith('Settings.json.unreadable-')) ++keptCopies
        files.set(path, text)
      },
      delete: async (path: string) => {
        await Promise.resolve()
        files.delete(path)
      }
    }
    const account = {
      ...makeFakeDiskletAccount(),
      localDisklet: disklet
    } as unknown as Parameters<typeof updateLocalAccountSettings>[0]

    await Promise.all([
      updateLocalAccountSettings(account, latest => ({
        ...latest,
        developerModeOn: true
      })),
      updateLocalAccountSettings(account, latest => ({
        ...latest,
        spamFilterOn: false
      }))
    ])

    const final = JSON.parse(files.get('Settings.json') ?? '{}')
    expect(final.developerModeOn).toBe(true)
    expect(final.spamFilterOn).toBe(false)
    expect(keptCopies).toBe(1)
  })

  it("keeps a change settled after a logout out of the next account's cache", async () => {
    // The change's read of the file is held until after the logout, so it
    // settles once the cache belongs to the next account.
    const read = makeGate()
    const files = settingsFiles({ developerModeOn: false })
    const account = makeFakeDiskletAccount({
      localFiles: files,
      onLocalRead: async () => {
        await read.opened
      }
    })
    const nextAccount = makeFakeDiskletAccount({ rootLoginId: 'root456' })

    const change = updateLocalAccountSettings(account, turnOnDeveloperMode)
    resetLocalAccountSettingsCache(account)
    read.open()
    await change

    // Written to the account it was made for:
    expect(savedSettings(files).developerModeOn).toBe(true)
    // And not cached for the next one, which reads its own file:
    const next = await getLocalAccountSettings(nextAccount)
    expect(next.developerModeOn).toBe(false)
  })

  it('keeps work that starts after a logout out of the cache', async () => {
    // A background task holding the old account can ask for its settings at
    // any time after the logout.
    const files = settingsFiles({ developerModeOn: true })
    const account = makeFakeDiskletAccount({ localFiles: files })
    const nextAccount = makeFakeDiskletAccount({ rootLoginId: 'root456' })
    resetLocalAccountSettingsCache(account)

    const late = await getLocalAccountSettings(account)
    expect(late.developerModeOn).toBe(true)
    await updateLocalAccountSettings(account, turnOffSpamFilter)
    expect(savedSettings(files).spamFilterOn).toBe(false)

    const next = await getLocalAccountSettings(nextAccount)
    expect([next.developerModeOn, next.spamFilterOn]).toStrictEqual([
      false,
      true
    ])
    // Nor is the old account answered from the next one's cache:
    const later = await getLocalAccountSettings(account)
    expect(later.developerModeOn).toBe(true)
  })

  it('keeps every change when a logout comes before the writes land', async () => {
    // Writes are held, so the file stays older than the changes:
    const writes = makeGate()
    const files = settingsFiles({ developerModeOn: false })
    const makeSession = (): EdgeAccount =>
      makeFakeDiskletAccount({
        localFiles: files,
        onLocalWrite: async () => {
          await writes.opened
        }
      })
    const account = makeSession()
    const nextLogin = makeSession()

    // Two changes asked for in the old session, settled after its logout,
    // and one from a new login to the same account:
    await getLocalAccountSettings(account)
    const changes = [
      updateLocalAccountSettings(account, turnOnDeveloperMode),
      updateLocalAccountSettings(account, turnOffSpamFilter)
    ]
    resetLocalAccountSettingsCache(account)
    await flush()

    const seen = await getLocalAccountSettings(nextLogin)
    expect([seen.developerModeOn, seen.spamFilterOn]).toStrictEqual([
      true,
      false
    ])
    changes.push(
      updateLocalAccountSettings(nextLogin, latest => ({
        ...latest,
        isAccountBalanceVisible: false
      }))
    )
    writes.open()
    await Promise.all(changes)

    expect(savedSettings(files)).toMatchObject({
      developerModeOn: true,
      spamFilterOn: false,
      isAccountBalanceVisible: false
    })
  })

  it('finishes changes still queued when the account logs out', async () => {
    // Core stops answering `localDisklet` as soon as `logout` resolves. The
    // second write is still queued behind the first by then.
    const writes = makeGate()
    const files = settingsFiles({ developerModeOn: false })
    const account = makeFakeDiskletAccount({
      localFiles: files,
      onLocalWrite: async () => {
        await writes.opened
      }
    })
    await getLocalAccountSettings(account)
    const changes = [
      updateLocalAccountSettings(account, turnOnDeveloperMode),
      updateLocalAccountSettings(account, turnOffSpamFilter)
    ]
    resetLocalAccountSettingsCache(account)
    await account.logout()
    await flush()
    writes.open()
    await Promise.all(changes)

    expect(savedSettings(files)).toMatchObject({
      developerModeOn: true,
      spamFilterOn: false
    })
  })

  it('finishes a first change that has not read the file yet', async () => {
    const files = settingsFiles({ spamFilterOn: false })
    const account = makeFakeDiskletAccount({ localFiles: files })
    const change = updateLocalAccountSettings(account, turnOnDeveloperMode)
    resetLocalAccountSettingsCache(account)
    await account.logout()
    await change

    expect(savedSettings(files)).toMatchObject({
      developerModeOn: true,
      spamFilterOn: false
    })
  })

  it("leaves the next account's cached settings alone", async () => {
    const files = settingsFiles({ developerModeOn: false })
    const nextFiles = settingsFiles({ isAccountBalanceVisible: false })
    const account = makeFakeDiskletAccount({ localFiles: files })
    const nextAccount = makeFakeDiskletAccount({
      localFiles: nextFiles,
      rootLoginId: 'root456'
    })
    await getLocalAccountSettings(account)
    resetLocalAccountSettingsCache(account)
    const cached = await getLocalAccountSettings(nextAccount)

    await updateLocalAccountSettings(account, turnOnDeveloperMode)
    // Built on its own file, not on the next account's cache:
    expect(savedSettings(files)).toMatchObject({
      developerModeOn: true,
      isAccountBalanceVisible: true
    })
    expect(await getLocalAccountSettings(nextAccount)).toStrictEqual(cached)
  })

  it('keeps a late change when the same account is back', async () => {
    // The new session has cached the file before the old one changes it, and
    // its own next change starts from that cache.
    const files = settingsFiles({})
    const account = makeFakeDiskletAccount({ localFiles: files })
    const nextLogin = makeFakeDiskletAccount({ localFiles: files })
    await getLocalAccountSettings(account)
    resetLocalAccountSettingsCache(account)
    await getLocalAccountSettings(nextLogin)

    await updateLocalAccountSettings(account, turnOnDeveloperMode)
    const seen = await getLocalAccountSettings(nextLogin)
    expect(seen.developerModeOn).toBe(true)
    await updateLocalAccountSettings(nextLogin, turnOffSpamFilter)
    expect(savedSettings(files)).toMatchObject({
      developerModeOn: true,
      spamFilterOn: false
    })
  })

  it('keeps a late change when the new session has only written', async () => {
    // As above, but the new session's own change fills the cache.
    const files = settingsFiles({})
    const account = makeFakeDiskletAccount({ localFiles: files })
    const nextLogin = makeFakeDiskletAccount({ localFiles: files })
    await getLocalAccountSettings(account)
    resetLocalAccountSettingsCache(account)
    await updateLocalAccountSettings(nextLogin, turnOffSpamFilter)

    await updateLocalAccountSettings(account, turnOnDeveloperMode)
    expect(await getLocalAccountSettings(nextLogin)).toMatchObject({
      developerModeOn: true,
      spamFilterOn: false
    })
  })

  it('keeps an unsaved setting when a late change comes', async () => {
    // The new session's write failed, so only the cache has its setting, and
    // the next save should still persist it.
    const files = settingsFiles({})
    const account = makeFakeDiskletAccount({ localFiles: files })
    const nextLogin = makeFakeDiskletAccount({
      localFiles: files,
      writeError: new Error('disk is full')
    })
    await getLocalAccountSettings(account)
    resetLocalAccountSettingsCache(account)
    await getLocalAccountSettings(nextLogin)
    await expect(
      updateLocalAccountSettings(nextLogin, turnOffSpamFilter)
    ).rejects.toThrow('disk is full')

    await updateLocalAccountSettings(account, turnOnDeveloperMode)
    const expected = { developerModeOn: true, spamFilterOn: false }
    expect(await getLocalAccountSettings(nextLogin)).toMatchObject(expected)
    expect(savedSettings(files)).toMatchObject(expected)
  })

  it('stays out of the cache when a logout lands during its read', async () => {
    // Unlike the case above it, the change is already reading the file when
    // the logout comes.
    const read = makeGate()
    let reads = 0
    const files = settingsFiles({})
    const account = makeFakeDiskletAccount({
      localFiles: files,
      onLocalRead: async () => {
        ++reads
        await read.opened
      }
    })
    const nextAccount = makeFakeDiskletAccount({ rootLoginId: 'root456' })

    const change = updateLocalAccountSettings(account, turnOnDeveloperMode)
    await flush()
    expect(reads).toBe(1)
    resetLocalAccountSettingsCache(account)
    read.open()
    await change

    expect(savedSettings(files).developerModeOn).toBe(true)
    const next = await getLocalAccountSettings(nextAccount)
    expect(next.developerModeOn).toBe(false)
  })

  it('answers a second account from its own file, with no logout', async () => {
    // Two logins overlap: the first has cached its settings and is still
    // loading when the second reads and changes its own.
    const files = settingsFiles({ developerModeOn: true })
    const otherFiles = settingsFiles({ isAccountBalanceVisible: false })
    const account = makeFakeDiskletAccount({ localFiles: files })
    const other = makeFakeDiskletAccount({
      localFiles: otherFiles,
      rootLoginId: 'root456'
    })
    await getLocalAccountSettings(account)

    expect(await getLocalAccountSettings(other)).toMatchObject({
      developerModeOn: false,
      isAccountBalanceVisible: false
    })
    await updateLocalAccountSettings(other, turnOffSpamFilter)
    expect(savedSettings(otherFiles)).toMatchObject({
      developerModeOn: false,
      isAccountBalanceVisible: false,
      spamFilterOn: false
    })

    // And the first account's cache is still its own:
    expect(hasCachedLocalSettings(account)).toBe(true)
    expect(hasCachedLocalSettings(other)).toBe(false)
    await updateLocalAccountSettings(account, latest => latest)
    expect(savedSettings(files)).toMatchObject({
      developerModeOn: true,
      isAccountBalanceVisible: true,
      spamFilterOn: true
    })
  })

  it('waits for a change that is still being settled', async () => {
    // The change's own read of the file is held across a logout and a new
    // login, whose read has to come after it rather than beside it.
    const read = makeGate()
    const files = settingsFiles({ developerModeOn: false })
    const account = makeFakeDiskletAccount({
      localFiles: files,
      onLocalRead: async () => {
        await read.opened
      }
    })
    const nextLogin = makeFakeDiskletAccount({ localFiles: files })

    const change = updateLocalAccountSettings(account, turnOnDeveloperMode)
    resetLocalAccountSettingsCache(account)
    const login = getLocalAccountSettings(nextLogin)
    await flush()
    read.open()

    expect((await login).developerModeOn).toBe(true)
    await change
  })

  it('does not share pending settings with the duress account', async () => {
    // Both have the same `rootLoginId`, and each has its own file.
    const writes = makeGate()
    const duressFiles = settingsFiles({})
    const mainFiles = settingsFiles({ spamFilterOn: false })
    const duress = makeFakeDiskletAccount({
      isDuressAccount: true,
      localFiles: duressFiles,
      onLocalWrite: async () => {
        await writes.opened
      }
    })
    const main = makeFakeDiskletAccount({ localFiles: mainFiles })

    await getLocalAccountSettings(duress)
    const change = updateLocalAccountSettings(duress, turnOnDeveloperMode)
    await flush()
    resetLocalAccountSettingsCache(duress)

    const seen = await getLocalAccountSettings(main)
    expect([seen.developerModeOn, seen.spamFilterOn]).toStrictEqual([
      false,
      false
    ])
    writes.open()
    await change
    expect(savedSettings(duressFiles).developerModeOn).toBe(true)
    expect(savedSettings(mainFiles).developerModeOn).toBeUndefined()
  })

  it('keeps a later change pending when an earlier write finishes', async () => {
    // The first write lands while the second is held, so a login in between
    // finds a file that is still one change behind.
    const second = makeGate()
    const files = settingsFiles({})
    let writeCount = 0
    const account = makeFakeDiskletAccount({
      localFiles: files,
      onLocalWrite: async () => {
        if (++writeCount === 2) await second.opened
      }
    })
    const nextLogin = makeFakeDiskletAccount({ localFiles: files })

    await getLocalAccountSettings(account)
    const first = updateLocalAccountSettings(account, turnOnDeveloperMode)
    const last = updateLocalAccountSettings(account, turnOffSpamFilter)
    await first
    expect(savedSettings(files).spamFilterOn).toBe(true)
    resetLocalAccountSettingsCache(account)

    const seen = await getLocalAccountSettings(nextLogin)
    expect(seen.spamFilterOn).toBe(false)
    second.open()
    await last
  })

  it('forgets a change whose write failed', async () => {
    // The caller is told, and the next login reads what the file holds.
    const files = settingsFiles({ developerModeOn: false })
    const account = makeFakeDiskletAccount({
      localFiles: files,
      onLocalWrite: () => {
        throw new Error('disk is full')
      }
    })
    const nextLogin = makeFakeDiskletAccount({ localFiles: files })

    await getLocalAccountSettings(account)
    await expect(
      updateLocalAccountSettings(account, turnOnDeveloperMode)
    ).rejects.toThrow('disk is full')
    resetLocalAccountSettingsCache(account)

    const seen = await getLocalAccountSettings(nextLogin)
    expect(seen.developerModeOn).toBe(false)
  })

  it('files an unreadable file away rather than writing over it', async () => {
    const written: Array<[string, string]> = []
    const deleted: string[] = []
    // Readable plaintext that is not settings — the half-synced or
    // hand-edited file, and the case where the bytes can be preserved.
    const account = makeFakeDiskletAccount({
      local: 'not json at all',
      onLocalWrite: (path, text) => {
        written.push([path, text])
      },
      onLocalDelete: path => {
        deleted.push(path)
      }
    })

    // The read a login does, which must not fail.
    const settings = await getLocalAccountSettings(account)
    expect(settings.spamFilterOn).toBe(true)

    // The write a settings toggle does. Rejecting it would protect the file
    // but leave no way out: a `Settings.json` that is present and broken
    // does not repair itself, so every later write would fail the same way,
    // the user's spending limits among them, and the file is on
    // `account.localDisklet` where no user of the shipped app can move it.
    await updateLocalAccountSettings(account, latest => ({
      ...latest,
      developerModeOn: true
    }))

    // Nothing was written over `Settings.json` before it was filed away: the
    // quarantine copy is written first, the original is deleted, and only
    // then does the caller's own write land.
    const paths = written.map(([path]) => path)
    expect(paths).toHaveLength(2)
    expect(paths[0]).toMatch(/^Settings\.json\.unreadable-\d+$/)
    expect(paths[1]).toBe('Settings.json')
    expect(deleted).toStrictEqual(['Settings.json'])

    // The bytes that could not be read are still on the disklet, verbatim,
    // which is why moving the file aside loses nothing: what no caller could
    // read, no caller could have recovered.
    expect(written[0][1]).toBe('not json at all')
    expect(JSON.parse(written[1][1]).developerModeOn).toBe(true)
  })

  it('still refuses when the file cannot be moved aside either', async () => {
    // A disklet that cannot be written to at all. There is no writable file
    // to recover to, and the caller's own write would fail next anyway, so
    // this is the one case that still reaches the user as an error.
    const account = makeFakeDiskletAccount({
      local: 'not json at all',
      writeError: new Error('disk is full')
    })
    await getLocalAccountSettings(account)
    await expect(
      updateLocalAccountSettings(account, latest => ({
        ...latest,
        developerModeOn: true
      }))
    ).rejects.toThrow(/could not be read or written/)
  })

  it('does not move a file aside for a failure that heals on retry', async () => {
    // Two attempts before anything is filed away. One failure does not mean
    // the file is broken — an interrupted write may have completed in the
    // meantime — and quarantining a `Settings.json` that reads perfectly
    // well on the second attempt would be the same data loss by a third
    // door.
    const written: string[] = []
    const texts: string[] = []
    const deleted: string[] = []
    let reads = 0
    const account = makeFakeDiskletAccount({
      local: '{"developerModeOn":false,"spamFilterOn":false}',
      get localError() {
        return ++reads <= 2 ? corrupt() : undefined
      },
      onLocalWrite: (path, text) => {
        written.push(path)
        texts.push(text)
      },
      onLocalDelete: path => {
        deleted.push(path)
      }
    })

    // Reads 1 and 2: the login's lenient read, and the first of the write
    // path's two attempts. Read 3 succeeds, so no file is moved.
    await getLocalAccountSettings(account)
    await updateLocalAccountSettings(account, latest => ({
      ...latest,
      developerModeOn: true
    }))
    expect(deleted).toStrictEqual([])
    expect(written).toStrictEqual(['Settings.json'])
    expect(reads).toBe(3)
    // And the stored value survived, which is the point of not overwriting:
    // the lenient read failed, so the cache held the defaults (spam filter
    // *on*), and the write landed on the file instead (spam filter off).
    expect(JSON.parse(texts[0]).spamFilterOn).toBe(false)
    expect(JSON.parse(texts[0]).developerModeOn).toBe(true)
  })

  it('writes once the file can be read again', async () => {
    const written: string[] = []
    // A failure that heals, so the read has to be re-driven: the fixture
    // answers `localError` while it is set and the file afterwards.
    const opts = { localError: corrupt() as Error | undefined }
    const account = makeFakeDiskletAccount({
      local: '{"developerModeOn":false}',
      get localError() {
        return opts.localError
      },
      onLocalWrite: (_path, text) => {
        written.push(text)
      }
    })

    await getLocalAccountSettings(account)
    // A transient failure heals: the untrusted state forces a re-read.
    opts.localError = undefined
    await getLocalAccountSettings(account)
    await updateLocalAccountSettings(account, latest => ({
      ...latest,
      developerModeOn: true
    }))
    expect(written).toHaveLength(1)
    expect(JSON.parse(written[0]).developerModeOn).toBe(true)
  })

  it('writes for an account whose file is simply absent', async () => {
    const written: string[] = []
    const account = makeFakeDiskletAccount({
      onLocalWrite: (_path, text) => {
        written.push(text)
      }
    })
    // No read first: a direct caller of the write door, which must still
    // check the file rather than assume it is absent.
    await getLocalAccountSettings(account)
    await updateLocalAccountSettings(account, latest => latest)
    expect(written).toHaveLength(1)
  })
})

/**
 * A read-modify-write must not answer an unreadable file with the defaults.
 *
 * `readLocalAccountSettingsFromDisk` is the strict reader, the one the CLI's
 * `local-settings` route and the GUI's write path use. Answering
 * `asLocalAccountSettings({})` for a file that is present and unparseable
 * would let one write reset `spendingLimits` (the PIN-above-amount
 * control), `passwordReminder`, `notifState`, `reviewTrigger`,
 * `developerModeOn`, `isAccountBalanceVisible` and `tokenWarningsShown` for
 * that account.
 */
describe('readLocalAccountSettingsFromDisk', () => {
  it('throws for a file it cannot parse', async () => {
    const account = makeFakeDiskletAccount({ local: '{"spamFilterOn":' })
    await expect(readLocalAccountSettingsFromDisk(account)).rejects.toThrow()
  })

  it('throws for valid JSON that is not a settings object', async () => {
    // `asLocalAccountSettings` is `asMaybe(inner, () => inner({}))`, so
    // through it only `asJSON`'s *parse* could fail: each of these would
    // clean to the defaults, report `trusted: true`, and be written back
    // over the user's `spendingLimits`. `asObject` accepts an array, so `[]`
    // is the one a half-synced file is likeliest to produce.
    for (const local of ['[]', '"x"', '42', 'null', '[1,2,3]']) {
      const account = makeFakeDiskletAccount({ local })
      await expect(readLocalAccountSettingsFromDisk(account)).rejects.toThrow()
    }
  })

  it('keeps the other fields when one value is unreadable', async () => {
    // Per-field tolerance is deliberate — every field is `asMaybe` with its
    // own default, so one setting this version cannot read costs that
    // setting. What must not happen is the *file* being answered with all
    // twelve defaults, which is the case above.
    const account = makeFakeDiskletAccount({
      local: '{"spendingLimits":"all of it","developerModeOn":true}'
    })
    const settings = await readLocalAccountSettingsFromDisk(account)
    expect(settings.developerModeOn).toBe(true)
    expect(settings.spendingLimits.transaction.isEnabled).toBe(false)
  })

  it('still answers the defaults for an absent file', async () => {
    // The one case the defaults are right for.
    const settings = await readLocalAccountSettingsFromDisk(
      makeFakeDiskletAccount({})
    )
    expect(settings.spamFilterOn).toBe(true)
  })
})
