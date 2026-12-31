# The end-to-end suite

A test here holds three things only: the app navigation, as Mason device
commands on the devices it is handed; the scenario's declared needs; and its
expected results. Where it runs is not its business. The runner lives beside
it, in `runner/`. It imports a test file, procures what its spec declares (a
stack at `https://<service>.<pool name>.edgetest.co`, phones leased through
Mason, the app's `e2e` build), and calls `runScenario` in `core/harness.ts`
with what it got:

```sh
npm run -s e2e -- run e2e/tests/<category>/<feature>/<behaviour>.e2e.ts \
  [--scenario s] [--surface s] [--with <module>=<ref>]… [--app <kind>=<app id>]…
```

Its flags, exit codes, keys and goldens commands are in
[`runner/README.md`](runner/README.md). The runner runs the checkout it is in:
`npm run -s e2e -- <command>` hands `run`, `lane`, `lanes`, `stack`,
`build`, `builds`, `devices`, `goldens` and `secrets` to it, and also
`world capture` and the `world verify` of a
[secret world](#secret-worlds). Nothing outside `runner/` leases,
installs or deploys anything, and the rest of the command line is the
authoring commands:

```sh
npm run -s e2e -- list [--surface s] [--json]
npm run -s e2e -- needs <test file | spec id> --json   # the needs as the runner reads them
npm run -s e2e -- validate [--strict]
npm run -s e2e -- manifest                             # rewrites e2e/manifest.json
npm run -s e2e -- select --changed <file>… | --base <ref>
npm run -s e2e -- world build|verify <world> --stack <handle file>
npm run -s e2e -- world capture <world> --stack <id | handle file> --secret --accounts <file> [--as <name>]
```

| Path                            | Holds                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tests/`                        | the specs, `<category>/<feature>/<behaviour>.e2e.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `rigs/`                         | shared steps (`launch`, `component`, `login`, `modals`, `navigation`, `tap`, `textTyping`, `walletList`, `sideMenu`, `readHierarchy`, `lap`, `createWallet`, `walletMenu`, `walletTypes`, `peerWallets`, `seedAddresses`, `swap`, `edgeCli`, `permissions`, `notifications`, `priceAlert`, `cleanUp`, `edgePeer`, `twoFactor`, `readUntil`, `settings`, `relogin`, `newPhone`, `pollUntil`, `links`, `scan`, `receive`, `edgeLogin`, `securitySettings`, `recovery`, `duress`, `txDetails`, `waitGone`, `savedAccounts`, `credentials`, `cards`, `home`, `signUp`, `captcha`, `challengeModal`, `goldenMasks`) and fixed `prices` |
| `core/`                         | the spec, the harness, its context, checkpoints, goldens, media, world tooling, `validate`, the lint, `manifest`, `select`, lanes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `runner/`                       | the runner: stacks, builds and compositions, leases, goldens' stages, Mason and the testing secrets; `npm run test:runner` tests it, on macOS only (see its README)                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `fundPool/`                     | the service that alone moves the fund pool's money, under a daily and a monthly cap; `npm run test:runner` tests it with the runner, on macOS only: its ledger's lock is one of macOS's own                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `fixtures/`                     | `stack/apiKeys.json` (the app's key pair), `stack/fixedRates.json`, `stack/coinrank.json`, `stack/captcha.json`, and one folder per world under `worlds/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `goldens.json`, `goldens/edge/` | the goldens' folder and stage parents, and one pin per golden checkpoint                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `lanes.json`                    | the lanes, each with its scenarios in the order they run; see Lanes below                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `manifest.json`                 | every scenario's spec, surfaces, needs, world kind, funds mark, `covers` and its own minutes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `stack/`                        | the control server, copied onto every stack                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

## Writing a spec

`tests/<category>/<feature>/<behaviour>.e2e.ts` default-exports
`defineHarness({...})` from `core/e2eSpec.ts`:

- `id` (the file's path under `tests/`), `title`, `kind` (`e2e` or `integration`), and `covers`, the globs of the code it proves, which `select` reads.
- `surfaces`: for `ios-app` and `android-app`, the device roles. A role is `{ role, needs: { class, features? }, simulator: 'never' }`. `class` is one of `DEVICE_CLASSES`, never a device's name; a new class goes in `runner/classes.json` too, which the runner leases by. No feature exists yet. Every role is a physical phone: the runner never makes a simulator.
  - A surface's roles may need any class that runs it (`CLASS_SURFACE`): `ios-app` runs `ios-phone` (the iPhone 15) and `ios-phone-plus` (the larger iPhone 15 Plus); `android-app` runs `android-phone`. The runner leases a phone only of the exact class a role needs, so an `ios-phone` role never gets the Plus.
  - To ask for the larger phone, give the iOS surface's role `{ role: 'phone', needs: { class: 'ios-phone-plus' }, simulator: 'never' }`, as `tests/platform/devices/largePhone.e2e.ts` does. Its goldens are keyed by that class and the phone's model and size (`…-ios-phone-plus-iPhone15Plus-1290x2796-ios26`), so they are never compared with an iPhone 15's.
- `stack: 'isolated'`, a pool stack of the test's own.
- `stackOptions` (optional): what a scenario's stack needs beyond the default, `{ <scenario>: { push: 'deliver' } }`. That scenario's stack sends pushes through Firebase to the phone; every other scenario's stack captures them. Validation refuses an entry that names no scenario, or an unknown option or push mode. See the runner README's Delivering push.
- `world`: where the accounts come from. `fixture` is the worlds in `fixtures`, `fresh` is accounts made during the run, and `secret` is a world kept outside the repository. `fresh` and `secret` need `cli: true`.
- `funds: true` (optional): the scenarios spend real money from the fund pool, with `ctx.fund` and `ctx.lease`. It needs `cli: true`, and a world that is not `secret`. See Funds below.
- `fixtures`: the worlds the runner restores before the scenario; `apps`: `edge-ios` and `edge-android`, whose ids the caller passes; `secrets`: the third-party keys the test reads with `ctx.secret`, none today.
- `cli: true` (optional): the scenario drives this checkout's own CLI with `ctx.cli`. The runner builds it (`npm run build:cli`, `lib/edgeCli.js`) before it procures anything, so a CLI that does not build costs no app build, stack or lease. See The CLI below.
- `photos: true` (optional): the scenario adds images to the phone's photo library with `ctx.photoLibrary`. See Images in the photo library below.
- `showsKeys: true` (optional): the scenario shows a private key, a seed, a 2FA key, a recovery link or a backup code on its phone, so Mason saves no picture or hierarchy of a step that fails, and the runner stops the app before it lets the phone go. `ctx.oneRunSeed`, `ctx.oneRunPrivateKey` and `ctx.oneRunKey` need it.
- `minutes`: one figure for every scenario, or a map with each scenario's own, `{ <scenario>: 8 }`, which names every scenario.
- `scenarios`, named functions of the context.

Then add each scenario to its lane in `lanes.json` and run `manifest`.

A scenario takes an `EdgeE2eContext`: `ctx.device(role)`, the Mason device the
runner leased for the role; `ctx.platform(role)`; `ctx.app(kind or role)`;
`ctx.account(role)`, from the world's `accounts.json`; `ctx.freshAccount()` and
`ctx.newCredentials()`, for an account nobody has used ([below](#fresh-accounts));
`ctx.fund`, `ctx.lease`, `ctx.release` and `ctx.oneRunKey`, for real money
([below](#funds));
`ctx.oneRunSeed(walletType)`, for a seed nobody has used ([below](#one-run-seeds));
`ctx.oneRunPrivateKey(walletType)`, for a private key nobody has used
([below](#one-run-private-keys));
`ctx.standingKeys(walletType)`, for a wallet that already holds transactions
([below](#standing-keys)); `ctx.photoLibrary`, for an image the app picks
([below](#images-in-the-photo-library)); `ctx.stack.control`, the
stack's control routes; `ctx.secret(name)`, declared names only;
`ctx.composition`, the modules the app was built from (module → commit, or
`npm:<version>`; a module the run did not name may be absent);
`ctx.checkpoint`, `ctx.recordScreen` and `ctx.streamScreen`; `ctx.cli`, for a
spec that declares `cli: true`; and `ctx.runDir`, the only place a scenario
writes.

- Name a test for the behaviour it proves.
- A scenario sets up its own state and depends on no other scenario.
- Drive the app through the device's Mason commands. `ctx.device` has a method for every command the installed `@edge.app/mason-types` lists, with Mason's own fields, most often `tapOn`, `inputText`, `pressKey`, `swipe`, `scroll`, `scrollUntilVisible`, `assertVisible`, `assertNotVisible`, `waitForAnimationToEnd`, `openLink`, `launchApp` and `killApp`; `device.command(name, value)` sends one newer than those types. The reference is `engine/docs/daemon/commands.md` in the Mason repository (EdgeApp/mason). A command that takes no value is called with none: `device.hideKeyboard()`.
- A command's local files go to the phone's node and back: an input (`addMedia`'s `files`, `assertScreenshot`'s `path`) is uploaded, and an output (`takeScreenshot`'s `path`, `assertScreenshot`'s `captureOut`) is fetched. A relative path, of either kind, is under the run's directory, so name a file of the checkout by its full path (`join(__dirname, …)`). One file lands elsewhere: after a mismatch, `assertScreenshot` writes `<name>_diff.png` beside its reference `<name>.png`. `ctx.checkpoint` writes only in the run's directory, but a spec that calls `assertScreenshot` on a reference in the checkout finds that image in the checkout, and does not commit it.
- Launch with `launchCleared` (`rigs/launch.ts`), never `clearState`. The runner has cleared the app and pointed it at the stack with `edge://e2e/stack?name=<pool name>`, and clearing again would erase the saved stack. There are two exceptions. A scenario that checks the app off a stack does it as its last step: `launchOffStack` (`rigs/launch.ts`) clears the app and launches it on no stack, trying the launch again while an iPhone's reinstall is still in progress. A scenario that needs a second phone of the account uses `signInOnNewPhone` (`rigs/newPhone.ts`), which clears the app, saves the stack in it again and signs in, so that what the app then shows came from the sync server.
- A scenario that needs the phone's own camera prompt launches with `launchCameraUnasked` (`rigs/permissions.ts`) instead, which names the camera as unset on both platforms: `launchApp` with no `permissions` grants every permission on Android, and on a physical iPhone makes Mason accept system prompts by itself. `launchContactsUnasked` does the same for the contacts prompt.
- Select by visible text first. An id is safe only when it is the app's own `testID` and the device's hierarchy shows it: a library's testID (edge-login-ui-rn's, say) may not reach the native view on an iPhone, so `tapOneOf` (`rigs/tap.ts`) tries the text and then the id. A form field is the other way round: tap its input's id (`usernameFormField.textInput`) only, never its label, since on an iPhone a tap on the field's label does not move focus and the text would go into another field. When a screen has nothing that holds still, ask for a `testID` in the app.
- A signed-in account lands on Home: open the wallet list with `openAssets`. Go back with `goBack` (`rigs/navigation.ts`), never `back` alone: an iPhone's driver has no back, so it taps the header's chevron there.

## Component tests

A component test types into, taps and reads one component by itself, on a real
phone. It uses the same `e2e` build and stack as any other test, launched with
`edge://e2e/component?name=<name>`: the app then shows only that component's
fixture and never mounts the core, the login screen or an account. Builds
without `ENABLE_E2E_STACKS` treat the link as unknown.

- Start with `launchComponent(ctx, '<name>', role)` (`rigs/component.ts`). It closes the app, opens the link, waits for the title `Component test: <name>`, and checks that this launch reached the stack. The app reads the link only as it launches; one opened while it runs asks to close it first. The next launch without the link is the normal app.
- To add a fixture, write `src/testing/fixtures/<Name>Fixture.tsx` with the component as its default export, and add its line to `componentFixtures` in `src/testing/fixtures/index.ts`. A name that is not there is refused.
- A fixture's texts are plain English, not in the app's string tables, since no user can reach it. None contains the word "Error", which a checkpoint takes for a failure. Give each control a `testID`.
- The spec goes in `tests/components/`, with `kind: 'integration'`, `world: 'fixture'` and no `fixtures`, since there is no account to sign in.
- `scrollUntilVisible` can stop moving a list of text fields on Android. Walk down such a fixture with `showEverySection(ctx, titles, role)`, which drags by the section titles, clear of the fields and of the home gesture at the bottom edge.
- `text-inputs` holds the app's and the login UI's text fields. Each section shows the text the app holds as `[<text>]` above its field, and `waitForFieldText` waits until the two agree.
- To check that a field loses no letter, type with `makeTyping` (`rigs/textTyping.ts`), as `tests/components/textInputs/typing.e2e.ts` does. On Android it types by key events (`keyPress: true`), since Mason otherwise sets the whole text in one change. It also reads `inputText`'s answer: Mason types a text again when the whole field reads shorter than it, and says so only there. That can only tell for a text typed into an empty field. Letters added to a text, in the middle or at its end, are judged by the settled text alone, so one that went missing and came back is not seen. A lost text is counted, never typed again.

## Lanes

A lane is an ordered list of scenarios that runs on one stack and one leased
phone, with the app installed once. Every scenario is in exactly one lane of
`lanes.json`. A lane has:

- `id` (`LANE<n>`, a new lane's being the next free number, never one used before) and `name`;
- `world` and `push` (`capture` or `deliver`), which every one of its scenarios shares;
- `funds`, true when one of them spends from the fund pool;
- `iosClass` (optional), the class of iPhone it runs on; `ios-phone` without it;
- `with` (optional), module → ref, what the lane's app and stack are built with, as `--with` gives for one run;
- `scenarios`, one `<spec id>#<scenario>` per line, in the order they run. A lane no test is written for yet has none.

`validate` refuses a `lanes.json` it cannot read, a field of the wrong shape,
and a lane that breaks a rule:

- every scenario exists and is in exactly one lane, listed once, and lane ids and names are unique;
- every scenario's `world` is the lane's, and so is its push mode (`stackOptions`, `capture` without one);
- the scenarios' own minutes add up to at most 30;
- `funds` is true exactly when a scenario declares it; an empty lane keeps its mark;
- the iOS class its scenarios' roles need is the lane's.

The rules run once every spec is valid. `list`, `needs` and `manifest` do not
check them, so a spec can be written before it has a lane.

`select` prints each scenario a change touches with its lane, such as
`platform/stack/servers#prices  platform-rates (LANE5)`, or `(no lane)`.

`npm run -s e2e -- lane run <lane> --surface <s>` runs a lane, and
`lanes run --lanes <lane>,… --surface <s>` several at once: see the runner
README's [A lane](runner/README.md#a-lane).

## The CLI

`ctx.cli(args, { env })` runs the CLI built from this checkout, never one
installed elsewhere, against the scenario's own stack, and answers `{ code,
stdout, stderr, killed?, json? }`: `json` is stdout parsed when it is a JSON
object or array, `killed` is set when the runner ended the call at its
five-minute limit, and a nonzero exit is answered, not thrown. Calls run one at
a time. `rigs/edgeCli.ts` has `cliOk` (a call that must succeed and answer JSON
of the shape its cleaner names; a nonzero exit fails the scenario, since the
CLI is the product's code, but a killed call, a usage error, exit 2, and a
request that got no answer, exit 6, are harness errors; an engine that did not
boot, exit 7, or that closed the connection mid-call or never answered within
the runner's `--timeout=270` is the product's),
`cliRequirePlugins(ctx, pluginIds)` (a harness error when one of the plugins is
not on, naming the checkout's `config.json`, or the CLI's disabled plugins and
the app's plugin table for one `config.json` cannot turn on), `cliSignIn(ctx,
account)`, `cliWalletNames`, `cliWaitForWalletName` (until a change made on a
phone reaches the CLI, for up to `PEER_SYNC_MS`), `cliWalletChanges(ctx)` (the
wallets the CLI creates, renames and archives, which a signed-in phone shows
within `PHONE_SYNC_MS`), `cliEnable2fa` (answers the backup code),
`cliWaitForVoucher`, `cliApproveVoucher` and `cliRejectVoucher` (the login a
phone's Approve Login screen shows a Lock ID for, which `readLockId` of
`rigs/login.ts` reads, and after a rejection `waitForNewLockId`),
`cliLogout`, `cliAccountInfo` (who the session is, and whether an Edge login
reached it), `cliSessionCount` (the sessions the engine holds),
`cliRequestEdgeLogin` (a pending Edge login and the link a phone opens with
`openAppLink` of `rigs/links.ts`, which `grantEdgeLogin` and `denyEdgeLogin`
of `rigs/edgeLogin.ts` answer), `cliWaitForEdgeLogin` (until a grant signs
the CLI in to the phone's account), `cliEdgeLoginHeld` (a denied login stays
pending with no session for `EDGE_LOGIN_HOLD_MS`), `cliCancelEdgeLogin`,
`cliRecoveryKey` (the recovery key once questions set on a phone reach the
CLI, for the link `recoveryLinkOf` spells, which `rigs/recovery.ts` answers on
a phone signed out by `logOutToPin` of `rigs/securitySettings.ts`),
`cliSignInRefused` (a password sign-in that must fail with a given code),
`cliWaitForDuressLogin` (until a duress PIN set on a phone reaches the CLI),
`cliSignInWithPin` (a PIN sign-in, which opens the duress account for
its duress PIN), `cliReceiveAddress` (a wallet's first address, for the
payment links `core/appLinks.ts` spells), and, for a wallet's transactions,
`cliWaitForTransactions` (until the wallet knows of a count, for up to
`PEER_SYNC_MS`), `cliNewestTxid`, `cliSaveTxMetadata` (payee, category and
notes as one JSON field), `cliWalletSync` (pushes and pulls the wallet's
store before it answers) and `cliTxNotesByNewLogins` (reads a transaction by
its txid after each of repeated new logins, until it has the notes a phone
wrote, for up to `PEER_RELOGIN_MS`), none of which prints an answer. A failed
call on the wallet (`get-num-transactions`, `get-transactions`,
`save-tx-metadata`, `wallet-sync`) names only the command, its exit code and
the CLI's error code; a new login of `cliTxNotesByNewLogins` that fails at
its logout, sign-in or wallet load quotes what that call said;
`rigs/txDetails.ts` opens a wallet's transactions on the phone, waits for a
row by its payee, and reads and edits the details scene's notes.
`tests/sync/crossDevice/standingKeys.e2e.ts` uses both to prove that
transaction metadata syncs across a new login: each side signs in again
before it looks for the other's edit, since live updates within a session do
not work (https://github.com/EdgeApp/edge-core-js/issues/759).
`tests/platform/devices/tour.e2e.ts` signs the CLI in to the world's account,
after its first checkpoint, and checks it lists the wallets the app shows.

- The first argument must be the command. The runner sets `--stack <the run's stack>`, `-d <a data directory of the scenario's own>` and `--timeout=270` on every call, and every global flag goes before the command, so none can be passed (`--stack`, `-t`, `--fake`, `-d`, `-a`, `-k`, `-c`, `--session`, …).
- A password, PIN or key goes in an `EDGE_CLI_*` variable (`EDGE_CLI_PASSWORD`, and `EDGE_CLI_NEW_PASSWORD` and `EDGE_CLI_NEW_PIN` for `create-account`), never in the arguments. `ctx.cli` refuses every secret flag the CLI's own table (`src/cli/secretFlags.ts`) names, `-p` (as `-p=…` too) and `--session`; refuses `--api-key` (`-k`), whose value nothing remembers and which is the runner's to choose (every session signs with the stack's `cli` key); refuses, without quoting it, every single-dash argument after the command, which the CLI takes none of and would echo, and every flag with a capital letter, which the CLI takes none of and whose value the lowercase secret checks would let onto the logged command line; takes key material only as `@env`, on the commands the CLI's `KEY_MATERIAL_ENV` reads it on (`--spend-info` is key material on `sweep-private-keys` and an ordinary spend on `spend`); refuses `--out`, which writes outside the run directory, and the commands that print keys or the PIN (`all-keys`, `get-raw-private-key`, `get-display-private-key`, `get-login-key`, `otp-key`, `get-wallet-info`, `get-pin`, `admin-repo-get`; not `enable-otp`, since a scenario needs the backup code it answers, which the runner hides), and those that take a repo's sync key on their command line (`admin-repo-get`, `admin-repo-list`, `admin-repo-set`, `admin-repo-delete`, `admin-sync-repo`). Only `EDGE_CLI_*` variables pass, and none of the runner's own environment but `PATH` reaches the CLI.
- Its key is the stack's own `cli` pair, which `stack up` makes for that stack alone and keeps in its handle, and which the runner writes where `--stack` reads a stack's pairs (`~/.edge-cli/stacks/<name>.json` in the session's home). A stack brought up before stacks made their own pairs has none, and a `cli: true` run on it blocks. Its plugins are the ones this checkout's `config.json` turns on (`corePlugins`, `swapPlugins`, `BETA_FEATURES`), not the build's, which come from Mason's secret file. A stack's info server serves every key an empty layer, so the CLI has only the plugins that need no keys beyond those, and core hides a wallet whose plugin is off: a `cli: true` run whose checkout has no `config.json`, or no `corePlugins` in it, stops in its `cli` phase as a harness error, and a scenario that needs particular plugins checks them with `cliRequirePlugins` (the tour asks for bitcoin and ethereum), a harness error when one is off.
- The CLI's requests never count as the app reaching the stack: the first checkpoint's check that the app sent a request to the stack's login, info or sync host leaves out every request whose user agent is Node's (the CLI engine's, which keeps syncing a signed-in account in the background, and the harness's own). So a scenario may seed state with the CLI before it launches the app, or call it between launch and the first checkpoint.
- Its engine runs under a short private home, and the runner stops it after the scenario, whatever the scenario's end, keeping its logs in `<runDir>/cli-engine-logs/`. Every call is written to `<runDir>/cli.log`, its variables named and not shown, with every secret the runner knows, each value of 8 or more characters the call passed, each sessionId, each `…Key` field, `otpResetToken` and `pin` hidden. A key of 8 or more characters that the CLI answers in such a field (`enable-otp`'s `otpKey`, say) is hidden in every other file and line the runner writes too, so a step that fails while typing it does not show it; a screenshot still would. `account-info`'s `recoveryKey`, which `cliRecoveryKey` reads, is such a field, so the recovery link a scenario opens with it is hidden too, though Mason's own command log and screen recording still see the link `openLink` sends, as they see a typed key; a link is spelled only in `core/appLinks.ts`, since specs and rigs may not spell one.

## Fresh accounts

`ctx.freshAccount()` makes an account nobody has used before, with random
credentials, on the scenario's stack, and leaves the scenario's CLI signed in
to it. The spec declares `cli: true`. It answers `{ username, password, pin,
loginId, sessionId }`, `loginId` in base64 as the login server stores it. Its
options are:

- `ipValidation`: `bypass`, the default, lets the account's password in from any new device; `enforce` has its next password login from a new device challenged;
- `shared: true`: in a lane, takes the account its scenarios share, or makes it. The lane drops it after a scenario that does not pass, and outside a lane each call makes one. Only a scenario that leaves the account as it found it may share it. A shared account is never `enforce`, since the next scenario's sign-in would be challenged.

`ctx.newCredentials()` draws a username, password and PIN for an account the
app itself creates. The call uses no CLI, but a spec whose accounts are made
during the run is `world: 'fresh'`, which declares `cli: true` all the same.
Passwords and PINs live in the runner's memory only. The password is hidden in
every file and line the runner writes; a PIN is too short for that, so never
log one. A fresh account's username is no secret, and `cli.log` shows it.

A `bypass` account restarts the login server, as a CAPTCHA mode does, and an
`enforce` one does not. So a scenario makes its accounts before it drives the
app, in this order:

1. its `bypass` accounts;
2. its `enforce` account;
3. any CAPTCHA mode, after every account: each mode but `off` challenges the sign-up that makes one, which then fails with `CHALLENGE_REQUIRED`. With an `enforce` account, call `cliLogout` before `captcha(mode)` and `cliSignIn` after it, as for any other restart (below).

Calls made at once run one after the other, in the order they were made. Any
failure to make an account is a harness error.

**What `enforce` promises.** The next password login from a new device is
challenged, from any IP, the runner's included, for as long as the peer (the
scenario's CLI, signed in to the account) only stays signed in. One limit is
the IP's and not the account's: each login refused this way stays in the
access log as a failure, and after three such accounts with no success from
that IP in six hours, the next is asked for a CAPTCHA first (the per-IP rules
under `POST /login/captcha` in [The control server](#the-control-server)).

The promise ends when the peer logs in fully again: that adds a success for
the peer's IP, and a phone that shares the IP is then let in. Each of these
does it:

- **A pending voucher.** The first challenged login makes one, and the peer's next sync, within about 30 s, is a full login. So only the first attempt is certain to be challenged: check the challenge on that attempt, and do not expect a second one to be refused while it waits for approval.
- **A change to the login or its keys**: a new wallet, or a new password, PIN, 2FA, recovery or username. The request that makes the change is itself logged as a success.
- **An approval or rejection of a voucher**, which is logged the same way. So a phone that signs in after an approval does not prove the approval. Turn 2FA on first (`cliEnable2fa`, as `accounts/login/approval#cliApproves` does): the server then lets in only a code or an approved voucher.
- **Another online login of the peer**: `login-with-pin`, or any command that signs in from the server.
- **The end of the peer's engine**, which holds the token that keeps its syncs from being logins: `engine-stop`, a crash, or five minutes with no account signed in, after which the engine stops itself. The next sign-in starts an engine with no token, and its first sync is a full login.
- **A `/v2/sync` that gets no answer**, above all because the login server restarts: a CAPTCHA mode, an API key or a `bypass` account after this one. A scenario that must restart it calls `cliLogout` first and `cliSignIn` after, within five minutes: nothing syncs in between, and the same engine still holds the token. A lost connection does the same and cannot be ruled out.

To see whether the peer logged in fully, read the `type` of the login's rows
in the stack's access log (the `login-accesses-…` databases), with `fields`.
The CLI's engine log cannot show it.

## One-run seeds

`ctx.oneRunSeed(walletType)` answers a seed nobody has used before, for a
scenario that types one into the app: a Bitcoin wallet's (`wallet:bitcoin`) is
a 24-word BIP39 phrase. The spec declares `cli: true` and `showsKeys: true`,
and a call without either is a harness error. It awaits every
`ctx.freshAccount()` before it asks for a seed. Never run the two at once: both
use the CLI's one saved session, and only accounts wait for each other. The
runner has the scenario's CLI make a wallet named "One-run seed" in the account
it is signed in to, and reads that wallet's seed outside `ctx.cli`, which
refuses every command that prints a key. The wallet stays in the account, so
the phone lists it too.

- **Never fund it.** Nothing sweeps the wallet, and its keys go with the stack.
- **Keep it out of pictures.** The runner hides the seed in every file and line it writes, but not in a screenshot, a hierarchy Mason saves or a recording. Take no checkpoint and record nothing while the seed is on the screen. With `showsKeys: true`, Mason saves nothing of a step that fails.
- **The run's files are searched for it,** as for a [one-run private key](#one-run-private-keys), with the same `one-run keys:` line.
- **One line only.** A wallet type whose key text holds more than the seed is refused, as Ethereum's (its private key) and Zcash's (its birthday height) are. Take the seed from a Bitcoin wallet and import it into those.

Any failure is a harness error that starts `One-run seed:` and names the CLI
command, never what it answered.

## One-run private keys

`ctx.oneRunPrivateKey(walletType)` answers a private key nobody has used
before, for a scenario that types one into the app: `{ key, importsInto,
isAddress }`. `key` is the text as a user would type it, `importsInto` lists
the wallet types that take it, and `isAddress(walletType, address)` tells
whether an address is the one a wallet of that type has with it. The spec
declares `cli: true` and `showsKeys: true`.

| Asked for         | The key                        | Imports into                                                                 |
| ----------------- | ------------------------------ | ---------------------------------------------------------------------------- |
| `wallet:ethereum` | `0x` and 64 hexadecimal digits | Ethereum, Base, Avalanche, BNB Smart Chain, Hedera, Sui, Polkadot, Liberland |
| `wallet:solana`   | 128 hexadecimal digits         | Solana                                                                       |
| `wallet:stellar`  | `S…`                           | Stellar                                                                      |
| `wallet:fio`      | a WIF key, `5…`                | FIO                                                                          |
| `wallet:ripple`   | a family seed, `s…`            | XRP                                                                          |

The runner makes the key in a throwaway account, with a CLI session of its
own, so it may run beside anything the scenario does, a sign-in of the phone
too. XRP's is the exception: an XRP wallet of Edge's own has a phrase and no
key, so the runner makes a family seed from random bytes. All keys of a
scenario use one such account, which is gone with its session. The runner
imports each key into all its types there first, which proves that the plugins
take it and gives the addresses to compare.

- **Never fund it, and never make an image of it.** Nothing sweeps its wallets.
- **Keep it out of pictures.** As with a [seed](#one-run-seeds), take no checkpoint and record nothing while it is on the screen. A checkpoint on a screen with one of its addresses takes `screenshot: false`; `checkReceive` (`rigs/receive.ts`) checks a Receive scene without one.
- **Mason keeps none either.** By default it saves a picture and a hierarchy of every step that fails, a tap that a rig then tries again included, on the computer the phone is attached to, where the search below never looks. `showsKeys: true` turns that off, and has Mason delete its report of the session. The next holder's attach may capture again, so the runner stops the app first; a phone whose app does not stop makes the run a harness error that names it.
- **`cli.log` keeps no answer** from the first call on, as with a [standing key](#standing-keys).
- **The run's files are searched for it.** At its end a run, or a lane over all its scenarios, looks for each key and its phrase in every file it wrote, and prints `one-run keys: scanned <n> files, <m> hits`. A hit is a harness error that names the files, never the key. So is a file that cannot be read, or a link, which is not followed, and the others are searched all the same.

Bitcoin and its like, Cosmos chains, Algorand, Cardano, Filecoin, Tezos and
Toncoin import only a phrase. Tron is left out although the app offers it: the
check in its `importPrivateKey` (edge-currency-accountbased, `TronTools`)
refuses every valid hexadecimal key. Any failure is a harness error that starts
`One-run private key:` and names the CLI command, never what it answered.

## Funds

A spec with `funds: true` gets real coins from the
[fund pool](fundPool/README.md). It declares `cli: true`, and `showsKeys: true`
for `ctx.oneRunKey`. An amount is a whole number as text, in the currency's
smallest unit.

| Call                              | What it does                                                                                                                                                                                                                                                                                          |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ctx.fund(currency, amount, to?)` | pays the scenario's own wallet of that chain, which the first call makes; or `to`, `{ walletId }` for another wallet of the account, or a key of `ctx.oneRunKey`. Answers `{ walletId, address, txid }`                                                                                               |
| `ctx.lease(chain, topUp?)`        | borrows a wallet of the pool's for an hour, with money and a history, imports it into the account, and waits until the peer has synced it. After five minutes of that the run is blocked. `topUp` is `{ currency, nativeAmount }`. Answers `{ walletId, address }`. XRP, Stellar and Algorand only so |
| `ctx.release()`                   | gives every leased wallet back, and waits until it is home. The runner does it as the scenario ends in any case                                                                                                                                                                                       |
| `ctx.oneRunKey(currency)`         | answers `{ wif, address, swept }`, a Litecoin key that nobody has used, for a phone to sweep. It takes one payment                                                                                                                                                                                    |

The names of the currencies are in `runner/currencies.ts`. One that the pool does
not hold blocks the run.

**The keys come first.** Before each payment and each lease, the runner puts the
key of every active wallet of the account in a private bucket, and reads it back
([Escrow](runner/README.md#escrow)). That is every wallet of a type that the pool
holds, and of no other.

**What a spec must do:**

- **Await `ctx.freshAccount()` first**, without `shared: true`. The first of
  these calls fixes the account. `ctx.cli` then refuses `logout`,
  `engine-stop` and `delete-remote-account`, since the runner reads the wallets
  in that session at the end.
- **Pay and swap only into wallets of the pool's types** (`runner/currencies.ts`),
  since the key of any other is not in the bucket while the scenario runs. One
  that gets money, or that a swap pays, is a harness error.
- **Make each wallet that can take money before the last `ctx.fund` or
  `ctx.lease`**, wait until the peer shows it, and keep it active until the
  scenario ends. Make a swap's destination first, and never let the swap make
  it. A wallet that the phone made reaches the peer within about a minute. One
  that got money without its key in the bucket is a harness error.
- **Wait for the coins yourself.** `ctx.fund` answers once the pool has paid, and
  not once the payment has arrived. Poll the peer or the phone, up to a limit of
  your own that fits the chain's blocks:

  ```ts
  const { walletId = '' } = await ctx.fund('litecoin', '200000')
  await cliWaitForTransactions(ctx, walletId, 1, undefined, 10 * 60_000)
  ```

- **Await each `ctx.fund` and `ctx.lease`.** One that has no answer as the scenario
  ends is a harness error, also when it is the scenario's first, and the runner
  asks for it no more. When a stray error or a signal ends the scenario, its code
  can pay and borrow nothing more either.
- **See each transaction that the phone sends at the peer before the scenario
  ends.** Poll `get-transactions` of the sending wallet until it lists the `txid`.
  The runner reads the wallets once, and what the peer does not show by then, a
  swap above all, holds no key: its payout could reach a wallet whose key is
  gone. The runner does compare what the pool paid to a wallet with what came home
  and what was seen to leave, and holds the keys when more than a hundredth is
  missing. But it compares only the currencies that the pool itself paid to that
  wallet, not what only a swap or another wallet brought in. When you can,
  wait until a block has it too: one that is in none holds the keys, as below.
- **Call `swept(walletId, txid)`** once the phone has swept a one-run key, with that
  sweep's own `txid`. It waits until the wallet shows that transaction in a
  block, and refuses one that is another key's or that brings as much as the key
  was paid, or more. Without it, the runner can tell the sweep only when nothing
  else could have come in and the amount and its fee are all that the key was
  paid, and a person may have to look the key up. Sweep into a wallet of the
  account's own, never into a leased one.
- **Never use `ctx.standingKeys` in the same scenario.** Each refuses the other.

**What explains a transaction.** As the scenario ends, the runner reads what each
wallet sent and swapped, for the pool's ledger. A transaction is explained when
it is a swap whose payout arrived, an approval of a token, a send whose amount
came in at another wallet of the account, or a send that the phone saved as one
to such a wallet. It also has to be in a block, since a chain can still drop it
until then. Any other may be a swap whose payout is still on its way, so it holds
the keys of all the scenario's wallets for 72 hours: a send to an address outside
the account, a send through a swap partner, a stake, a gift card. So does a paid
wallet from which less came home, or was seen to leave, than it got.
A leased wallet had other holders. What it had before, the runner notes before
the spec gets it, and a transaction dated during the lease counts as the
scenario's. One dated up to two hours before the lease began, or up to two hours
after it ended, may be another holder's: it holds the keys too, and is in no
entry.
What is in the wallets comes home at once in any case, and only the keys wait.
The scenario passes all the same, and `escrow sweep` finishes its folder later.

What the phone saved of a transaction reaches the peer 30 to 60 seconds later, and
a signed-in session never reads it
([edge-core-js #759: changed transaction files are not read again](https://github.com/EdgeApp/edge-core-js/issues/759)).
So the runner signs in anew, for two minutes at most. When the file does not come,
or a wallet is slow to sync again, a swap is entered as a send, and the scenario
passes all the same. The output says which transaction it is, and that its spread
is missing.

**When a wallet cannot be read**, a passed scenario is a `harness-error`:
`funds: not all wallets were read (…)`. One that the peer has not synced within
two minutes counts as such. A scenario is one as well when the first session
could not go through the list of the account's wallets, and when a wallet that
only a new sign-in lists could not be read or looked at, or a look by the last
new sign-in failed to its end. So it is when the key of a wallet that came late
could not be put in the escrow. That is tried again for two minutes after the
last look, and nothing else waits for it. The wallets are read
once the scenario's own code is over. Code that a stray error ended gets three
minutes for that, and when it still runs then, its wallets count as not read.

**`costUsd`** in `result.json` is what the scenario's funds cost, as far as it was
known when the command ended: fees, and what its swaps lost. It leaves out what a
later `escrow sweep` or the pool's own return of a lease costs, and what the
output names as missing. All that the pool entered is in its ledger.

## Standing keys

`ctx.standingKeys(walletType)` puts a wallet that already holds real
transactions into the scenario's account, for a scenario that needs history
nobody has to make: a transaction list, metadata on a transaction. It answers
`{ walletId, name, transactions }`: the wallet's id, its name ("Standing
keys", as the app lists it) and how many transactions it held when its key was
stored. It never answers the key.

The keys are stored once, private, in the testing Space under
`standing-keys/`, with an `index.json` that lists them by wallet type; they
come from the Maestro suite's tester accounts. The runner reads the type's
first key, has the scenario's CLI import it as it is (so the wallet keeps its
own format and derivation), waits for the wallet to load and names it. A type
with no stored key, or a key that is not right, is `blocked`; a CLI failure is
a harness error that starts `Standing keys:` and names the command, never what
it answered.

- **After `ctx.freshAccount`.** The spec declares `cli: true`, and awaits `ctx.freshAccount()` first: the key goes into the account the CLI is signed in to.
- **Nothing is sent from it.** Every run that asks for the type shares the wallet. From the call on, `ctx.cli` refuses every command that spends (`SPEND_COMMANDS` in `core/cliCalls.ts`), and the [lint](#the-lint) refuses the spec, under `standing-spend` and `standing-keys`, a rig that sends or a command that spends or gives away keys, as it does a spec on a secret world.
- **Nothing in the run directory names its transactions or addresses.** From the call on, `cli.log` holds each command and exit code but no answer, writes the value of every flag that names a transaction or an address (`WITHHELD_FLAGS` in `runner/edgeCli.ts`: `--txid`, `--search-string`, `--address`, `--uri`, …) as `<withheld>`, and no CLI engine log is kept: the wallet's transactions hold its addresses and the other side's, which nothing hides. A screenshot is not hidden either: a checkpoint on a screen that shows a transaction id or an address, such as the lower half of the transaction details scene or a receive screen, takes `screenshot: false`, which runs every other layer from the hierarchy and saves no image (it takes no `golden` or AI check, which need one). The hierarchy is not hidden either: the rigs and the `expect` layer read the whole details scene, the real Transaction ID and address texts included, and Mason keeps the hierarchy reads it saves, as it does for a [seed nobody has used](#one-run-seeds). The run directory stays private test output all the same.
- **What S21's screenshots frame.** `sync/crossDevice/standingKeys#txMetadata` saves `signed-in` (the wallet list), `synced` and `peer-edit` (the transaction list: payees, categories, amounts, dates). `details` and `phone-edit`, on the details scene, take no screenshot: a tall phone can show its Transaction ID and address tiles without a drag, and `phone-edit` is taken once the scene is dragged to the Notes tile, beside them. No S21 checkpoint has a golden. A scan of a run directory for txids and addresses reads its text files (`cli.log`, `result.json`); it cannot read a screenshot, which is why none may frame them.

## Images in the photo library

`ctx.photoLibrary.add(name, text)` makes a QR image of `text` and adds it to
the phone's photo library, for a scenario in which the app picks a picture.
`addAll({ <name>: <text>, … })` adds several at once, which is faster than one
by one. With `null` for the text, the image is a plain one that holds no code.
Each answers `{ name, mark }`, and `scanPhoto` (`rigs/scan.ts`) taps the
scanner's Album and picks the image by its mark. `scanPhotoWithoutCode` does
the same for a plain image, and looks for the scanner's toast. Android's picker
is closed and opened once more when it does not show the image, which the log
says. The spec declares `photos: true`.

The phones are shared, and their libraries hold other people's pictures:

- **The mark is a date.** Each image is dated in a minute of its own, decades ahead, so a picker shows it first and its label is nobody else's.
- **At most eleven in a run.** The picker's swipes and the time for the removal are measured for that many; `add` refuses more, before it sends any.
- **The runner removes the images, and only those,** when the scenario ends, throws or is interrupted, and checks that they are gone. An iPhone keeps them in Recently Deleted for up to 30 days, which the runner leaves alone. `photos.json` in the run directory gives each one's state. One that is left makes the run a harness error that names it, after the scenario's own reason, and says why: `not found`, or `not deleted`.
- **No step has a limit over 15 seconds.** The removal waits for the call the scenario has in flight, so the harness sends a longer `assertVisible` or `assertNotVisible` in steps of 15 seconds, gives a `scrollUntilVisible` or an `extendedWaitUntil` without a `timeout` 15 seconds, and refuses a longer `timeout` on any other command. Mason ends a scroll that is under way first.
- **No capture of a picker.** Mason saves no screenshot or hierarchy of a failed step in such a scenario. Take no checkpoint, recording or hierarchy while the picker is open, and let no error quote what is on it: use `scanPhoto`.
- **Nothing outside the app is read.** With `photos: true`, a hierarchy, a screenshot (a checkpoint's too) or a recording is sent only with the app in front. With another app, the home screen or a system prompt there, it waits 15 seconds and then fails the scenario. Adding an image and opening the picker need the app in front too. The runner's removal does not: it runs whatever is in front, and reads single labels only.
- **An image of a key is a secret.** The images stay out of the run directory. `add` refuses a text that holds anything the runner hides, such as a one-run seed or a password, with a harness error.

## The lint

`validate` loads every spec and checks its shape and the [lanes](#lanes): a role without
`simulator: 'never'`, a class outside `DEVICE_CLASSES`, a duplicate role, a role
whose class does not fit its surface, and a fixture that does not exist are
each a problem. `validate --strict` also holds every `.ts`, `.tsx`, `.js`,
`.jsx`, `.mjs`, `.cjs`, `.mts` and `.cts` file under `tests/` and `rigs/` to
the no-infra rule. It
rejects:

- an import (a type-only one included), with or without `node:`, of `child_process`, `net`, `http`, `https`, `http2`, `tls`, `dns`, `dgram`, `worker_threads`, `os`, `fs` or `process`, or of `edge-core-js`, anything from `stack/` or `runner/`, or the Node-only `core/worlds`, `core/edgeNode` and `cli`;
- any read of `process.env`, through optional chaining, an alias or the global object;
- a hostname or IP outside a selector's visible text, a port, a device id or serial shape, an app id or a home path;
- a `compare: 'ai'` without a `prompt`, and a golden `maxDifferingPercent` above 0.1 without a `reason` or above 1;
- a golden pin that names no golden checkpoint of any spec: a key in an old form (`…-<device class>-<os><major>`, whose message says how to rename the pin, or `…-<device class>`) or with an OS its class does not run, an unknown spec, scenario or checkpoint, a class none of the spec's roles need, or a checkpoint with no `golden`.

It also keeps a spec whose fixtures are [secret worlds](#secret-worlds) from
spending their money, under the rule `secret-spend`. In the spec, and in every
rig and helper it reaches by imports, it refuses:

- an import of a rig whose file or folder name starts with `swap`, `send`, `stake` or `sweep`. So **name a rig that sends a transaction with one of these four**; that is how the lint knows it;
- the name of a CLI command that spends, as a string anywhere: `spend`, `spend-max`, `approve-swap-quote`, `broadcast-tx` and `split`, which broadcast, and `sweep-private-keys` and `accelerate`, which build a transaction that has no use but to be sent. A new command of either kind joins `SPEND_COMMANDS` in `core/cliCalls.ts`, which `ctx.cli` also reads once a scenario takes a [standing key](#standing-keys).

Under the rule `secret-keys`, it refuses the same way the name of a CLI command that gives away a key: `get-display-private-key`, `get-raw-private-key`, `all-keys`, `get-wallet-info`, `get-login-key`, `otp-key`, `get-pin` and `admin-repo-get`, which answer keys or the PIN (and which `ctx.cli` refuses every scenario at run time, as `KEY_EXPORT_COMMANDS` in `core/cliCalls.ts`), and `approve-login-request`, which hands the account's keys to the app that asked. A new one joins `KEY_COMMANDS` in `core/lint.ts`, or `KEY_EXPORT_COMMANDS` when every scenario must be refused it.

A spec that takes a [standing key](#standing-keys) is held to the same walk
under the rules `standing-spend` and `standing-keys`, whatever its world. It
takes one when it, or any rig or helper it reaches, names `standingKeys`: a
property read (`ctx.standingKeys(…)`), a destructured binding, a parameter or
any other name (`{ standingKeys }`), or an element read
(`ctx['standingKeys']`).

These rules also run on their own when `run`, or a lane, loads such a spec for a scenario: a violation blocks the scenario before it starts (in a `run`, before anything is built, brought up or leased), naming the rule, the file and the line. So a spec tried before any commit or CI is refused too.

It cannot see a send made of taps alone.

It also reads the steps of every spec and rig, but not of a `*.test.ts` file,
and rejects:

- `fixed-sleep`: a wait outside a loop that something bounds, one its loop runs only once, or one in a loop that looks at nothing. A wait is `setTimeout`, `setInterval`, anything from `timers/promises`, the app's own `sleep` and `snooze`, or a function that only wraps one. So is a parameter, option or member typed `(ms: number) => Promise<void>`, when its own name or its parameter's says it waits. A loop is bounded when its condition, or an exit inside it, compares the clock with a deadline or a counter with a limit, and every way through a round that waits passes that exit and moves that counter. An `if`, a `continue` or an empty list may lead past them, and so may a throw: each `throw`, `new`, `await` and call is taken to throw at times, but for a wait, a read of the clock and a log. So in a `try` that catches, keep the exit and the count before all of these, with none in the exit's own way out, or put them in the `catch` of a `try` that otherwise always leaves the loop. It runs a wait once when an exit always follows it, or when the file gives the counter's start, step and limit as numbers that allow one round; a deadline is not compared with how long the wait is. It looks at something when it calls anything but waits, logs, arithmetic and the clock, or reads a field or what a callback sets. A field in a bound is taken to hold still, so keep a count in a variable. A wrapper may not be exported: each file polls in a loop of its own. A wait may be handed to another file's function only when that function says how long it is: a length with a default does not count, since that function may leave it out;
- `coordinate-tap`: a point given to any device command but `scrollAt` that is not worked out, in the same function, from an element's `bounds`. A device command is a method with the name of one of Mason's, `device.command`, any method of a device or handed one, or one whose name the file does not give; a point in any other call is left alone. Nor may a file export a fixed point, in an object or a class or as what a function answers, since the spec that taps it could not see it: export a function that taps the element itself. Tap by selector, or read the element with `findInHierarchy`, as `tapFirm` (`rigs/tap.ts`) does;
- `clipboard`: `setClipboard`, `copyTextFrom` and `pasteText`. A phone's clipboard is not the scenario's own, and a paste hides what was typed;
- `nested-steps`: `repeat`, `retry` and `runFlow`, whose steps nothing here would read. Write the loop in the spec;
- `command-name`: a `device.command` whose name is not a string or a constant holding one. With a name, it is read as the method it names.

These five catch honest mistakes; they are no barrier to a way around them.
They read one file at a time and follow a value through its names, not
through everything that can be done with it. Among what they do not see: a
point set on an object after it is made (`at.point = '50%, 50%'`), or handed to
the callback of a `forEach`; and what a call they do not know makes of a wait,
a point or a command (`const nap = wrap(pause)`). A function that waits among
other statements is refused where it waits, not where it is called. A review
still has to look for these.

`core/` may not import `runner/`, since the runner imports `core/harness.ts`
and never the other way round. Its steps are read as a rig's are, since a spec
can call what it exports, but for the Node-only modules, which no spec may
import.

It fails, too, when `manifest.json` differs from the specs: run `manifest`.

## Checkpoints and goldens

`ctx.checkpoint(id, { on, systemScreen, expect, screenshot, golden, compare, prompt, budgetUsd })`
states what must be true of one role's screen (`on`, the only role by default).
Its layers run in order, and `result.json` records each one's verdict:

1. **Invariants**: no error banner or Error modal, the app in front by Mason's `foregroundApp`, and on the first checkpoint that the stack's access log shows a request from the app (any client but Node, which is the harness's and the CLI's) to its login, info or sync host since the scenario began. A build that ignored the stack link fails there. Their one opt-out is `systemScreen: true`, for a checkpoint of the phone's own screen, such as the notification shade, with the app behind it: it neither asks that the app be in front nor looks for an error banner or Error modal, since the shade lists other apps' notifications, whose texts are not Edge's. Its `expect` is what pins the screen.
2. **`expect`**: selectors that must be on screen (`assertVisible`), or not with `absent: true` (`assertNotVisible`, asked once more when it runs out, since an Android phone can keep seeing an element that has gone).
3. **`golden`** (`{ regions, pointRegions, mask, maxDifferingPercent, reason }`): the checkpoint's screenshot against the image the runner fetched for the checkpoint's pin, `goldens/edge/<goldenKey>.sha256`, where the key is `<spec id>#<scenario>/<checkpoint>-<device class>-<Model>-<width>x<height>-<os><major>`, e.g. `platform/devices/tour#tour/settings-scrolled-ios-phone-iPhone15-1178x2556-ios27` or `…-android-phone-Pixel6Pro-1440x3120-android17`.
   - **Per device.** Another model, screen size or OS major draws the same screen another way (iOS 27's toggles moved the Settings golden 0.66%), so each has its own golden, and a phone with no pin yet is `unbaselined` for its key. The model is the phone's marketing name, letters and digits only, which `runner/models.json` gives for the hardware model Mason lists (`iPhone15,4`, `SM-S911U`); a phone it does not name is never leased until a line is added. The width and height are the screenshot's own pixels, since Mason's listing has no size and some phones let their owner change it.
   - **A new device.** A checkpoint with no pin for this phone never passes by itself. When other devices have one, the runner also fetches one image to compare with (its own OS's, or the other OS's when there is none; of those, the same class first, then the same model, then the newest OS major), and `result.json` (`references`) and the run's output name it beside the candidate. The agent judging the run looks at both images. They are similar enough when they show the same elements, text, state and layout, and differ only as another screen size or OS style explains; then `--accept-goldens` saves the new phone's golden without asking. Anything else goes to Paul, and so does a checkpoint with no golden on any device, before it is accepted.
   - **Masks.** Both images are masked alike before they are compared:
     - the status bar (its clock, signal and battery) is always left out: the top 6% of an iPhone's image, 4.8% of an Android phone's;
     - `regions` are boxes in the full image's pixels: `{ include: { x, y, width, height } }` keeps a part (the whole image when there is no include), and `{ exclude: … }` then leaves one out, whatever order they are listed in;
     - `pointRegions` are the same boxes in the points of the hierarchy's `bounds`, for a part worked out from an element's box, such as a widget inside a web view; the harness scales them to the image's pixels, as it does `mask`'s;
     - `mask` leaves out elements, by their box in the hierarchy; an element not on screen fails the golden.
     - `rigs/goldenMasks.ts` works out two more boxes for a golden's `pointRegions`. `navigationBarRegions` leaves out Android's navigation bar by its window in the hierarchy, or nothing on an iPhone and on a phone that lists no such window, as one with a gesture bar. `syncLineRegions` leaves out the line under an iPhone's wallet list header that shows how far the wallets have synced.
   - **The compare.** The harness compares the images itself, pixel by pixel with Mason's colour tolerance, until Mason's `assertScreenshot` takes region masks (EdgeApp/mason#45). It passes when at most `maxDifferingPercent` of the compared pixels differ, 0.1 by default; above that it needs a `reason`, and nothing above 1 is allowed. Each image is first converted to sRGB by the colour profile its PNG carries, since an Android phone in a wide-colour display mode saves Display P3; the saved files keep their own bytes. Any other profile stops the run by name: `blocked` for a screenshot, a harness error for a pinned image. A pinned image of another size than its key names fails, and so does a golden whose masks leave no pixel to compare.
   - **Pins.** A checkpoint with no pin is `unbaselined`; a pinned one whose image the runner did not hand is `blocked`, and an image that is not the pinned one is a harness error.
   - **Files.** Every capture is saved as `<runDir>/goldens/<goldenKey>.png`, the candidate the runner's accept takes, with `<goldenKey>-diff.png` beside it: the capture as compared, masked pixels black and differing ones magenta. Review a golden change as the pin diff.
4. **`compare: 'ai'`** with a `prompt`: Mason's `assertWithAI`, judged on the device's node within `budgetUsd` (0.25 by default). `pass` passes, `unsure` is `needs-review`, and `fail` fails the run. `result.json` records the verdict, confidence, model, observation and cost. It sees the live screen, unmasked: a masked one, and a comparison with a reference image, wait on EdgeApp/mason#45.

The first two stop the scenario. A golden or AI miss fails the run at its end,
so one run shows every screen that moved. Each checkpoint also saves a
screenshot, `<runDir>/<checkpoint>-<role>.png`, but one with
`screenshot: false`, which takes none: its invariants and `expect` still run
from the hierarchy, and it may have no `golden` or AI check
(`judged-without-screenshot` in the lint). It is for a screen that shows what
no run file may hold, such as a standing wallet's transaction id or address
(Standing keys, above).

The harness writes `result.json` whatever happens: `passed` (exit 0), `failed`
(1), `blocked` (2, a need the run could not meet), `harness-error` (3, the
device, the stack or the harness broke), or `unbaselined` and `needs-review`
(4, waiting for a person).

The runner's `Handoff` (`core/harness.ts`) gives each
role's device as `{ id, deviceClass, lease, model, os, osMajor }`. `model` is the
marketing name in letters and digits (`iPhone15`), `os` is `ios` or `android`,
and `osMajor` is a positive integer (26 for iOS 26.4), all from Mason's
device listing; the golden key names them. A device on the chosen surface
without them, with a major that is not a positive integer, or with an OS its
class does not run is a `harness-error` naming the role, before any device is
attached.

## Media

- `ctx.recordScreen(role, name, fn)` runs `startRecording`, then `fn`, then `stopRecording` even when `fn` throws, and saves the device's recording as `<runDir>/<name>.mp4`.
- `ctx.streamScreen(role, name, { seconds }, fn)` reads the device's live screen while `fn` runs, for `seconds`, into `<runDir>/<name>.mp4`.

A phone whose capture Mason refuses records the file as `not-available` and
fails nothing.

## Worlds

A world is the CouchDB documents of its accounts plus `accounts.json`: their
usernames, passwords, PINs, login ids, sync repositories and wallets. A public
world's, all of it here, is fixture data: the accounts exist only on test
stacks, and no one funds their wallets. A [secret world](#secret-worlds)'s
credentials are real, and are not here. No world names a real person.

- `world.ts` declares the accounts and their wallets. An account's `pin` may be left out: it then has none, and signs in by its password alone.
- `world build <world> --stack <handle>` creates them on a running stack with edge-core-js in Node, signing with the stack's own `harness` key, which `stack up` makes for that stack alone and keeps in its handle (a handle from before stacks made their own keys is refused). It then writes every document those accounts own, read back through the control server.
- `world verify <world> --stack <handle>` restores the world on a stack and signs in to each account, with its password and then its PIN, when it has one.

The handle is the runner's stack ledger. Restoring is exact: everything the
world's accounts own is purged, including anything a scenario added, and the
committed documents go back at their committed revisions. One field can differ:
a login whose `createdByApiKey` is not a key this stack registered gets the
stack's app key there. A world carries the key of the stack that built it, and
the login server skips the IP challenge for a login whose key it does not know.
An account with `ipValidation: 'bypass'` skips IP validation. An `enforce`
account meets the IP challenge from a new phone, as a real account would.

`hello` has one account. `three-accounts` has three, `pin`, `second` and
`third`, each with a Bitcoin wallet named for it, and only `pin` has a PIN.

A world can also list databases that are not any account's. `couch/rates_data.jsonl`
restores historical rates: the stack's rates server answers a historical
query from those rows, and from its fixed rates where a row is missing. A
scenario that sets fixed rates puts the stack's own back with
`setFixedRates(null)` in a `finally`.

### Secret worlds

An account with a real balance or history cannot be in this repository, which
is public. Its world is secret: the name starts with `secret`, and its
credentials and documents are one private blob in the testing Space,
`worlds/<world>/<sha256>.tar.zst`. The checkout holds three files of it, and
`validate` refuses any other:

- `world.ts`: a `SecretWorldSpec`, the accounts' roles and wallets, with no username, password or PIN. Each account is `bypass`, and each wallet's chain is one of `SPEND_READERS` (`runner/spendReaders.ts`), where a spend can be told;
- `expected.json`: what the specs expect to see, and `capturedAt`;
- `pin.sha256`: the blob's hash. `world capture` writes it, and a fetch refuses a blob with another.

A spec on one has `world: 'secret'`, with only secret worlds in `fixtures`. It
may read an account and never [spend from it](#the-lint), and after a lane the
runner [looks whether anything did](runner/README.md#after-a-lane-on-a-secret-world).

To capture one:

1. Make the accounts for the scenario, with no wallet `world.ts` does not declare. A hidden wallet counts. An archived or deleted one is refused even when it is declared: the app can restore it, and nothing here could read it.
2. Let every transaction confirm, and sign the accounts out of every other device. One still pending raises an EVM wallet's count of sent transactions later, which then reads as a spend, and another device may sync a change halfway through. An account's last send must be over two hours old: [the check](runner/README.md#after-a-lane-on-a-secret-world) reads histories from two hours before the capture, since a block's stamp may trail the real time, and finds any send in that time.
3. Write the usernames and passwords, and the PINs of the accounts that have one, to a file outside every git repository, in the shape of `accounts.json` (`{ "accounts": [{ "role", "username", "password", "pin" }] }`), and `chmod 600` it. A macOS access control list that lets anyone else at the file is refused too; `chmod -N` removes it. A username and a password have at least 8 characters each, since a shorter one could not be hidden.
4. Run `world capture <world> --stack <stack> --secret --accounts <file>` with the accounts on that stack. It signs in to each by password, with the stack's own `harness` key from its handle (a stack brought up before stacks made their own keys is refused), and stores what they own. It refuses a wallet whose address it could not read, since nothing could hide that address later: run it again.
5. Copy the `capturedAt` it prints into `expected.json`, commit the three files, and delete the accounts file.

A world holds at most 5,000 documents, since a restore asks for each one's
revisions, and its restore at most the control server's 16 MiB. Split a larger
one by account. `--as <name>` captures `<world>`'s accounts as another world. A
second capture leaves the old blob, which another branch may still pin, and one
that fails leaves no blob, or names the one it could not delete.

`world verify <world> --stack <stack>` fetches the pinned blob, restores it and
signs in, as for any world. The stack is sent the documents without a
username, password, PIN or address. Both commands need the tester key, for the
Space.

The credentials and the wallets' addresses are hidden in every line the runner
prints, and in every record it writes. The runner itself keeps them in memory.
What signs in to an account keeps files of its own, under the temporary
directory, in a directory only you can read (mode 0700):

- `world capture` and `world verify` give edge-core-js one for its files, which hold each login's PIN key. It is removed when the command ends, and on Ctrl-C, SIGTERM and SIGHUP.
- The app on the phone holds a login, PIN key and all, after a scenario signs it in to a secret world's account. Before a lane, or a `run` by itself, gives the phone back to Mason it clears the app's data, or uninstalls the app when the clear fails; when both fail, the lane or run is a harness error and says so. A lane or run whose lease ended cannot: Mason has the phone already, and its next holder may find the app signed in. Neither can a lane or `run` that is interrupted (Ctrl-C, SIGTERM, SIGHUP) or crashes: it stops before its clear, and the phone goes back to Mason with the app still signed in to the secret account.
- A CLI session, of a scenario's `ctx.cli` or of the check after a lane, has a home, `/tmp/e2e-cli-*`. It holds the username and the wallets' addresses in clear, with core's login files, and no password. It is removed, once its engine has stopped, when the scenario or the check ends. On the same signals the check ends its session and removes the home too. A scenario's session stays after one, signed in, until the next build of the CLI [removes it](runner/README.md#the-run), as either does after a SIGKILL.

Four things are not hidden:

- A public RPC server of an EVM chain is asked how many transactions an address has sent, so it sees the address. The servers are `evmRpcServers` in the [runner's settings](runner/README.md#settings). The chains' own history servers see the rest, as they do for the app.
- A scenario that asks the CLI for addresses or transactions has the answer in its run directory, with only the captured addresses hidden.
- A run's screenshots and recordings show what the phone showed.
- The check after a lane signs in with `login-with-password --username=<username>`, so while that call runs, `ps` shows the username to anyone on the machine. The password goes in the call's environment.

## The control server

`stack/` is a zero-dependency package. Each stack runs it as
`node e2e/stack/server.js --config <file>`, using Node 24's type stripping.
Behind a bearer token it answers:

- `GET /health`: each unit's state and commit;
- `POST /world/restore`: from the stack's copy of a world, or inline `files`;
- `POST /world/capture { accounts }`: every document the given accounts own, `accounts` being a list of `{ loginId, loginIds, repos }`. It writes nothing. Only `world capture` calls it;
- `POST /couch/find`: a read-back query of any database but `db_api_keys`, which holds a delivering stack's Firebase sender;
- `POST /login/api-keys` and `DELETE /login/api-keys/:apiKey`: register or remove a key with the login and info servers, and with the push server when the stack has one;
- `GET /server-log?unit=&since=`: a unit's log from a byte offset, `caddy` for the access log;
- `POST /rates/fixed { fixedRates }`: sets the rates server's fixed rates and waits for it to restart. `default` is the USD price of every crypto asset; an override is `{ rate, pluginId, tokenId }` (USD per unit of that asset) or `{ rate, fiatCurrency }` (units of that fiat per USD, such as `{ "rate": 0.9, "fiatCurrency": "iso:EUR" }`); any other fiat is 1:1 with USD. Any other key, or a `tokenId` on a fiat override, is refused. `{ "fixedRates": null }` puts back the stack's own, which `stack up` reads from `fixtures/stack/fixedRates.json`;
- `POST /rates/coinrank { coinrank }`: sets the markets the rates server answers `/v2/coinrank`, `/v2/coinrankList` and `/v2/coinrankAsset` from, `{ markets: [{ assetId, currencyCode, currencyName, rank, price, … }] }`, with USD prices; any number a market leaves out is 0. It writes the rates server's Redis record (a stack runs no coinrank engine) and deletes the other fiats' cached conversions, so a request in another fiat converts the new list through the fixed rates. Nothing restarts. `{ "coinrank": null }` puts back the stack's own, which `stack up` reads from `fixtures/stack/coinrank.json` and the control server writes as it starts. A scenario that sets one calls `setCoinrank(null)` in a `finally`;
- `POST /login/captcha { mode }`: puts the login server in a CAPTCHA mode of `fixtures/stack/captcha.json`, waits for it to restart, and answers once it has the mode. A scenario calls `ctx.stack.control.captcha(mode)`:

  - `off`, every stack's own: no sign-up or password login is challenged because of its rate;
  - `altcha`: the login server's own Altcha;
  - `hcaptcha`, `recaptcha`: that provider's CAPTCHA, with the provider's published test keys, which always pass;
  - `procaptcha-pass`, `procaptcha-fail`: Prosopo's, with its always-pass or always-fail test key.

  Every mode but `off` challenges every sign-up and every password login, except those the login server exempts (its `src/util/challenge-rules.ts`). The sign-up rate also covers the username check, so the app shows the CAPTCHA as its username scene opens, before any account exists. One solved there serves up to 10 calls (the login server's `callsPerCreateChallenge`): the username checks, then the sign-up, which uses it up. A key registered through `POST /login/api-keys` with the flag `skipCreationChallenge` has no sign-up or username check challenged, and one with `skipLoginChallenge` no password login. With any other key, a password login is exempt when:

  - the account has already been used from the caller's IP, such as one signed up on the same phone;
  - the account has 2FA on;
  - the login carries an approved voucher;
  - the account's login id is in `captchaBypassLogins`, `ipValidationBypass` or `scamFilterBypass` in the `settings` document of `login-settings`. A world account with `ipValidation: 'bypass'` is in `ipValidationBypass`.

  So a scenario that wants a password CAPTCHA signs in to an account with none of these, such as a world account with `ipValidation: 'enforce'` that nothing on this stack has signed in to from that IP. A world restore does not clear that history: the login server counts the last 180 days' sign-ins in its access log, which is never a world's. An account whose login id is in `captchaTestLogins` is challenged even when one of these applies, unless the login carries an approved voucher.

  The login server is away while it restarts, so a scenario sets its mode before it drives the app, and sets `captcha('off')` in a `finally`. The call goes inside the `try`: the route writes the mode before it restarts the server, so a call that fails may still have set it. A world restore keeps the mode. `withCaptcha` (`rigs/captcha.ts`) does all of this. The app closes a challenge the moment it is solved, so a scenario that must see a provider's widget checked holds its challenge open with `holdChallenge`.

  No mode changes the login server's per-IP rules, `off` included. They challenge a password login when one of these holds. The exemptions above still apply, all but the key's `skipLoginChallenge`:

  - the IP's logins of the last six hours look like guessing: one failure on each of three accounts with no success is enough, and each account the IP did sign in to allows one more;
  - the IP has 10 vouchers of the last day that are pending or rejected.

  A right password that the IP check stops counts toward both: an `enforce` account met from a new IP gets a voucher, and the login is kept as a failure.

  So a scenario that fails logins on purpose puts its account's login id in `captchaBypassLogins`. `putDocs` replaces a whole document, and `settings` also holds the stack's service keys and limits, so read it, change the one field and put all of it back. Never log it. `captcha(mode)` then restarts the login server, which loads it. A mode change and a world restore both keep the entry, so the `finally` takes it out, from a fresh read. The failures still count against the IP for every other account:

  ```ts
  const editBypass = async (edit: (ids: string[]) => string[]) => {
    const [settings] = await control.find('login-settings', { _id: 'settings' })
    const ids = (settings.captchaBypassLogins ?? []) as string[]
    await control.putDocs('login-settings', [
      { ...settings, captchaBypassLogins: edit(ids) }
    ])
  }
  try {
    await editBypass(ids => [...ids, loginId])
    await control.captcha('off')
    // … the failed logins
  } finally {
    await editBypass(ids => ids.filter(id => id !== loginId))
    await control.captcha('off')
  }
  ```

- `POST /login/ipValidation { loginId, mode }`: whether the login server challenges a login's (base64) next password login from a new device. `bypass` puts it on `ipValidationBypass` in the `settings` document. `enforce` takes it off and deletes its rows from the access log, since a success of the last 180 days from an IP lets that IP in. The login server restarts only when the list changed, or when it is not answering, as after a call whose restart failed. It answers `{ mode, removed, restarted }`, and a CAPTCHA mode and a world restore both keep the entry. A scenario never calls it: `ctx.freshAccount` does, in the order that keeps an `enforce` account challenged ([Fresh accounts](#fresh-accounts));
- `POST /couch/docs { db, docs }` and `POST /couch/remove { db, ids }`: write documents into a stack database (never a system one, nor `db_api_keys`, which holds a delivering stack's Firebase sender), replacing any with the same `_id`, and delete them by id, as a test seeds what a server reads and removes it after. Nothing restarts. The rates server answers every rate older than a minute from its `rates_data` rows, so a test that writes yesterday's prices there changes the wallet list's 24-hour change; `rateHistoryDocs()` in `core/rateHistory.ts` turns `{ from, to, crypto, fiat }` entries (USD prices for every five-minute slot from `from` to `to`) into those rows;
- `POST /push/notify { loginId, title, body }`: sends a push to a login (base64, as worlds store it) through the stack's push server. By default the stack's push server is capture-only: each would-be send is written to the `push-captures` database, which `POST /couch/find` reads, and nothing reaches a phone. A scenario whose `stackOptions` ask for `push: 'deliver'` gets a stack that sends through Firebase instead. Its publish log (`GET /server-log?unit=push-publish`) shows each message the publish daemon takes: `Send to login: <loginId>` for this route, `Send to device: <id>` for a device's own event such as a price alert. After it, a capture-only stack logs `Captured push`, or, when a capture cannot be written or its API key cannot be looked up, `Capture failed` and then `Failed to handle message`: the daemon tries such a message once more, and when that fails too it logs `Dropped message that failed again` and the capture never comes. A delivering stack logs any send error, a token Firebase called unregistered (`Disabling device`), or a message the daemon failed to handle (`Failed to handle message`). A successful send and a dropped one (a key row with no `adminsdk`, a device with no token) both log nothing, so only the phone shows that a push was delivered. The Couch routes refuse the push server's `db_api_keys` database, which on such a stack holds the Firebase service account.

## Compositions

`--with <module>=<ref>`, which may be repeated, runs a test against any module
at any branch. Each module not named stays on the version this checkout uses.

- a server branch (`--with edge-info-server=jon/myChange`) runs on the stack;
- a library or native module branch (`--with edge-core-js=jon/myChange`) is packed and built into the app's `e2e` build on Mason;
- a published version (`--with edge-core-js=2.56.0`) is pinned from npm.

A spec cannot ask for a composition itself, so a scenario that needs one
says so here and in a comment, reads the run's from `ctx.composition`, and
its runs pass the `--with`:

- `platform/stack/servers#swapQuote` needs the app built with an edge-exchange-plugins whose swap plugins take the info and rates server lists as init options ("Take the info and rates server lists as init options"), so they ask the stack's info and rates servers. The release this checkout's `package.json` pins asks production's, so the scenario is blocked on a composition that pins exchange-plugins from npm, a release with the change included. The block is for now only: no release has the change yet, and once one does and `package.json` pins it, the block goes. Until then, pass `--with edge-exchange-plugins=paul/e2eTesting`, the branch that carries it. On a stack the app runs with Rango off, and THORChain and Maya without their client ID (`stackSwapPlugins` in `src/util/e2eStack.ts`), since the stack's info server can name those plugins' hosts; the scenario needs neither.

The unit tests of this directory run with `npm test -- --roots e2e`.
