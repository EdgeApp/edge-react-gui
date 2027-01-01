# Edge CLI

A command-line interface for the Edge platform. Useful for account management,
wallet operations, debugging, and scripting against edge-core-js.

The CLI is a **thin one-shot client**. A long-lived **engine daemon** owns the
`EdgeContext`, keeps logged-in accounts alive across invocations, and exposes a
JSON REST API over a Unix domain socket (TCP is optional).

For the full surface — every command, its REST call, and the `edge-core-js`
call behind it — see the generated reference at
[docs/api/dist/index.html](./api/dist/index.html), built from `docs/api/`.

## Overview

| Piece | Role |
|-------|------|
| `edge-engine` | Long-lived daemon. Owns one `EdgeContext` and N `EdgeAccount`s keyed by `sessionId`. Serves HTTP. |
| `edge-cli` | One-shot client. Parses argv, auto-spawns the engine if needed, talks over the Unix socket, prints results. |

By default the client uses only the Unix socket at
`~/.edge-cli/run/<profile>/engine.sock`. Enable loopback TCP with
`--tcp=9008` on the engine (useful for `curl` / scripts). That port is
authenticated with a token from the run file — see
[Sessions](#sessions).

The CLI keeps state under two roots:

| Path | Holds |
|------|-------|
| `~/.config/edge-cli/` | `edge-cli.conf`, and the account data directory `--directory` defaults to. The data directory is created `0700`: it holds the login stashes |
| `~/.edge-cli/run/<profile>/` | `engine.sock`, `engine.json`, `session.json` — per profile; directory `0700`, files `0600` |
| `~/.edge-cli/logs/` | `engine-<profile>.log` |
| `~/.edge-cli/keys.json` | API keys, after `./keys.json` |

Account repos therefore live under `~/.config/edge-cli`, not `~/.edge-cli`.
Pass `--directory` to put them somewhere else; it is part of the profile hash,
so a different directory is a different engine.

## Running

**Development (from source):**

```bash
npm run cli -- help                              # One-shot via client (auto-spawns engine)
npm run cli -- login-with-password --username=u --password=p  # sessionId is persisted
npm run cli -- balance-map --wallet-id=<id>           # Reuses the engine + session

npm run engine                      # Start the engine alone
npm run engine -- -t                # Engine against tester servers
npm run engine -- --tcp=9008        # Also listen on 127.0.0.1:9008
```

**Built artifact:**

```bash
npm run build:cli                   # → lib/edgeCli.js + lib/edgeEngine.js
node lib/edgeCli.js help
node lib/edgeEngine.js -t --tcp=9008
```

`build:cli` produces the two bundles and nothing else, so a CLI built that
way has no native HMAC signer and falls back to `keys.json`. For the signed
build — the one a publish uses — run:

```bash
npm run build:cli:all               # native signer, then both bundles
```

That needs `edgeCliKey.json` in the repository root: a key pair issued for the
CLI, in the shape of `edgeKey.example.json`. `scripts/makeApiSigner.ts --cli`
XOR-shards its secret into `native/edge-api-signer/node/edge_api_secret.c`,
and never reads the app's `edgeKey.json`, which feeds the iOS and Android
signers only; without the file there is nothing to compile. For local testing
any pair the tester servers accept will do, including a copy of the app's
development key: `publish:cli --with-signer` refuses a CLI key that shares its
apiKey or apiSecret with `edgeKey.json`. It runs `build:cli:native` (node-gyp over
`native/edge-api-signer/node/`), then `build:cli`, then
`build:cli:copy-native`, which puts `edge_api_signer.node` beside the bundles
where `loadNodeApiSignerNative` looks for it. `npm run test:cli:node-hmac`
checks the result signs. See [HMAC_SIGNING.md](./HMAC_SIGNING.md).

**From a release:** no Node.js needed. A release carries a tarball for macOS
on Apple silicon (arm64) and one for Linux on x64, each holding a Node.js
runtime, the CLI and its Node signer, and `install.sh` installs the CLI's
dependencies with that runtime's npm. It
installs into `/opt/edge-cli`, linked as `/usr/local/bin/edge-cli` (one sudo
prompt), or with `--user` into `~/.edge-cli/app` and `~/.local/bin`. It
downloads, unpacks and installs as you, and uses sudo only to copy the result
into place, owned by root, and link it. The releases are public, so it sends
no GitHub token and never asks `gh` for one; `GITHUB_TOKEN`, set by hand, is
for a private `EDGE_CLI_REPO`, and goes to curl in a file, not on its command
line:

Run the `install.sh` the release carries, checked against the release's
`SHA256SUMS` before it runs, and name the release, from the
[CLI releases](https://github.com/EdgeApp/edge-react-gui/releases?q=cli-v)
(on Linux without `shasum`, `sha256sum -c -` does the same):

```sh
v=4.53.0
base=https://github.com/EdgeApp/edge-react-gui/releases/download/cli-v$v
curl -fsSLO "$base/install.sh" -O "$base/SHA256SUMS"
grep ' install.sh$' SHA256SUMS | shasum -a 256 -c - && bash install.sh --version "$v"
bash install.sh uninstall                 # remove it; ~/.edge-cli's data stays
```

Never pipe `scripts/installCli.sh` from a branch into bash: a branch is not
a release, and what runs would be whatever the branch holds that day.

Other machines have no release, and will install from npm once that route
opens. [Releases on GitHub](#releases-on-github) says how a release is made.

**From npm:** the route meant for anyone who is not working on this
repository, not open yet, for the reason below. `@edgeapp/cli` is the package;
`edge-cli` is the command it puts on a `PATH`.

```sh
npm install -g @edgeapp/cli --omit=peer --ignore-scripts --legacy-peer-deps   # or: npx --omit=peer --ignore-scripts --legacy-peer-deps @edgeapp/cli --help
edge-cli --help
edge-cli --version
```

It needs Node 20.19 or later on the 20 line, or 22.12 or later: the
Solana plugins' dependencies `require()` an ESM-only module, which older
Nodes cannot do, so there an install succeeds and Solana alone fails to load.

`--omit=peer` because `edge-currency-accountbased` declares its React Native
modules as non-optional peers (`react-native-file-access`,
`react-native-monero`, `react-native-pirate-wallet`, `react-native-zano` and
`zcash-native`), which npm 7+ installs by default and the CLI never loads.
Without it a global install pulls React Native itself.
`--ignore-scripts` because no dependency's install script is needed: the
native modules that have one fall back to JavaScript, as this repository and
the release installer run them, so an install runs no code from the
dependency tree. (npm 10.9.9 runs a git dependency's `prepare` script all the
same, so `publish:cli` refuses to stage a package with one.)
`--legacy-peer-deps` because the package carries an
`npm-shrinkwrap.json`, the app's own tree from its `package-lock.json`,
resolved with legacy peers as this repository's `.npmrc` resolves them.
npm 11 installs it as it is either way, but strict peer resolution judges
that tree invalid (`npm ci` refuses it), so the flag keeps npm 10 and 11 from
rewriting it away from the versions the app's tests ran on. `npx` resolves the
same tree, so it takes all three flags too — before the package name, where
npm reads its own options.

This route does not have `install.sh`'s bound of one tarball per entry. npm
10 and 11 prepare a git dependency that has a `build` or install script by
first installing that package's own development dependencies, which no
lockfile pins, and no flag stops them. The tree holds one such package today,
`groestl-hash-js`, so `npm run publish:cli` refuses to publish to npm.

npm 12 is closed for another reason. It ignores the `npm-shrinkwrap.json` of
a package it installs, so it would resolve the dependencies' ranges afresh
instead of installing the app's tree, and it refuses git dependencies unless
its `allow-git` setting lets them in, so the command above fails there. The
route therefore needs more than a tree without `groestl-hash-js`. Until it
opens, install a [release from GitHub](#releases-on-github).

Inside this checkout, `node lib/edgeCli.js` is the same program under a
different name; `edge-cli` throughout this document means either. The app's
own `package.json` stays `private: true` and is never what is published —
`scripts/publishCli.ts` assembles the package separately, described under
[Publishing to npm](#publishing-to-npm).

**Interactive prompt:** run `edge-cli` with no command and it reads commands
from stdin instead of exiting, with tab completion over the command list. The
engine, session and flags are the same as one-shot mode — `edge-cli -t` with no
command opens a prompt already pointed at the tester servers. `help` lists the
commands, and EOF (Ctrl-D) leaves.

### Windows

The CLI builds and runs on Windows. It needs a checkout with the
repository's own line endings, a POSIX shell for the npm scripts, and a C++
toolchain for the signed build.

**Line endings.** Every file is committed with LF, and the checks here
compare against LF: prettier, the `--check` gates over the generated files,
and the export tests' reference output. Git for Windows defaults to
`core.autocrlf=true`, which writes CRLF on checkout. All three fail on such
a clone. Turn it off for this repository only:

```sh
git clone -c core.autocrlf=false https://github.com/EdgeApp/edge-react-gui.git
```

An existing clone takes `git config core.autocrlf false`, then
`git rm --cached -r -q . && git reset --hard` to rewrite its files. Commit
or stash local changes first: the reset discards them.

**Shell.** npm runs `package.json` scripts through `cmd.exe` there, and the
scripts here are written for a POSIX shell: `prepare` runs
`./scripts/prepare.sh`, `build:cli:copy-native` uses `mkdir -p` and `cp`,
and `test:cli:offline:bundle` sets a variable inline.
edge-currency-accountbased's own build needs one too: its `webpack` step
copies with `cp -r`. Install
[Git for Windows](https://git-scm.com/download/win) and point npm at its
bash once, before `npm ci`:

```sh
npm config set script-shell "C:\\Program Files\\Git\\bin\\bash.exe"
```

With that, the npm scripts run as written, from PowerShell or Git Bash.

**Toolchain, for `build:cli:all`.** `build:cli:native` compiles the HMAC
signer with node-gyp, which on Windows needs Python 3 and Visual Studio
Build Tools 2019 or later with the "Desktop development with C++" workload
(MSVC and a Windows SDK). `build:cli` alone needs neither. In PowerShell,
where the Build Tools installer asks for administrator rights itself:

```sh
winget install Python.Python.3.13
winget install Microsoft.VisualStudio.2022.BuildTools --override "--passive --wait --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
```

node-gyp finds both on its own; `npm run build:cli:all` prints the Visual
Studio it picked (`gyp info find VS`).

What differs at run time:

- The engine listens on a named pipe,
  `\\?\pipe\<run directory>\engine-<random>.sock`, not a socket file,
  because Windows `listen` takes no filesystem path. Every user on the
  machine shares one pipe namespace. The name carries 128 random bits, which
  no other user can predict and create first, and the client reads it from
  `engine.json` in the run directory, beside `session.json`.
  `engine-status` reports it as `socketPath`.
- The `0700` and `0600` modes above are POSIX modes, which Windows does not
  have; access there is an ACL. Everything under your user profile,
  `~/.edge-cli` and `~/.config/edge-cli` included, is private to you by
  default. A `-d` outside it inherits its parent's ACL. The CLI does not
  check ACLs and prints no mode warning on Windows.
- `EDGE_CLI_PASSWORD=… edge-cli …` is POSIX shell syntax. In PowerShell, set
  `$env:EDGE_CLI_PASSWORD` first.

### Engine / client flags

| Flag | Who | Description |
|------|-----|-------------|
| `-t, --test` | both | Use the six `-tester` servers — see below |
| `--fake` | both | Emulate the login, info and sync servers in-process — no network, no API key. Its own engine profile, so it never shares a socket with a real one |
| `--stack <name>` | both | Use the end-to-end test stack `<name>`, e.g. `p07` — see [End-to-end test stacks](#end-to-end-test-stacks). Refused with `-t` or `--fake`, and with a `-d` that is the production data directory. Its own engine profile and, by default, its own data directory |
| `-d, --directory` | both | Edge account data directory (holds the login stashes) — the default, and any directory the CLI creates, is made `0700`; an existing directory keeps its mode, with a warning when other local users can read it |
| `-a, --app-id` | both | Application ID |
| `-k, --api-key` | both | Override API key from `keys.json` — also turns off the keys.json secret and the native HMAC signer. The client forwards it to the engine in the environment, not on the command line. An `apiKey` in the config file supplies the key without that override while it names the same key |
| `--locale <tag>` | both | Language tag (BCP 47 or POSIX). Also `EDGE_CLI_LOCALE` or `locale` in the config file |
| `--tcp=<port>` | both | Bind TCP on `127.0.0.1`, token-authenticated — off by default; bare `--tcp` and `--tcp=` are both errors, and `--tcp=0` picks an ephemeral port. On the client it is forwarded to the engine it spawns |
| `--idle-timeout=<seconds>` | engine | Self-shutdown once nothing holds the engine open — default `300`, `0` means never, a blank value is an error, and the maximum is `2147483` (about 24.8 days), which is Node's 32-bit timer ceiling in seconds. Above it a timer clamps to 1ms, so "stay up for a month" used to shut the engine down the instant it went idle |
| `--no-spawn` | client | Do not auto-start the engine; fail if none is running |
| `--timeout=<seconds>` | client | Per-request deadline (default `120`) — on expiry the client gives up while the engine runs the request to completion, so raise it for a whole-wallet `get-transactions`, `wait-for-all-wallets` or `resync-blockchain`. The maximum is `2147483` (about 24.8 days), the same timer ceiling as `--idle-timeout`; above it the command is refused with a usage error and exit `2`, because a clamped timer would fire after 1ms — the opposite of the "effectively never" a caller reaches for on `broadcast-tx` |
| `--session <id>` | client | Override the persisted `sessionId` |
| `--solve-captcha` | client | On `CHALLENGE_REQUIRED`, auto-solve ALTCHA PoW and retry |
| `-c, --config <path>` | both | Configuration file. Forwarded to the engine the client spawns, so one file decides both halves |
| `--tcp-host=<host>` | engine | TCP bind host, loopback only (default `127.0.0.1`) — a non-loopback address is a usage error, because the port would expose `spend` and `get-raw-private-key` to the network |
| `-u, --username` | client | Legacy one-shot login helper |
| `-p, --password` | client | Legacy one-shot login helper |
| `-h, --help` | both | Show options |
| `-v, --version` | both | Show the version this CLI was built from — the `version` in the app's `package.json` at build time, which the published package carries too |

`-u` names the account an account command runs as, in one-shot mode and on
every line of the prompt. The engine is asked whose the session in use is —
pinned or saved — and names are compared as core compares them, ignoring
case and spacing. If it is the named user's, it is used. If it is not —
someone else's, a light account's, or no longer live — but the saved
session is the named user's, the saved one is used.
Otherwise `-u` with `-p` (or `EDGE_CLI_PASSWORD`) logs in as the named
user, and that session replaces the saved one for later commands too; `-u`
alone is refused, naming the account that holds the session or saying it is
no longer live, so a command never runs against an account the caller did
not name. A saved session that is no longer live counts as none, so with a
password it is simply replaced.

When `-u` replaces the saved session it logs the old one out only if an
earlier `-u` logged it in and this command did not pin it with `--session`
or `EDGE_CLI_SESSION`. A session from a plain login is never logged out by
`-u`, since any shell may have exported its id; it stays in
`engine-sessions` until its own auto-logout, a `logout`, or `engine-stop`.

API keys load from `./keys.json`, then `~/.edge-cli/keys.json`
(`edgeApiKey`, `edgeApiSecret`, `pluginApiKeys`).

### The configuration file

`~/.config/edge-cli/edge-cli.conf`, or whatever `-c` names, is JSON. One
file decides both halves: the client forwards `-c` to the engine it spawns.
These are every key it takes. Anything else in the file is ignored
silently, so a misspelled key is a setting that does nothing:

| Key | Equivalent flag |
|-----|-----------------|
| `apiKey` | `-k`, except that naming the same key as `keys.json` keeps the `keys.json` secret and the native HMAC signer. A *different* key turns both off, because neither secret belongs to it |
| `appId` | `-a` |
| `directory` | `-d`, ignored under `--stack` |
| `workingDir` | a second spelling of `directory`, read only when `directory` is absent, and ignored under `--stack`. It is **not** a base for relative paths — those resolve against the process's own working directory, which nothing here changes and which `engine-config` reports as `configFiles.cwd` |
| `locale` | `--locale` |
| `testMode` | `-t`, ignored under `--stack` |

A flag always wins over the file. Note that `directory` and `workingDir` both
set the **Edge account data directory** — the one above that holds the login
stashes, and part of the profile a client hashes — so changing either points
the CLI at a different set of logged-in accounts and a different daemon.

There is deliberately no key for a username, a password or a login server:
credentials belong in the environment variables below, which every secret
flag has, and `-t` is the way to reach the tester servers.

### What not to put on a command line

`ps -ef` and `/proc/<pid>/cmdline` show an argv to every other user on the
host, and a shell writes it to its history file. Every secret the CLI takes
therefore also has a variable: a credential reads it when its flag is absent
(the flag wins when both are given), and key material reads it when its flag
says `@env`:

| Flag | Variable |
|------|----------|
| `--password`, and the global `-p` that goes with `-u` | `EDGE_CLI_PASSWORD` |
| `--password` on `change-password`, `create-account` and `check-password-rules` | `EDGE_CLI_NEW_PASSWORD` |
| `--pin` | `EDGE_CLI_PIN` |
| `--pin` on `change-pin` and `create-account` | `EDGE_CLI_NEW_PIN` |
| `--login-key` | `EDGE_CLI_LOGIN_KEY` |
| `--data-key` | `EDGE_CLI_DATA_KEY` |
| `--otp-key` | `EDGE_CLI_OTP_KEY` |
| `--recovery-key` | `EDGE_CLI_RECOVERY_KEY` |
| `--otp-reset-token` | `EDGE_CLI_OTP_RESET_TOKEN` |
| `--answer` on `login-with-recovery` (a JSON array of strings) | `EDGE_CLI_RECOVERY_ANSWERS` |
| `--answer` on `change-recovery` (a JSON array of strings) | `EDGE_CLI_NEW_RECOVERY_ANSWERS` |
| `--import-text` on `create-currency-wallet` | `EDGE_CLI_IMPORT_TEXT` |
| `--create-wallets` on `create-currency-wallets` | `EDGE_CLI_CREATE_WALLETS` |
| `--keys` on `create-wallet` | `EDGE_CLI_WALLET_KEYS` |
| `--spend-info` on `sweep-private-keys` | `EDGE_CLI_SWEEP_SPEND_INFO` |
| `--uri` on `parse-uri` | `EDGE_CLI_URI` |
| `--text` on `admin-repo-set` | `EDGE_CLI_REPO_TEXT` |

The reset token an `OTP_REQUIRED` error carries is a credential too, so the
CLI does not print it: it writes it to `~/.edge-cli/otp-reset-token`,
readable only by you, and names that file in the error. `request-otp-reset`
reads it back from the variable:
`EDGE_CLI_OTP_RESET_TOKEN="$(cat ~/.edge-cli/otp-reset-token)"`.

The rows with a command name are inputs that can carry a seed phrase, a
private key or recovery answers, so each has a variable on that command
only; `--keys`, `--spend-info`, `--uri` and `--text` elsewhere are ordinary
flags. Unlike the credentials above, these variables are read only when
asked for: give the flag as `@env` (`--import-text=@env`,
`--answer=@env`). Leaving `--import-text` or `--keys` out means "generate
fresh keys", so a variable read whenever the flag was absent would turn a
forgotten `export` into a wallet built from that seed — and would re-run an
exported `--create-wallets` batch or `--spend-info` sweep that a command
left out. `--flag=@env` with the variable unset is a usage error, and a
malformed JSON variable is reported under the variable's name.

The `NEW_` rows are not a second spelling of the flag: `--password` means
"authenticate with this" on `login-with-password`, `check-password` and
`change-username`, and "the new password" on `change-password` and
`create-account` — or a candidate to score, on `check-password-rules` — so
each meaning reads its own variable. One variable for both would make a
`change-password` that forgot its flag reset the account to whatever had
been exported for logging in, and a `create-account` give a new account
another account's credentials, both exiting 0. With only
`EDGE_CLI_PASSWORD` set, `change-password` and `create-account` report
`Missing --password (or set EDGE_CLI_NEW_PASSWORD)`.

Beside `-k` / `EDGE_CLI_API_KEY`, which the client already forwards to the
engine in the environment rather than on its command line, and
`EDGE_CLI_SESSION` for a `sessionId` — itself a bearer token.

None of these values reaches a URL. `check-password-rules`,
`admin-repo-list` and `admin-repo-get` are `POST` with the secret in the
body, because a query string is written down by everything it passes
through; the engine's own log redacts query values for the same reason.
Safe on a command line: a username, a wallet id, a token id, an address, an
amount, a file path.

When the native Edge API HMAC signer is available, the engine prefers it over
`keys.json` secrets for **both** `edge-core-js` and
`GET /v1/infoRollup/{appId}` on the info server. Plugin secrets come from that
fetch and overlay local `pluginApiKeys`. Set `EDGE_CLI_FORCE_KEYS_JSON=1`
(or pass `-k`) to force the JSON key/secret pair instead — useful for tester
embeds and debugging. `-t` signs infoRollup against `info-tester.edge.app`.

Locale: `--locale`, then `locale` in `edge-cli.conf`, then `EDGE_CLI_LOCALE`,
then `LC_ALL` / `LC_MESSAGES` / `LANG`, then `Intl`, then `en-US`. The tag
selects the language tables the engine's responses are built from. It also
sets `decimalSeparator` and `groupingSeparator`, which `GET /engine/status`
reports — but nothing on either CLI entry's import graph formats a number
through them, so today they are reported for a caller's benefit rather than
applied to anything the CLI prints. An already-running engine keeps its
locale; the client warns on mismatch and continues.

## Which assets work

`currency-configs` lists every plugin the engine registered — 87 ids — and
registration is not the same as being able to carry a wallet. Three groups
behave differently, and nothing in the API distinguishes them, so this is the
list:

| Group | State |
|-------|-------|
| UTXO (bitcoin, litecoin, dogecoin, …), the EVM chains (ethereum, base, arbitrum, optimism, polygon, binancesmartchain, avalanche — 29 plugins) and the other accountbased chains (stellar, solana, ripple, cardano, algorand, …) | Work. Created, loaded, synced and exported in QA. The EVM chains need `edge-currency-accountbased` 4.110.0 or later, the first release whose Node build ships `lib/ethereum/abi/` |
| **filecoin** and **binance** (the Beacon chain, not binancesmartchain) | **Broken.** `lib/filecoin/FilecoinTools.js` and `lib/binance/BinanceTools.js` both call `bip32.default(ecc)`, the v4 factory API, while the `bip32` that resolves is **2.0.6** — accountbased declares no `bip32` dependency, so it gets the copy `edge-currency-plugins` pinned. The module throws `Cannot read properties of undefined (reading 'call')` at load, and creating either wallet is a `500`. A version range in accountbased's own dependencies is the fix |
| The privacy coins (monero, zcash, zano, piratechain) | **Off.** Their engines need native libraries that do not load under Node, so the engine leaves these plugins disabled. `create-currency-wallet` for one is a `500` with `Cannot find a currency plugin for wallet type wallet:<chain>`, and core leaves an existing wallet of one out of the account's wallets, so `currency-wallets` and `wait-for-all-wallets` do not list it |

`wait-for-all-wallets` and `currency-wallets` report the wallets that did not
load as `unloadedWallets`, with `pluginHasLoadedWallet: false` for a type
where nothing loaded. The engine cannot say *why* — core swallows the throw
while building the engine, which is why a plugin that cannot load appears
in neither log on the login path — so this table is the explanation for the
two groups above.

`scripts/checkPluginPackages.js` holds both rows, run as
`npm run cli:plugins:check` from `precommit:cli`, `verify` and CI. A script
rather than a jest case, because `require`ing these packages inside jest
trips `ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING_FLAG`. It scans the bundled
plugin packages for a relative `require` whose file is not in the package,
it `require`s every plugin's `*Tools.js` — which is what loads the module
graph an engine needs — recording the two that fail today as an
allowlist, and it checks that this table names what those allowlists hold.
Anything else fails the gate, **and so does one of these starting to
work**, which is the signal to delete a row above. The first two checks
catch different things: one a file the package forgot to ship, the other a
bare dependency whose version does not match.

## Tester servers

**Always use `-t` / `--test` for testing. Never hit production in tests.**

`-t` points the engine at these six hosts (the only `*-tester.edge.app`
names that resolve):

| Host | `EdgeContextOptions` field |
|------|----------------------------|
| `https://login-tester.edge.app` | `loginServer` |
| `https://info-tester.edge.app` | `infoServer` |
| `https://sync-tester-us1.edge.app` | `syncServer` (array) |
| `https://sync-tester-us2.edge.app` | `syncServer` |
| `https://sync-tester-us3.edge.app` | `syncServer` |
| `https://change-tester.edge.app` | `changeServer` |

```bash
npm run cli -- -t --solve-captcha create-account --username=alice --password='pass' --pin=1234
npm run cli -- -t login-with-password --username=alice --password='pass'
```

Confirm with `edge-cli engine-config` — every server URL should be a
`*-tester.edge.app` host. `testMode` being true is necessary but not
sufficient: it means "not production", and `--fake` reports true while pointed
at `fake://login`, so read the server list to tell the two apart.

## End-to-end test stacks

`--stack <name>` points the client and the engine it spawns at one Edge
end-to-end test stack, the same server set the app's e2e build selects. A
name is one of the runner's pool, `p01` to `p32`; each service lives at
`<service>.<name>.edgetest.co`:

| Host (for `p07`) | Used for |
|------------------|----------|
| `https://login.p07.edgetest.co` | core `loginServer` |
| `https://info.p07.edgetest.co` | core `infoServer`, the signed `infoRollup` keys, the public rollup, and swap plugins' `infoServers` (see below) |
| `https://sync.p07.edgetest.co` | core `syncServer` (array of one) |
| `wss://change.p07.edgetest.co` | core `changeServer` |
| `https://rates.p07.edgetest.co` | every rates request (both the v2 and v3 paths), and swap plugins' `ratesServers` and `ratesServersV3` (see below) |
| `https://push.p07.edgetest.co` | every push-server request |
| `https://referral.p07.edgetest.co` | every referral-server request |

```bash
npm run cli -- --stack p07 -d /tmp/e2e-data engine-config
```

It selects servers and the key. Every request is signed with one of the
stack's own test keys, never with the native signer or a production
`keys.json` pair: the signed text names no host, so a production signature
sent to a stack could be replayed against production. A stack's keys are
the e2e fixture's `app` pair (`e2e/fixtures/stack/apiKeys.json`), which
every stack registers for the app's e2e build, and the `harness` and `cli`
pairs that `stack up` generates for that stack alone and keeps in its
handle. The CLI reads those from `~/.edge-cli/stacks/<name>.json`: copy the
stack's handle there, mode 0600 (`npm run -s e2e -- stack handle <id>`
prints its path), or write a file of its `cli` pair alone, as the e2e runner
does for `ctx.cli`:

```json
{ "apiKeys": { "cli": { "apiKey": "…", "apiSecret": "…" } } }
```

The file belongs to one stack, not to its name: a stack lasts a day by
default, and the next one on the same name makes pairs of its own. Copy the
handle again after each `stack up`, then stop any engine left from the last
stack on that name, which goes on signing with the pair it started with:

```bash
npm run cli -- --stack p07 -d /tmp/e2e-data engine-stop
```

Give it the same `--stack` and `-d` as your other commands (no `-d` when they
have none), since those name the engine. With no engine running it does
nothing. A handle whose stack has expired is
refused, naming the file, but one whose stack was taken down early is not:
the login server then refuses its key, and the engine's log names the file
the key came from. Without the file there is no `cli` pair, and the engine
refuses to start, naming the file, unless the key it would use is the
fixture's `app` key. A file with no `cli` pair is refused. The key that
would be used without `--stack` (`-k`, else the config file's, else
`keys.json`'s) is kept when it is one of the stack's, with its stack
secret; otherwise the stack's `cli` pair is used, and a `-k` that is not a
stack key is refused. A file that names another stack is refused too. A `keys.json`'s `pluginApiKeys` are not
used either: a stack's info server can point a plugin at any host with a key
in its URL, so local plugin keys would reach the stack's logs.

A stack's info server serves no plugin keys, so the plugins that need keys
turn on only from a `config.json`'s `corePlugins`, as they do in the app: run
from a directory holding the checkout's `config.json`, as the e2e runner's
`ctx.cli` does. Swap plugins are handed the stack's info and rates lists, but
only an edge-exchange-plugins that reads `infoServers`, `ratesServers` and
`ratesServersV3` uses them; the release this checkout installs does not, so
its swap plugins still ask Edge's own info and rates servers.

By default a stack does not share a data directory with production accounts.
The default is the stack's own, `~/.config/edge-cli-stacks/<name>`; the config
file's `directory` and `workingDir` are ignored, and a `-d` that is the
production default, `~/.config/edge-cli` (by any path to it), is refused; a
`-d` naming any other directory is the caller's to choose. The production
directory holds the login stashes, and signing in to a production account from
its stash would send the account's login and sync credentials to the stack,
whose logs every harness user can read.

A name outside the pool is a usage error, and so is `--stack` with `-t` or
`--fake`; a `testMode` in the config file is ignored under `--stack`. The
stack's login server is part of the profile hash, so a stack engine never
shares a socket with a production, tester or fake one, nor with another
stack's. `engine-status`, `engine-config` and `engine.json` report
`testMode: true`, since a stack is not production; `engine-config`'s
`servers` lists the stack's hosts. `isTesterConfig` does not accept them, so
`npm run test:cli:oneshot`, which needs the funded tester-fleet account,
refuses to run against a stack.

## Architecture

```mermaid
flowchart LR
  cli["edge-cli (one-shot)"] -->|"HTTP / unix socket"| engine
  script["scripts / curl"] -->|"HTTP / TCP (opt-in --tcp=9008)"| engine
  subgraph engine [edge-engine daemon]
    router[Router] --> sessions[SessionStore]
    sessions --> account1["EdgeAccount (sess_A)"]
    sessions --> account2["EdgeAccount (sess_B)"]
    router --> context["EdgeContext (single)"]
  end
  context --> core[edge-core-js + currency plugins]
```

ASCII equivalent:

```
edge-cli  ──HTTP──►  engine.sock  ──►  edge-engine
                                         │
                                         ├─ EdgeContext (one)
                                         └─ accounts by sessionId
                                            (sess_… → EdgeAccount)
```

A *profile* is a hash of `{ appId, directory, testMode, loginServer }`.
Distinct profiles get distinct run directories, so a tester engine and a
production engine can coexist. `directory` is canonicalised first — resolved
to an absolute path and through any symlink — so one data directory is one
profile however the path is spelled, and a trailing slash or a relative `-d`
cannot give it a second engine.

## Discovery

Under `~/.edge-cli/run/<profile>/` (files mode `0600`):

| File | Purpose |
|------|---------|
| `engine.json` | Discovery / lock: pid, apiVersion, socketPath, tcpPort, appId, testMode, startedAt |
| `engine.sock` | Unix domain socket (always on) |
| `session.json` | Last `sessionId` written by the client. Removed when the engine stops, since a session cannot outlive it |
| `engine-startup.log` | The spawned engine's stdout and stderr. A startup that dies before the socket exists (bad `keys.json`, a plugin that will not load) leaves a record here rather than a spawn timeout — and so does everything a *plugin* writes to stderr while the engine runs, which on a healthy engine is the larger part of it: `edge-currency-plugins` dumps a stack for every dropped socket. Kept when a stale lock is cleared, because the replacement engine is already writing to it |

A clean shutdown removes `engine.json`, `engine.sock` and `session.json`, and
the profile directory with them. `engine-startup.log` is **moved** to
`~/.edge-cli/logs/engine-<profile>-startup.log` when it has anything in it,
and deleted when it does not — it used to be deleted either way, so the one
surface carrying a plugin's own output was erased by the stop that followed
it. From there it ages out with the engine logs.

Example `engine.json`:

```json
{
  "pid": 40123,
  "apiVersion": "1.0.0",
  "socketPath": "/Users/you/.edge-cli/run/8f3a.../engine.sock",
  "tcpPort": null,
  "appId": "",
  "testMode": true,
  "startedAt": "2026-08-06T04:55:00.000Z"
}
```

Client flow: the profile is a pure hash of four argv-derived values, so the
client needs nothing on disk to know which socket to use. It sends the request
straight at that socket; only on ENOENT or ECONNREFUSED does it spawn the
engine (unless `--no-spawn`), and `ensureEngine` pings `/engine/status` first
in case one is already up, then polls readiness for up to 30 s and retries the
request once.

```bash
# Manual status check over the socket
curl --unix-socket ~/.edge-cli/run/<profile>/engine.sock \
  http://localhost/engine/status
```

## Sessions

Successful login returns an opaque `sessionId` (`sess_` + base58 of 16 random
bytes). Account-scoped REST paths look like:

```
/account/{sessionId}/wallet/balance-map?walletId=<id>
```

A `sessionId` **is** the credential: every account-scoped route checks it and
nothing else, so holding one means `get-pin`, `get-raw-private-key`,
`get-login-key` and `spend`. Core authenticates the login itself via password
/ PIN / key / recovery; `sessionId` scopes everything after that.

The Unix socket therefore needs no transport auth of its own — it is `0600`
inside a `0700` directory, so the operating system is the check. **The
loopback TCP listener does**, because any process on the host can reach
`127.0.0.1` whatever user it runs as, and so can a web page the user happens
to be looking at. With `--tcp` the engine:

- mints a bearer token at startup and writes it to the `0600` run file as
  `tcpToken`, and requires it in an `X-Edge-Token` header;
- refuses any request carrying an `Origin` header, and any request whose
  `Host` is not the address it bound — which is what stops a page reaching it
  by rebinding a name onto the port;
- refuses to bind anything but a loopback address.

```bash
edge-cli engine-status                    # starts an engine
TOKEN=$(jq -r .tcpToken ~/.edge-cli/run/<profile>/engine.json)
curl -sH "X-Edge-Token: $TOKEN" http://127.0.0.1:9008/engine/status
```

A missing or wrong token is `401 UNAUTHORIZED`; a bad `Origin` or `Host` is
`403 FORBIDDEN`. `engine-sessions` truncates every `sessionId` it reports, so
the listing is a diagnostic rather than a way to collect credentials.

The client persists the latest id in `session.json` so commands chain without
re-typing. Override with `--session <id>` or `EDGE_CLI_SESSION`.

**Auto-logout** mirrors the GUI: the engine reads `autoLogoutTimeInSeconds`
from the account’s synced `Settings.json` (default `3600`, `0` = disabled) and
logs the account out after that much idle time since the last REST call that
touched the session. `edge-cli touch` is an explicit keepalive.

The setting is re-read as the engine sweeps, so changing it on another device
reaches a session the engine is already holding: within 15 seconds normally,
and within a minute for a session whose auto-logout is currently off, which is
re-read less often because the read is a decrypt and a parse with no cache.

**Engine idle shutdown:** after ~5 minutes with nothing holding it open, the
engine closes the context, unlinks the socket / run file, and exits. Four
things hold it: a logged-in session, a live subscription, a request being
served, and a handle that belongs to no session — a pending edge login or a
parked admin lobby, each with a TTL of the same 5 minutes. Configure with
`--idle-timeout` (`0` = never). A live `subscribe` holds it open — see
[Subscribing to events](#subscribing-to-events).

`engine-status`'s `idleShutdownAt` reports the first, second and fourth of
those but not the third, because the request asking for it is itself in
flight.

**Fatal exits.** An `uncaughtException` ends the engine: it unwound a stack
and left state nothing can reason about, so the engine logs it, runs the
normal shutdown and exits `1` — the one case where `engine-startup.log` is
*kept* in the profile directory rather than retired, because it is the file
that says why. An **unhandled rejection is not fatal**: it is logged at
`error` level with the whole rejected value and the engine stays up. That is
deliberate and it is not Node's default. A rejection nobody awaited means
whatever was going to read that value has none, which is the plugin's
problem; taking the daemon down for it would cost every session, every live
`subscribe` stream and every object handle in the process — and at least one
plugin rejects on a timer, so it did, every 10 to 20 seconds, on an account
holding one `wallet:fio` wallet.

```bash
edge-cli -t login-with-password --username=alice --password='pass'  # stores sessionId
edge-cli currency-wallets                 # uses persisted session
edge-cli engine-sessions
edge-cli touch
edge-cli logout
```

## CAPTCHA

`usernameAvailable`, `createAccount`, and `loginWithPassword` can raise a
login-server CAPTCHA. The engine does **not** solve it. It returns:

```json
{
  "error": {
    "code": "CHALLENGE_REQUIRED",
    "status": 403,
    "message": "Login requires a CAPTCHA challenge challengeId=EXAMPLECHALLENGE challengeUri=https://login-tester.edge.app/captcha/EXAMPLECHALLENGE Retry the same request with body/query challengeId after solving, or use CLI --solve-captcha.",
    "details": {
      "challengeId": "EXAMPLECHALLENGE",
      "challengeUri": "https://login-tester.edge.app/captcha/EXAMPLECHALLENGE"
    }
  }
}
```

Options:

1. **CLI helper** — `--solve-captcha` on any login command headlessly
   solves ALTCHA PoW at `challengeUri` and retries with `challengeId`.
2. **Manual** — open the URI in a browser, then re-run the command with
   `--challenge-id <id>` (or pass `challengeId` in the REST body).
3. **Prefetch** — `edge-cli fetch-challenge` → `POST /fetch-challenge`.

Automated tests use the same ALTCHA solver (see `src/cli/client/solveCaptcha.ts`).

## Edge login (QR / barcode)

`edge-cli request-edge-login` requests a pending Edge login and prints JSON the
approving device can use. By default it then **blocks**, polling every 2 seconds
for up to 5 minutes, and stores the session as soon as the login is approved.
Pass `--no-wait` to print the JSON and exit immediately, which is what a script
that drives its own polling wants:

```json
{
  "pendingId": "pending_7Qk3mVJ2xR4t",
  "lobbyId": "HbC9mVJ2xR4tN8pL",
  "uri": "edge://edge/HbC9mVJ2xR4tN8pL",
  "state": "pending"
}
```

Approve from another logged-in Edge device (Scan QR), or paste `uri` /
`lobbyId` via **Scan QR → Enter** (useful with Maestro on the iOS simulator).

`--show-qr` also draws `uri` as a QR code below the JSON, for the Edge app to
scan. Both go to stdout, so a script that parses stdout should leave the flag
off. Each module is two spaces on an explicit black or white
background: no block characters, which split apart on terminals that add
space between lines, and no reliance on the terminal's own background, so it
scans on a dark theme or a light one. The code has the standard 4-module quiet
zone; a terminal too small for that gets a compact form, and one too small for
either gets a note to enlarge it or zoom out. Allow about 75 columns and 40
rows.

After `--no-wait`, poll it yourself with `poll-edge-login <pendingId>` (or
`GET /pending-edge-login/{pendingId}`) until `state` is `done` — it then carries
the session — or `error`. `fetch-lobby <lobbyId>` reads the lobby without
waiting, and `cancel-request <pendingId>` abandons it.

## Command shape

Commands are not listed here. The full reference — every command paired with
the REST call it makes and the `edge-core-js` call behind it, with request and
response types and an example — is generated from the route declarations:

**[docs/api/dist/index.html](./api/dist/index.html)**

```bash
npm run docs:api          # rebuild it
npm run docs:api:gates    # check it still matches src/cli
```

Every command follows one shape:

```
edge-cli [global flags] <command> [--flag=value ...]
```

| Form | Example |
|------|---------|
| Preferred | `--wallet-id=7o7i6` |
| Also accepted | `--wallet-id 7o7i6` |
| Boolean | `--paused` means true; `--paused=false` turns it off. A required one must be written out: `--paused=true` |
| Repeatable | `--answer=rex --answer=oak` |
| Lists | comma-separated, no spaces: `--export-format=csv,qbo` |
| JSON | single-quoted: `--spend-info='{"tokenId":null}'` |

Arguments are named. A command takes a bare positional only where the value is
a base58 identifier the engine issued — an object handle, a pending login —
because only those are safe as a URL path segment. A wallet id is base64 and a
username is free text, so both are flags. `edge-cli help <command>` prints the
exact usage for any of them, and that text is generated from the same source
as the reference.

For the native asset, omit `--token-id` rather than passing the literal
`null`. An empty `--name=` is a usage error, as are unknown flags and extra
positionals.

### Subscribing to events

`edge-cli subscribe` holds a Server-Sent Events stream open and prints one JSON
object per line until you interrupt it. It runs concurrently with ordinary
one-shot commands, so a subscriber in one terminal watches what another
terminal does:

```bash
# terminal 1
edge-cli subscribe --type=session.created --type=session.expired

# terminal 2
edge-cli -t login-with-password --username=alice --password='pass'
edge-cli logout
```

A live subscription keeps the **engine** alive past its idle timeout — the
stream would otherwise die under the subscriber. It does **not** keep an
**account** logged in: the auto-logout timer still fires on schedule.

Scope comes from the query string. `subscribe` opens an **unscoped** stream,
which carries context-level events and survives for as long as the engine
does — so a subscriber that logged in, was auto-logged-out and logged in again
keeps the same stream, and `subscription.closed` arrives only when the engine
stops. A stream opened with `?sessionId=` is account-scoped and that session's
logout closes it. `?walletId=` narrows it within that account, for whenever a
wallet-scoped event exists — none does today, so it changes nothing you
receive; `?type=` repeated
filters it in the engine, so an unwanted event never crosses the socket.

`subscribe` exits `130` on Ctrl-C — `128 + SIGINT`, so a supervisor or a
`while edge-cli subscribe …; do` loop can tell an operator's interrupt from
the engine ending the stream — and `7` when the engine ends it, or for any
close reason it does not recognise. Inside the interactive prompt a Ctrl-C
leaves the session's exit code alone, since one interrupted subscription must
not decide the exit code of the whole session. A Ctrl-C during a cold start
has to wait for the engine to finish spawning before the stream can be closed
cleanly; a second Ctrl-C in that window exits `130` immediately instead.

### Exit codes

| Code | Meaning |
|------|---------|
| `0` | Success |
| `1` | Generic failure |
| `2` | Usage / bad argv |
| `3` | Auth / session |
| `4` | Not found |
| `5` | Validation / funds |
| `6` | Network |
| `7` | Engine unavailable |

`130` sits outside this table: it is `128 + SIGINT` rather than a mapped
error code, and `subscribe` is the one command that produces it.

Codes `3` to `6` are assigned from the published error catalogue: an explicit
row per code where its HTTP status would say the wrong thing — `PASSWORD_ERROR`
is a `400` that is an auth failure, `USERNAME_ERROR` a `400` that is
validation — and otherwise from the status itself, so a `422` is validation
and a `410` is not found. The generated reference lists every code under its
exit code. Two codes are deliberately generic: `INTERNAL_ERROR`, which is the
unmapped failure by definition, and `OBSOLETE_API`, which means this build is
too old for the login server and has no exit code of its own.

Four rules sit outside the catalogue, and the reference states them with the
codes they belong to:

- An unlisted error code arriving with HTTP `502`, `503` or `504` exits
  `6` (network), not `1`.
- A failure to connect to or spawn the engine exits `7`, and is not an API
  error at all.
- A bad command line exits `2` before any request is made.
- The client's own `--timeout` expiring, and the engine closing the
  connection mid-answer, exit `6` under their own codes `REQUEST_TIMEOUT`
  and `CONNECTION_CLOSED`. Neither is an engine error — no response arrived
  — and in the timeout case the engine runs the request to completion, so
  the command may still take effect.

Only after those does `1` apply, so `1` means "failed, with no more specific
mapping" rather than "unknown error".

## Source layout

```
src/cli/
  engine/
    index.ts           # Daemon entry, signals, shutdown
    engineArgs.ts      # The daemon's argv, from the shared flag table
    makeCoreContext.ts # Plugin registration + makeEdgeContext
    server.ts          # HTTP handler; unix (+ optional TCP) listeners
    router.ts          # Method + path dispatch
    route.ts           # route() — the declaration every doc and command is built from
    doc.ts             # doc() — prose attached to a cleaner
    fieldDocs.ts       # Prose for fields that recur across schemas
    schemas.ts         # Query coercions and shared response shapes
    objectHandles.ts   # Handles for core values that cannot cross JSON
    sessions.ts        # SessionStore + auto-logout ticker
    idleShutdown.ts    # Idle self-shutdown
    shutdownTiming.ts  # Shutdown budgets, read by the client too
    discovery.ts       # Profile hash, run-file, socket paths
    runFile.ts         # The run file's cleaner, so the log sweep can read it
    errors.ts          # EngineError + core → HTTP mapping
    errorGroups.ts     # Error codes that recur across routes
    apiVersion.ts      # The protocol version, for every surface that shows it
    transportAuth.ts   # Token, Host and Origin checks for the TCP listener
    tcpPort.ts         # --tcp parsing, shared by both entries
    cliHome.ts         # ~/.edge-cli and the paths under it
    readJsonConfig.ts  # One read-parse-clean for the config files
    sweepTicker.ts     # The periodic sweep both stores run
    json.ts            # Body parse / Uint8Array·Map codec
    internal.ts        # `$internalStuff` access for the admin routes
    resolve.ts         # walletId prefix, tokenId parsing
    events.ts          # SSE hub
    logger.ts          # Engine log file
    cliConfig.ts       # edge-cli.conf + default directory
    dataDir.ts         # The data directory's mode: tighten ours, warn on yours
    keysConfig.ts      # keys.json search path
    appConfig.ts       # appId / app config
    fetchPluginKeys.ts # Remote plugin keys over the signed infoRollup
    exchangeInfo.ts    # The info server's swap disables, for fetch-swap-quotes
    nodeApiSigner.ts   # Node HMAC signer for the Edge API
    apiCredentials.ts  # Which key and which signer every request uses
    testerServers.ts   # Re-export of src/util/testerServers
    fakeServers.ts     # The in-process --fake server URLs
    stackKeys.ts       # The key pairs --stack signs with, from ~/.edge-cli/stacks
    stackName.ts       # The stack pool's names, with no imports
    stackServers.ts    # --stack names and their edgetest.co hosts
    serverMode.ts      # -t / --fake / --stack, resolved for the profile hash
    routes/            # status, login, account, wallets, …
  client/
    apiClient.ts       # HTTP over the engine’s unix socket
    clientArgs.ts      # --timeout, --tcp and -c, refused as usage errors
    spawnEngine.ts     # Auto-spawn + readiness poll
    sessionFile.ts     # Persisted sessionId
    solveCaptcha.ts    # Headless ALTCHA solver for --solve-captcha
    output.ts          # JSON / NDJSON output + exit codes
    exitCodes.ts       # Error code → exit code, shared with the reference
  commands/            # Argv → apiClient → output (no core imports)
  command.ts           # command() registry
  commandArgs.ts       # Per-command flag parsing
  parseArgs.ts         # Client/engine argv before the command name
  flagTable.ts         # Every global flag, once; both help texts render it
  bootNodeLocale.ts    # Locale detection, before anything reads a string
  bootEngineLocale.ts  # Applies it; engine only, so the client ships no tables
                       # (src/__tests__/cli/clientBundleTables.test.ts checks that)
  generatedSchemas.ts  # Cleaners for the files scripts/build* generate
  index.ts             # One-shot and interactive front-end
```

Shared, outside `src/cli/`: `src/util/predicates.ts` holds the small
predicates both halves use, because `src/util/exportTxInfo.ts` needs one and
that module is reached from the app — the React Native bundle must not import
out of the daemon's directory. `src/util/testerServers.ts` sits there for the
same reason, for `src/util/maestro.ts`, and `src/cli/engine/testerServers.ts`
re-exports it so the daemon's own modules keep reading it from the daemon's
directory. `src/util/sleep.ts` and `src/locales/localeKeys.ts` are leaves on
the same terms: one `sleep` instead of three private copies, and the
locale-tag resolution without the eleven translation tables, which is what
keeps them out of the client bundle. `src/cli/timerCeiling.ts` holds Node's
32-bit timer ceiling for the three places that refuse against it, including
the client-safe `requestBudget.ts`.

Every module in `src/cli/engine/` is listed above, and
`npm run docs:api:verify` fails on one that is not — the map is the only
hand-maintained inventory of the engine left, so it is gated rather than
trusted.

## Tests

| Script | What it runs |
|--------|--------------|
| `npm run test:cli:offline` | `testCliFake` + `testCliSubscribe` against the sources, through `sucrase/register`. No network, no Edge API key. |
| `npm run test:cli:offline:built` | `build:cli`, then the same suites against the `lib/edgeCli.js` it produces — which is how the CLI is run until a package is published. `verify`, which is what CI runs, makes that build too and runs the suites against it as `test:cli:offline:bundle`. |
| `npm run test:cli:node-safe` | Loads the GUI modules the CLI shares under plain Node, then runs both CLI entry points — `src/cli/index.ts` and `src/cli/engine/index.ts` — with `--help` under the same poison hook, so a `react-native` import at module scope fails here on either half's graph. |
| `npm run test:cli:network` | One-shot, CAPTCHA and Edge-login suites. Needs the network and an Edge API key. |
| `npm run docs:api:gates` | The five documentation gates: `check`, `verify`, `contracts`, `core` and `coverage`. `cli:manifest:check` and `cli:plugins:check` run beside them in both `verify` and `precommit:cli`; `docs:api:committed` only in `verify`, which is what CI runs. |
| `npm run test:cli:node-hmac` | The Node HMAC addon against a JS reference, and `makeCoreContext` signing a real `infoRollup` fetch. Needs `npm run build:cli:all` first, so it is in neither hook nor CI. |

The husky `precommit` hook runs the gates, `cli:manifest:check`,
`cli:plugins:check`, `test:cli:node-safe`, `build:cli` with
`verify:bundle:tables` (the check that the client bundle carries no
translation table), and `test:cli:offline` only when the commit stages one
of the paths `scripts/util/cliGatePaths.js` names —
`src/cli`, `scripts`, `docs/api`, `docs/EDGE_CLI.md`, `src/util`,
`src/locales`, `package.json`, `package-lock.json` and the four single
modules outside those trees that the CLI's graph reaches
(`src/configKeysMerge.ts`, `src/configKeysSchema.ts`,
`src/selectors/WalletSelectors.ts`, `src/types/types.ts`); the two trees
because the CLI shares them, the manifest files because the manifest mirrors
them, and the four because `ungatedCliModules()` walks the CLI's own entry
points and fails on any module no gate path covers — about two and a half
minutes
that the great majority of commits in this repository have no reason to pay,
and a hook people skip with `--no-verify` also skips the `tsc` and `jest` that
were there before the CLI existed. CI runs all of them unconditionally.

Both offline suites run with `EDGE_CLI_CHECK_RESPONSES=strict`, so every
response they provoke is checked against its route's own `returns` cleaner and
a shape that drifts from the published reference fails the suite. The engine's
default is `warn`: a mismatch is a documentation bug rather than the caller's
fault, so production logs it and sends the body through untouched.

Three different transforms produce a working CLI — `sucrase` for the suites,
`@react-native/babel-preset` for jest, `@babel/preset-env` for the bundle — so
a defect can exist in only one of them. `EDGE_CLI_BIN=<path>` points either
offline suite at any built CLI.

## REST API

Full method/path/body/error documentation is generated:
**[docs/api/dist/index.html](./api/dist/index.html)**, with an OpenAPI 3.1
document beside it at `docs/api/dist/openapi.json`. The source of truth is
`docs/api/`; see [docs/api/README.md](./api/README.md).

## Publishing to npm

The CLI ships as its own scoped package, built from this repository but not
containing it: rollup inlines every module the CLI reaches from `src/`, so the
published package is the two bundles, this document as its README, and
`LICENSE` — and deliberately not the native addon, for the reason spelled
out below. The app's `package.json` stays `private: true` and is
never the thing published — `scripts/publishCli.ts` assembles a separate
manifest in a temporary directory.

| File | Role |
| --- | --- |
| `src/cli/npmMeta.ts` | The decisions: package name, bin name, the SPDX licence id, and the published file list — plus the signer filename, which `--with-signer` adds to that list. |
| `src/cli/generated/npmPackage.json` | The manifest, generated. `npm run cli:manifest` writes it; `cli:manifest:check` is the gate. |
| `scripts/buildCliManifest.ts` | Derives the dependency list from the module graph. |
| `scripts/publishCli.ts` | Builds, stages and publishes. |

The version is not a decision: the CLI ships in lockstep with the app, so the
manifest takes it from the app's own `package.json`. There is no second number
to bump, and a published CLI says which app release it corresponds to. The
cost is that each version can be published once, since npm will not replace an
existing one — so a CLI-only fix goes out on the next app version bump rather
than on its own.

The dependency values are the versions `package-lock.json` resolves, not the
app's caret ranges. Lockstep is the point of pinning the CLI's version to the
app's, and npm does not publish a lock — so a published `^2.22.1` would
resolve again, elsewhere, later. `npm run cli:manifest` prints any dependency
the lock does not resolve, and the non-optional peers an install would pull in
beside them: `edge-currency-accountbased` declares its React Native modules
that way, which is why the install line says `--omit=peer`.

The dependency list is derived rather than written down. `rollup.config.cli.mjs`
externalises every key of the app's `dependencies`, so the bundles leave all of
them as bare `require`s while needing about a dozen; anything the app does not
declare is inlined instead. The generator walks the module graph from both
entry points, keeps the bare specifiers the app declares as dependencies,
skips builtins and type-only imports, and treats the rest as bundled. The
result is checked against the built bundles' own `require` calls.

A signed publish needs `edgeCliKey.json` and nothing else:

```sh
npm run publish:cli -- --dry-run      # build, stage, pack, publish nothing
npm run publish:cli -- --out /tmp/pkg # stage for inspection, then stop
npm run publish:cli                   # publish
```

With `edgeCliKey.json` present the script runs `build:cli:all`, which
generates the XOR-split secret shards from it, compiles the Node HMAC addon
and copies it beside the bundles. Without the key the addon cannot be built, so publishing requires
`--allow-unsigned` and the staged README says the build cannot sign. A publish
from a dirty tree is refused, because the registry copy could not then be
re-derived from any commit, and the README's links into this repository are
pinned to the commit being published — so that commit has to be on
GitHub for good: after a fetch, a HEAD that no long-lived branch
(`develop`, `master`, `staging`) and no tag on the remote contains is
refused, as is one whose remote refs could not be refreshed, unless
`--allow-unpushed` says the links may break. A feature branch does not
count, since its next force-push drops the commit.

While the npm route is closed (`NPM_ROUTE_OPEN` in
`scripts/util/publishArgs.ts`), every publish to npm is refused, before
anything is built. One whose shrinkwrap holds a git dependency that npm 10 and
11 would prepare is refused with the route open too, since their
`npm install -g` and `npx` would then install that package's development
dependencies as well, which nothing pins. `--dry-run` and `--out` still work,
and the GitHub release is not affected.

A publish is also refused while the plugin check knows of a broken family
(`scripts/util/knownPluginBreakage.js`, the same lists `cli:plugins:check`
holds the installed packages to): a version is published once and the CLI
moves in lockstep with the app, so a package missing a chain would burn the
version number until the next app bump. Filecoin and Binance are on that list
until `edge-currency-accountbased` fixes its `bip32` range, so a publish
passes `--allow-broken-plugins` to say that shipping without those two is
deliberate.

**By default the published package carries no HMAC addon**, and the default
exists because of what the addon carries. Its shards reconstruct the secret it
was built from, and the runtime pad is `NODE_API_SIGNER_BUNDLE_ID`, a constant
in this public repository, so anyone with `npm pack` and `strings` can recover
it. That is why the addon is built from `edgeCliKey.json` alone and never from
the app's `edgeKey.json`: a tarball carrying the secret the iOS and Android
release builds sign with would hand it out more cheaply than a store binary.

### Publishing with a signer

The intended procedure, and the reason `--with-signer` exists:

1. Put a key pair **issued for the CLI** in `edgeCliKey.json`. `edgeKey.json`
   stays the app's, and the addon never reads it.
2. `npm run build:cli:all`, which generates the shards, compiles the addon and
   copies it beside the bundles.
3. `npm run publish:cli -- --with-signer`.

`--with-signer` is refused without `edgeCliKey.json`, and refused when that
file shares its apiKey or apiSecret with `edgeKey.json`. With it, the addon is
added to the manifest's `files` — npm's `files` is an allowlist, so staging the
file is not enough — and the publish is refused if it did not make the list,
since a tarball that silently lacks the addon would be published as signed.
Before anything is packed, the staged addon signs a probe, and the publish is
refused unless the answer matches an HMAC of `edgeCliKey.json`'s key:
`--no-build` stages whatever `lib/` holds, which can be an addon built from
some other secret.

The addon rides in the main package, built for the publishing machine's
platform, and `loadNodeApiSignerNative` answers `null` everywhere else: there
are no per-platform `@edgeapp/cli-*` packages, and `CliPackageMeta` declares
none. Git history holds the fan-out shape — `NativePackage`, `os`/`cpu`, the
`optionalDependencies` branch — for the day those packages exist.

### Publishing without one

`--allow-unsigned` publishes with no addon at all, which is what a build with
no `edgeCliKey.json` can do. Such a CLI makes unsigned info-server requests,
cannot read gated plugin keys, and **needs an `edgeApiKey` of its own**:
`./keys.json`, `~/.edge-cli/keys.json`, or `-k`. With neither a signer nor a
key the engine refuses to start and says so; `--fake` needs nothing. The
staged README says all of this, and says it only when it is true — `signed`
is read off the manifest the tarball will carry, not off the staging
directory, so a stale addon left in a reused `--out` cannot suppress the
warning.

## Releases on GitHub

Mason builds the CLI in every run of the `build` workflow, as `app.edge.cli`,
in a group of its own, `cli`, beside the app's builds and after the tests:
`cli/mac` on a Mac for `darwin-arm64`, and `cli/linux` on a Linux machine for
`linux-x64`. Each stages the package as `publish:cli --out --with-signer`
does, after the offline suites pass against the built bundle, so each
compiles its own platform's Node signer, then `scripts/buildCliRelease.ts`
builds its release:

| File | What it is |
| --- | --- |
| `edge-cli-<version>-<platform>.tar.gz` | The official Node.js runtime for the platform, npm included: the version `CLI_NODE` in `scripts/buildCliRelease.ts` pins, refused unless its SHA-256 is the one pinned there; the package, with its signer and the `npm-shrinkwrap.json` `publish:cli` staged; and `bin/edge-cli`, which runs the package with that runtime. |
| `install.sh` | `scripts/installCli.sh`. |
| `SHA256SUMS` | The digest of each file above. |

The dependencies are not in the tarballs. `install.sh` installs them with the
runtime's own npm, `npm ci --omit=dev --omit=peer --ignore-scripts
--legacy-peer-deps` against the shrinkwrap, so every install of a release
gets the app's tree, with the prebuilt binaries for that machine. It fetches
one tarball per entry, which holds for `install.sh` only, not for an install
from npm. A git dependency comes as its pinned commit's tarball, so the
machine needs no `git`, and `install.sh` tells npm, through npm's
`_PACOTE_NO_PREPARE_`, not to install that package's own development
dependencies, which no lockfile pins. `scripts/buildCliRelease.ts` refuses a
runtime whose npm does not read that variable. npm 10.9.9 still runs a git
dependency's `prepare` script, whatever `--ignore-scripts` says, so
`scripts/cliShrinkwrap.ts` refuses to stage a package with such a dependency.

The shrinkwrap is the app's tree. `publish:cli` locks the staged package
seeded with the app's `package-lock.json` and its overrides, resolving peers
as the app does, so npm keeps the versions the app locked. Where the app's
lock leaves out an entry's `resolved` or `integrity`, `scripts/cliShrinkwrap.ts`
fills it in from the npm registry for that exact version. A source the lock
does record stays, so a git dependency keeps the commit the app's lock pins,
whatever its upstream's default branch does later. The script then refuses
any entry whose version the app's lock does not hold, or whose source
differs from the one the app's lock records, and any git dependency that is
pinned to no commit or whose address the runtime's npm would not fetch as one
tarball. That npm needs `git` for a host it does not know and for gitlab.com,
and rewrites any spelling of a known host but its own, which
`_PACOTE_NO_PREPARE_` would then not match. It also refuses an override of a
package in the tree that is not a plain range under a plain name, such as a
nested one or one for `name@range`: it does not follow those, so one could
hide a git dependency that is pinned to no commit. So nothing reaches npm or
a release that the app's tests did not run on. Last, it runs
`install.sh`'s `npm ci` as a dry run on the finished stage, with the same
arguments and the version of npm that `CLI_NODE` names, which `npm exec`
fetches. A package npm would refuse to install fails there, before anything
is packed or uploaded.

The Node.js runtime is pinned too. `CLI_NODE` names the version and each
platform's tarball digest. To move it, verify the new release's
`SHASUMS256.txt.asc` with a key from
[nodejs/release-keys](https://github.com/nodejs/release-keys)
(`gpg --verify SHASUMS256.txt.asc`), then copy the four digests, and the
version of the npm it carries, into `CLI_NODE` in a reviewed commit. Then
run the `install.sh` of a release built with it, with `npm_config_logs_dir`
set to an empty directory, since npm's logs are otherwise deleted with the
installer's work directory. It should then hold one log (a nested install
writes a second), with one `http fetch GET` line for each entry of the
package's `npm-shrinkwrap.json`.
The build never takes a digest from nodejs.org. On master the version is
`package.json`'s. On any other branch it is a development version of it,
`<version>-dev-<branch>` (`4.53.1-dev-paul-cli` for `paul/cli`), which the
stage stamps into `package.json` before building, so the tarball names and
`edge-cli --version` both carry it.

Before keeping anything, each stage installs its tarball with `install.sh`,
as `curl … | bash` would, and runs the offline suites against the installed
CLI. Each release is kept as the run's `app.edge.cli.<platform>` artifact.

Nothing is published by default, on master either. A run requested with the
`publishCli` parameter (`"params": {"publishCli": true}`) adds a
`cli-release` stage, which gathers both platforms' files, writes one
`SHA256SUMS` over them, and publishes them on GitHub as `cli-v<version>`,
where anyone can download them: a draft until every file is up, and never
marked latest, because the repository's latest release is the app's.

- From master, a version that already has a release keeps it, so the CLI's
  next release comes with the next app version.
- From any other branch, the release is a GitHub prerelease, and it replaces
  the branch's previous one, tag included.
- Without `--version`, `install.sh` installs the newest `cli-v<x.y.z>`,
  skipping development versions; `--version 4.53.1-dev-paul-cli` installs
  one.

The `cli-release` stage has no checkout, and it alone declares
`CLI_RELEASE_GITHUB_TOKEN`: a value secret of the project on the Mason
master, holding a token with `contents: write` on EdgeApp/edge-react-gui.

To build and try a release for this machine locally:

```sh
npm run publish:cli -- --out build/cli-package   # add --with-signer to carry the signer
node -r sucrase/register scripts/buildCliRelease.ts --package build/cli-package --out build/cli-release
EDGE_CLI_RELEASE_DIR=$PWD/build/cli-release bash build/cli-release/install.sh --user
```
