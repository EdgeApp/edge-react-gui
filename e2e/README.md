# End-to-end tests

The tests in this directory drive the Edge app on real phones against a test
stack: a droplet running the login, sync and info servers with their own
databases, reached at `https://<service>.<pool name>.edgetest.co`. The runner
lives in edge-tester (`src/e2e/`). It leases the phones, installs the app's
`e2e` build variant, brings the stack up, restores the worlds a test declares,
and calls `runScenario` in `core/harness.ts`. This directory never leases,
installs or deploys anything.

| Directory | Holds |
| --- | --- |
| `tests/` | the specs, `<category>/<feature>/<behaviour>.e2e.ts` |
| `rigs/` | navigation shared by specs: `launchCleared`, `signInWithPassword`, `dismissModals`, `tapFirm` |
| `core/` | the harness, its context and checkpoints, world tooling, `validate` and the lint |
| `fixtures/worlds/` | one folder per world: `world.ts`, then `accounts.json` and `couch/<db>.jsonl` from `world build` |
| `stack/` | the control server, copied onto every stack (see below) |

## Writing a spec

A spec's default export is `defineSpec({ … })` (`core/e2eSpec.ts`):

- `id`: the file's path under `tests/` without `.e2e.ts`, such as `accounts/login/wallets`;
- `title`, `covers`, `minutes`;
- `surfaces`: `ios-app` and/or `android-app`, each with its device needs, a role and a class (`ios-phone`, `android-phone`). The runner picks devices by class, never by name;
- `apps`: `edge-ios`, `edge-android`;
- `worlds`: the worlds the runner restores before the scenario;
- `scenarios`: named functions of the context.

The context gives a scenario `ctx.device(role)`, `ctx.platform(role)`,
`ctx.app(kind or role)`, `ctx.account(role)` (from the world's `accounts.json`),
`ctx.stack.control`, and `ctx.checkpoint(id, { role, expect })`.

A checkpoint checks two layers, then saves a screenshot into the run directory:

1. **Invariants.** No error text is on screen, and the app is in front. On the first checkpoint, the stack's access log must also show a request from the app to the stack's login, info or sync host since the scenario began. A build that ignored the stack link fails there.
2. **Expect.** Every listed selector is visible.

The harness writes `result.json` whatever happens: `passed` (exit 0), `failed`
(1), `blocked` (2, a need the run could not meet) or `harness-error` (3).

`launchCleared` only kills and relaunches the app. The runner has already
cleared it and opened `edge://e2e/stack?name=<pool name>`, and clearing again
would erase the saved stack.

## The lint

`npm run -s e2e -- validate --strict` loads every spec, checks its shape and its
worlds, and rejects any file under `tests/` or `rigs/` that:

- imports `node:child_process`, `node:net`, `node:http(s)`, `node:os`, `node:fs`, `edge-core-js` or anything from `stack/`;
- reads `process.env`;
- holds a hostname, an IP, a port, a device id or serial, an app id or a home path.

Hosts, devices and app ids come from the runner through the context, never from a test.

## Worlds

A world is the CouchDB documents of its accounts plus `accounts.json`: their
usernames, passwords, PINs, login ids, sync repositories and wallets. All of
it is fixture data. The accounts exist only on test stacks, and no one funds
their wallets. A world never names a real person.

- `world.ts` declares the accounts and their wallets.
- `npm run -s e2e -- world build <world> --stack <handle>` creates them on a running stack with edge-core-js in Node, signing with the `harness` key of `fixtures/stack/apiKeys.json`. It then writes every document those accounts own, read back through the control server.
- `npm run -s e2e -- world verify <world> --stack <handle>` restores the world on a stack and signs in to each account, with its password and then its PIN.

The handle is the runner's stack file. Restoring is exact: everything the
world's accounts own is purged, including anything a scenario added, and the
committed documents go back at their committed revisions. An account with
`ipValidation: 'bypass'` skips IP validation. An `enforce` account meets the
IP challenge from a new phone, as a real account would.

## The control server

`stack/` is a zero-dependency package. Each stack runs it as
`node e2e/stack/server.js --config <file>`, using Node 24's type stripping.
Behind a bearer token it answers:

- `GET /health`: each unit's state and commit;
- `POST /world/restore`: from the stack's copy of a world, or inline `files`;
- `POST /couch/find`: a read-back query;
- `POST /login/api-keys` and `DELETE /login/api-keys/:apiKey`: register or remove a key with the login and info servers;
- `GET /server-log?unit=&since=`: a unit's log from a byte offset, `caddy` for the access log.

## Running

Tests run through edge-tester, from its `paul/e2eRunner` worktree:

```sh
yarn e2e run <this checkout>/e2e/tests/accounts/login/wallets.e2e.ts --scenario hello --surface ios-app
```

`--with <module>=<ref>`, which may be repeated, runs the test against any
module at any branch. Each module not named stays on the version this
checkout uses.

- a server branch (`--with edge-info-server=jon/myChange`) runs on the stack;
- a library or native module branch (`--with edge-core-js=jon/myChange`) is packed and built into the app's `e2e` build on Mason;
- a published version (`--with edge-core-js=2.56.0`) is pinned from npm.

The unit tests of this directory run with
`npm test -- --roots '<rootDir>/e2e'`.
