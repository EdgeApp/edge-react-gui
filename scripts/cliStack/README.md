# The CLI against real servers

`npm run test:cli:stack -- --stack pNN` runs the real Edge CLI against a real
[end-to-end stack](../../e2e/README.md). It proves what only real servers,
several devices or real processes can. Argument parsing and the shapes of
answers are proven offline, by `scripts/testCliFake.ts` and the unit tests.

Nothing is spent and nothing is broadcast. Every account is made in the run and
deleted by it, also after a failure or Ctrl-C.

## Running it

The suite only uses a stack. Bring one up first, and take it down after:
`npm run -s e2e -- stack up` and `stack down`, whose flags and keys are in
[`e2e/runner/README.md`](../../e2e/runner/README.md). The suite itself needs no
secret: a stack registers the committed test key.

```bash
npm run test:cli:stack -- --stack p07
npm run test:cli:stack -- --stack p07 --only engine
npm run build:cli && EDGE_CLI_BIN=lib/edgeCli.js npm run test:cli:stack -- --stack p07
```

| Argument | Meaning |
| --- | --- |
| `--stack pNN` | The stack. Required. |
| `--only <group>,…` | Runs these groups alone. |
| `--jobs <n>` | Groups at once, 4 by default. |
| `--engines <n>` | Engines alive at once over all groups, 8 by default. Each takes 170 to 420 MB. |
| `--out <dir>` | Where the logs and `result.json` go. A new temporary directory by default. |
| `--list` | Prints every CLI command with what proves it, and exits. |

`EDGE_CLI_BIN` runs a built bundle, with the engine beside it, instead of the
sources.

It exits 0 when every group passed, 1 when something failed, and 2 for bad
arguments. `result.json` has each group's checks, time and accounts. Each
device has a transcript, `<out>/<group>/<device>.log`, and its engine's logs
beside it.

An engine that did not stop when asked, and had to be killed, is printed as
`KILL` and listed under `enginesKilled`. That alone does not fail the run.

A run also fails when an account could not be deleted, when an engine is still
running at the end, when an engine's log has an uncaught exception, or when a
password, key, seed, recovery answer or token of the run is in a transcript or
in an engine's log, or when one of those files could not be written or
searched. So does one that ended early: by Ctrl-C or another signal, by an
error that nothing waited for, or because its output was closed, as `| head`
does. A run of every group fails when a command a group claims was never
proven.

A crash that is a filed bug is printed as `KNOWN` and kept under `crashes` in
`result.json`, and does not fail the run. `crashes.ts` lists those bugs.

## Limits of a stack

All devices of a run share one IP address, and the login server limits what one
address may do in a day. A stack takes about three whole runs, or three runs of
`twoFactor`, before a sign-in can answer `CHALLENGE_REQUIRED`. Then bring up a
new stack.

So never sign in by password to an account that does not exist. Give each
account at most two wrong PINs: after three the server makes a PIN wait.

## Adding a check

A group is one file in `groups/` that exports `group`. The suite finds it by
its name. `groups/engine.ts` is a short one to copy.

- `proves` and `refuses` must equal the group's row of `OWNERS` in
  `inventory.ts`. A command counts as proven when it answered successfully in
  the group, and as refused when a `ctx.refused` check on it held.
- `engines` is the most engines the group ever has alive at once. A device has
  one from its first command until `device.done()`, which you call after the
  device's last check. A group that starts one more than it declares fails.
- The first check that fails ends the group.

What `ctx` offers:

| Call | Use |
| --- | --- |
| `ctx.device(name)` | A new device, with its own home. |
| `ctx.accounts.make(device)` | A new account, signed in on that device. `{ light: true }` makes one without a username. |
| `ctx.accounts.signIn(device, account)` | Signs in by password, on a second device for instance. It waits while the login server does not yet know the address that made the account. |
| `ctx.accounts.nextPassword(account)` | A password to change to. The clean-up tries it and the old ones. |
| `ctx.accounts.gone(account)` | Says that the group deleted the account itself. Before the deletion, call `ctx.accounts.readKeys(device)`. |
| `ctx.accounts.freeName()` | A username nobody has. |
| `ctx.secrets.makeAnswer()` | A recovery answer, hidden in everything written. |
| `ctx.secrets.makePin()` | A PIN. It is hidden and searched for only as a `pin` field or after `pin=`, so never make it the `actual` or `expected` of a check. |
| `ctx.secrets.remember(kind, value)` | Hides a secret the suite cannot know by itself, such as a part cut out of an answer. |
| `ctx.sleep(ms)` | A wait that ends at once on Ctrl-C, which a plain timer does not. |
| `ctx.check`, `equal`, `succeeded`, `refused`, `poll` | The checks. Give `refused` the text the message must have too when the code is `INTERNAL_ERROR`, which any fault in the engine answers. `poll` looks again for up to 90 seconds, for a change made on another device: call `sync` or `wallet-sync` in its `look`. The core syncs by itself every 30 seconds, so only a few looks, set by `looks`, prove those commands, as in `groups/walletData.ts`. On a slow computer even two looks can outlast those 30 seconds, and one change then proves little: have several changes each arrive within them. `sync` does not show a wallet archived or restored elsewhere: see `listingReaches` in `groups/wallets.ts`. |
| `ctx.knownBug(url, symptom, checks)` | Checks that a filed product bug makes fail. It fails once they pass. |
| `ctx.proved(command)` | For a command that does not exit 0 when it works. |
| `device.ok(args)`, `read(args, cleaner)`, `run(args)` | A command that must succeed, the same with its answer cleaned, and one that may be refused. |
| `device.start(args)` | A command to act on while it runs. `deadlineMs: 0` is for one that never ends. |
| `device.prompt(args)` | A command whose secret has no variable, by the CLI's prompt. |
| `device.startEngine(flags)`, `stopEngine()`, `engineGone()` | An engine started directly, stopped, and waited for. |
| `device.killEngine()`, `freezeEngine()`, `thawEngine()` | SIGKILL, SIGSTOP and SIGCONT, to this device's engine alone. |
| `device.runFile()`, `runDirFile(name)`, `engineFiles()`, `enginePids()` | What the engine left on disk, and which engines run. |

Two rules:

- **A secret never goes in an argument.** It goes in `env`, under the name
  `src/cli/secretFlags.ts` gives it, and `run` refuses an argument that holds
  one. Key material also needs its flag, as `--import-text=@env`.
- **Make wallets only in a session from `create-account` or from a device's
  first sign-in.** A later sign-in on that device is offline, and starts from
  what the device has saved.

The commands that can move money are refused before any process starts; see
`MONEY_COMMANDS` in `device.ts`.
