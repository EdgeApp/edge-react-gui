import { describe, expect, it } from '@jest/globals'
import fs from 'fs'
import path from 'path'

import { LOCALE_KEYS, resolveLocaleTable } from '../../locales/localeKeys'
import de from '../../locales/strings/de.json'
import ja from '../../locales/strings/ja.json'

const ROOT = path.resolve(__dirname, '../../..')
const CLIENT_BUNDLE = process.env.EDGE_CLI_BIN

/**
 * The client ships no translation tables.
 *
 * `bootNodeLocale.ts` and `docs/EDGE_CLI.md` both state it as fact: the
 * client renders no localized string, so applying the language is the
 * engine's job. `locales/strings` statically imports `en_US.ts` and every
 * JSON table and keeps them live through `allLocales`, and Rollup cannot
 * shake a value `Object.keys` reads, so one client import of it would put
 * every table into `lib/edgeCli.js`.
 *
 * Skipped unless `EDGE_CLI_BIN` names the bundle, as it does for the offline
 * suites. A `lib/` that is merely there may be old, or half written by a
 * build running beside `npm test`. `verify:bundle` runs this after its build.
 */
describe('the built client bundle', () => {
  const source =
    CLIENT_BUNDLE != null
      ? fs.readFileSync(path.join(ROOT, CLIENT_BUNDLE), 'utf8')
      : undefined

  it('carries no translation table', () => {
    if (source == null) {
      console.log('EDGE_CLI_BIN is not set, so the bundle check did not run')
      return
    }
    // A long, distinctive sentence from two different tables, so a match is
    // the table itself and not a coincidence.
    const samples = [
      de.action_queue_display_unknown_message,
      ja.action_queue_display_unknown_message
    ]
    for (const sample of samples) {
      expect(sample.length).toBeGreaterThan(20)
      expect(source).not.toContain(sample)
    }
  })
})

/**
 * The key list and the tables cannot drift apart.
 *
 * `LOCALE_KEYS` is the list the client reads and `allLocales` is the set the
 * engine merges from; they live in different modules precisely so the client
 * does not import the tables, which is also what would let them disagree.
 */
describe('LOCALE_KEYS against the tables', () => {
  it('names every table the build ships, in the same order', () => {
    // `require`, because importing `strings.ts` for its own sake is what
    // this split exists to avoid doing from the client.
    const strings = require('../../locales/strings')
    expect([...LOCALE_KEYS]).toStrictEqual(Object.keys(strings.allLocales))
  })

  it('resolves every one of them', () => {
    for (const key of LOCALE_KEYS) {
      expect(resolveLocaleTable(key)).toBe(key)
    }
  })
})
