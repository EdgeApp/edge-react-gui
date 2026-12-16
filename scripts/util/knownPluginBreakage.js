/**
 * What is known to be broken in the plugin packages the CLI bundles.
 *
 * Two readers, so one list. `checkPluginPackages.js` holds the installed
 * packages to it exactly — anything else broken fails, and so does one of
 * these starting to work — and `publishCli.ts` refuses to publish while it
 * has an entry, because a published version cannot be replaced and a chain
 * missing from it is not something a user can work around.
 *
 * Filecoin and Binance (the Beacon chain) call `bip32.default(ecc)`, the v4
 * factory API, while the `bip32` that resolves is 2.0.6: the fix is a
 * version range in `edge-currency-accountbased`'s own dependencies. The app
 * is unaffected: it loads that package's webpack chunks.
 */
'use strict'

/** Relative requires whose file is not in the package. */
const KNOWN_MISSING = []

/** Plugin families whose `*Tools.js` will not load. */
const KNOWN_UNLOADABLE = [
  'binance/BinanceTools.js',
  'filecoin/FilecoinTools.js'
]

module.exports = { KNOWN_MISSING, KNOWN_UNLOADABLE }
