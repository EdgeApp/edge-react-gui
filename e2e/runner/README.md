# The end-to-end runner

Edge's end-to-end tests live in edge-react-gui's `e2e/`. They hold app
navigation, their declared needs and their expected results. Everything
about where a test runs is here, in `e2e/runner/`: the Edge test stacks, the compositions of
modules and their builds on the builds server, the packs, the keys, and the
run: leasing phones through Mason's test devices, installing the build,
pointing it at a stack, running one scenario or lanes of them, and the
goldens.

Run every command as `npm run -s e2e -- <command>` in the edge-react-gui
checkout you mean to test, after `npm ci` there. The runner runs the checkout
it is in: its specs, its harness, its branch and its fixtures. It refuses
`--checkout`; to test another checkout, run it there. Paths are from the
checkout's root.

## Quick start

1. Your two Mason keys (below), in the environment:

   ```sh
   export MASON_URL=<your Mason master>
   export MASON_PIN=<its pin>
   export MASON_API_KEY="$(cat ~/.mason/edge-e2e-work.key)"
   export MASON_SECRETS_KEY="$(cat ~/.mason/edge-e2e-tester.key)"
   ```

   Or `mason login` for the work key, and `MASON_SECRETS_KEY` alone.

2. Your own GitHub access: an SSH agent or key that reads EdgeApp's
   repositories, and a git identity, for `--with` builds, which push a
   build branch.
3. `npm run -s e2e -- secrets check`, then `npm run -s e2e -- run …`.

```sh
npm run -s e2e -- run e2e/tests/<category>/<feature>/<behaviour>.e2e.ts \
  [--scenario s] [--surface ios-app|android-app] [--stack <stack id|handle file>] [--with <module>=<ref>…] \
  [--exclude-devices id@mesh,…] [--accept-goldens <checkpoint>…] [--run-dir <dir>] \
  [--fixed-rates <file>] [--app <kind>=<id>…] [--production]
npm run -s e2e -- lane run <lane> --surface ios-app|android-app [--run-dir <dir>]
npm run -s e2e -- lanes run --lanes <lane>,… --surface ios-app|android-app [--parallel <n>]
npm run -s e2e -- devices                    # the test devices' phones, classes and holders
npm run -s e2e -- goldens merge --from <stage> --to <stage> [--dry-run]
npm run -s e2e -- goldens drop --stage <stage>
npm run -s e2e -- escrow sweep [--since <ISO>] [--dry-run]   # bring home the money that funded scenarios left
npm run -s e2e -- escrow sweep --stuck <folder> [--dry-run]
npm run -s e2e -- escrow setup               # the escrow bucket's lifecycle rule, once
npm run -s e2e -- escrow selftest --stack <id|handle file>   # pay two keys and bring the money home
npm run -s e2e -- build [--with <module>=<ref>…] [--production]
npm run -s e2e -- builds prune               # delete e2e-build_* branches older than 14 days
npm run -s e2e -- stack image                # make the stack image if it is missing
npm run -s e2e -- stack up [--name pNN] [--ttl <minutes>] [--with <server module>=<ref>…] [--api-keys <file>] [--fixed-rates <file>] [--push deliver]
npm run -s e2e -- stack down <stack id>
npm run -s e2e -- stack status
npm run -s e2e -- stack reap
npm run -s e2e -- stack handle <stack id>    # copy the stack's handle here, print its path
npm run -s e2e -- stack ssh <stack id> [--forward <local>:<remote>]… [-- <command>…]
npm run -s e2e -- stack check egress --stack <stack id|handle file>   # whether the stack reaches each CAPTCHA provider
npm run -s e2e -- secrets check              # your two Mason keys and the testing secrets (names only)
npm run test:runner                          # the runner's and the fund pool's unit tests, 90% line coverage or more; macOS only
```

`npm run test:runner` needs macOS. It also runs the tests of `e2e/fundPool`,
whose ledger is locked with one of macOS's own file locks, so on Linux those
tests fail. `node -r sucrase/register --test 'e2e/runner/**/*.test.ts'` runs
the runner's own tests alone.

Exit codes: 0 done (passed), 1 failed, 2 blocked (a missing key, setting,
free name or free phone), 3 harness error, 4 unbaselined or needs-review,
129 a `run`, `stack up` or `stack image` ended by SIGHUP (a closed terminal or
SSH session), 130 one ended by SIGINT (Ctrl-C), 143 one ended by SIGTERM.
Every key is redacted from every line printed.

## Your Mason keys

The runner reaches one Mason master with two keys of your own. It names no
server, reads no key file and no secrets file (`--secrets-file` is refused),
and takes no server flag or `EDGE_E2E_*` server variable.

- **The work key**, for builds, runs, packs, test devices and your stacks'
  test machines: `MASON_API_KEY` with `MASON_URL` and, for a master with a
  self-signed certificate, `MASON_PIN` (`sha256//<base64 SHA-256 of the
SPKI>`); else the target `mason login` saved in `~/.mason/config.json` (or
  the file `MASON_CONFIG` names): `MASON_TARGET`, else its `defaults.test`,
  else its `defaults.builds`. `MASON_API_KEY` without `MASON_URL` blocks, and
  so does no target at all. It needs `builds.read`, `projects.read`,
  `runs.read` and `runs.request` on `edge-react-gui` and each pack project,
  and `testDevices.read`, `testDevices.lease` and `testMachines.lease`. Make
  it without `secrets.read` and without the secrets project in its projects.
  A `mason login` target holds your whole role, so `secrets check` warns
  that it can read the secrets project's secrets.
- **The tester key**, `MASON_SECRETS_KEY`: `projects.read` and
  `secrets.read`, scoped to the one Mason project that holds the testing
  secrets and to nothing else, used on the work target's origin and pin to
  read them. The runner names no project: it asks Mason which projects the
  tester key sees and reads that one's secrets. A
  tester key that sees none, or more than one, blocks: `the tester key
(MASON_SECRETS_KEY) must be scoped to exactly the one Mason project that
holds the testing secrets; it sees 2`. A `mason login` target is never
  used as the tester key.

You make both once, with your own `mason login` target (a manager or admin
there), or an admin makes them for you and hands the files over in person:

```sh
# The work key: builds, runs, packs, devices, test machines, snapshots, address pairs and mason ssh
mason keys create --role manager --name "edge-e2e work <developer>" \
  --project edge-react-gui --project edge-core-js --project edge-login-ui-rn \
  --project edge-currency-accountbased --project edge-currency-plugins --project edge-exchange-plugins \
  --project edge-sync-client --project react-native-monero --project react-native-zano --project zcash-native \
  --permissions builds.read,projects.read,runs.read,runs.request,testDevices.read,testDevices.lease,testMachines.lease \
  --out "$HOME/.mason/edge-e2e-work.key" --target <your Mason target>

# The tester key: the testing secrets' project, and nothing else
mason keys create --role manager --name "edge-e2e tester <developer>" \
  --project <secrets project> --permissions projects.read,secrets.read \
  --out "$HOME/.mason/edge-e2e-tester.key" --target <your Mason target>
```

Use them as `MASON_URL=<your Mason master> MASON_PIN=<its pin>
MASON_API_KEY="$(cat ~/.mason/edge-e2e-work.key)"
MASON_SECRETS_KEY="$(cat ~/.mason/edge-e2e-tester.key)"`. The pin is the
`Pin` line of `mason status` on the master. Keep the key files in your own
`~/.mason` or your own password store: never in a shared vault, a project's
secrets, the bucket or a repository. Revoking your two keys (`mason keys
revoke <id>`) ends your access; your live stacks then end at their TTL, or
an admin destroys them.

Both keys are redacted from every printed line. A refusal names a key by its
source (`your work key (MASON_API_KEY)`, or the config file and target, or
`your tester key (MASON_SECRETS_KEY)`) and the permission it lacks, never by
its value.

## Secrets

There is no secrets file. The shared service credentials live in the one
Mason project the tester key sees, one default variant (no `configs`) each.
A command fetches only the names it needs, by id, with the tester key, and
writes none of them to disk.

| Secret                | Holds                                                         | Used by                                                                                                       |
| --------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `TESTING_SPACE`       | Space JSON `{ accessKeyId, secretAccessKey, bucket, region }` | every run, `goldens` command and secret world, `stack up` (certificates), a build that packs (the pack cache) |
| `DEV_SPACE`           | Space JSON, as above                                          | a build that packs a module locally                                                                           |
| `IP_API`              | the ip-api key a stack's servers use                          | `stack up`, and a run that brings its own stack                                                               |
| `PUSH_FIREBASE_ADMIN` | a Firebase service account's JSON key, FCM only               | `stack up --push deliver`, and a run of a deliver scenario that brings its own stack                          |
| `E2E_POOL_URL`        | JSON `{ url, pin }` of the fund pool's service                | a run with `funds: true`, and the `escrow` commands but `setup`                                               |
| `E2E_POOL_KEY`        | the runner's client key of that service                       | the same                                                                                                      |
| `E2E_ESCROW_SPACE`    | Space JSON, as above, of the private escrow bucket            | the same, and `escrow setup`                                                                                  |

`stack down`, `status`, `reap`, `handle`, `ssh` and `image` fetch none, so
they run with the work key alone. A secret a spec declares is read from the
same project. A missing name blocks, naming it and the project: `secret ipApi
is not among Mason's <secrets project> secrets (IP_API)`.

Of the [fund pool's service](../fundPool/README.md), `url` is its `https:`
origin with no path, and `pin` is its certificate's: `sha256//` and 32 bytes of
base64. The escrow bucket holds the keys of funded scenarios and nothing else,
and its Space key is limited to it. A value that does not fit blocks, naming
the secret and the field at fault and never the value. The service's address,
pin and client key and the escrow bucket's name are hidden like any secret, in
all that the runner prints and writes.

`npm run -s e2e -- secrets check` prints, by name only: the work key's source and
origin; `testDevices.read` with the number of devices listed;
`testDevices.lease`, by asking for a lease of a device that cannot exist,
which a key with the permission is refused as `DEVICE_NOT_FOUND`, so nothing
is granted; `builds.read`; `testMachines.lease` with the number of your live
machines; the tester key's source and the project it sees, by name; whether
the work key reaches that project's secrets (refused, as it should be, or a
`WARNING` that it can list them, and another that it can read them); and
each testing secret's state (`present`, `missing`, `no default variant`). It exits 2 without a work
target or tester key, when Mason refuses one, or when a secret is not
present; a warning leaves the exit code alone.

### Which app a run installs

An e2e build is the develop app, `app.edge.develop`: the GUI's Masonfile
builds an `e2e` run with the develop profile's configs (its Firebase files,
`config.json` and keys), deploy patches (bundle id and display name), build
number, ad hoc signing and Android keystore, as a `develop` branch build
has, on any branch but a store branch or `coinhub`. `--production` on
`run` or `build` asks for the production app, `co.edgesecure.app`, with
the default configs instead: the request sends `production: true`. Reuse
keeps only builds whose recorded bundle id is the requested app
(`findE2eBuilds`), so a develop build is never reused for a production
run, nor the reverse; `production` is also part of the composition's
hash, so with an app dependency named a production composition has its
own build branch and claim. A GUI commit whose Masonfile predates the
develop app (no `production` param) builds `co.edgesecure.app` for every
e2e run, and the runner blocks `--production` for it.

Both apps take `edge://` links, and a phone may hold either from an earlier
run, so a run uninstalls the other Edge app (`co.edgesecure.app` for a
develop run, `app.edge.develop` for a production one) beside its own before
installing. On Android's "Open with" chooser it taps the installed app's own
name, `Edge Develop` or `Edge`, or "Just once" on a chooser titled "Open
with" that name. The Masonfile refuses the e2e variant on a store branch
(`master`, `beta`, `staging`) and on `coinhub` (whose project builds
CoinHub's wallet), and the runner blocks a build of such a branch itself
before it asks Mason, and a build branch made from `coinhub`, which keeps
its project; a build branch made from a store branch builds, as the
Masonfile refuses a store branch by its name. The Masonfile signs every e2e APK, develop or
production, with the develop keystore, so no e2e APK can upgrade a store
install of Edge. That holds for Android only: a `--production` run's iOS
build is `co.edgesecure.app` signed ad hoc on Edge's team, which replaces
an App Store Edge, keeping its data, on any phone in the ad hoc profile.
Install one only on a test phone.

A stack's info server allows App Attest for `co.edgesecure.app` alone (its
built-in list; a stack writes no `appAttestation` document), so a default
run's develop app never completes App Attest on a stack: it is refused at
`v1/attest/apple` on every launch and uses the unattested key path.

A stage's goldens are drawn by the develop app. A `--production` run is
checked against the same pins, so a checkpoint the two apps draw
differently fails on it, and it cannot `--accept-goldens` (refused before
the build).

### App ids

Each app's id is the bundle id Mason recorded on the `e2e` build the run
installs, so a run needs none. `--app <kind>=<id>` (`edge-ios`,
`edge-android`) names it for a build whose record has no bundle id, and so
does the settings file's `apps` (Settings), `--app` first. An override that
names another app than the build's recorded one blocks (drop it, or add or
drop `--production`), as does a build whose record names no bundle id with
neither override, once the build is found, before a stack or a phone is
taken.

## Devices through Mason

Phones are leased from the work target's master, with your work key, through
Mason's own client, `@edge.app/mason`. `masonClient.ts` opens it, one per
run or lane, at its first call; no runner file runs maestro-d or a native
device tool.

- **The library is the only way to Mason.** Builds, runs, packs, secrets,
  test machines, snapshots and address pairs go through the same package's
  client of the master, which `masonClient.ts` opens once per key. Nothing
  else under `e2e/` names a Mason route or header, but the tests and their
  fake Mason, which `hygiene.test.ts` checks. A Mason upgrade is a version bump of `@edge.app/mason` and
  `@edge.app/mason-types` in `package.json`, both to the same version.

- **The run's own Mason home.** The client records its leases under
  `<run dir>/mason-home` and reads its config there, so the client neither
  reads nor writes your `~/.mason`. The runner reads your work key from there
  before that, when no `MASON_API_KEY` is set. A lane's scenarios share the
  one in the lane's directory, and `lanes run` has its own beside its lanes.
  `devices` and `secrets check` use a temporary home, removed when they end.
- **One devices client.** `devices.ts` holds the run's leases and the app
  file installed on each phone; `mesh.ts` leases, and the harness attaches,
  through one watched view of it (`masonOutage.ts`). The client uploads the
  build, and sends no byte the phone's node already holds.

- **One session a phone.** An attach joins the session the phone already has
  and keeps its options, so `devices.ts` detaches first when an attach asks
  for other captures or another answer to system alerts than the last one.

- **Mason from npm.** The runner takes Mason from this checkout's
  devDependencies: the device and lease shapes from
  `@edge.app/mason-types/testing`, and the `mason` binary from
  `@edge.app/mason`, which bundles it for macOS on Apple silicon and Linux
  x64. The runner runs it for `mason ssh`, `mason scp` and
  `mason ssh-config`, and the client to pack each file it uploads and to
  write each lease it records. So `devices`, `run` and `secrets check` all
  block on a machine that has none. Nothing is downloaded, and a `mason` on
  your PATH is never used. To run another build of Mason,
  set `MASON_CLI_BIN` to its bundle's `bin/mason`, with its `drivers/`
  beside `bin/`. `devices.ts` gives a spec's device a method for every
  command in the types' `COMMANDS`, and throws the library's `MasonError`.

- **Capabilities.** Each phone's node device configuration in Mason (Test
  devices → Nodes) holds `{ "class": "<class>", "features": [] }`, its
  class one of the keys `classes.json` lists (such as `ios-phone`);
  anything Edge-specific goes under an `edge` key. A phone with no `class`
  matches nothing.
- **Matching.** Physical phones only (`kind: device`), of the role's class
  with every feature it needs, never one `excludeDevices` or
  `--exclude-devices` names. A phone whose model `models.json` does not name
  is never leased, since it could only block: it is passed over, and the run
  says so once. A line in `models.json` makes it usable. The node with fewer
  active leases goes first, then the lower id. A phone another
  holder leased since the listing (`DEVICE_IN_USE`) passes to the next.
- **Waiting.** With no free match the run waits up to `deviceWaitMinutes`,
  then blocks: `no free <class> on <host>`, the work target's host name, and
  any phones passed over, with their models. A role whose every
  match is excluded blocks at once, naming them, and so does one none of
  whose other matches has a model that `models.json` names.
- **Leases** are taken without an attach, labelled `edge-e2e <run id>`, or
  `edge-e2e lane-<name>-<surface>-<start>-<hex>` for a lane (the
  lease's holder is the key), renewed at two thirds of `leaseSeconds`, and
  released at the end. Use never extends a lease, so a renewal that fails is
  tried again up to three times before the lease ends.
- **`npm run -s e2e -- devices`** lists each phone: its id, class, features, its
  lease holder and label or `free`, and `excluded`.

For one-shot steps by hand, use the `mason` CLI with `--target` on every
call (`mason devices`, `mason lease`, `mason device <id> <command>`,
`mason install`, `mason screenshot`, `mason release`).

## Stacks

A stack is one Mason test machine running eight servers (login, sync,
info, change, rates, push, referral and logs), the push server's publish,
price-level and price-change daemons, Redis, RabbitMQ, one CouchDB and the
GUI's control server, behind Caddy at `https://<service>.<pNN>.edgetest.co`:
nine hosts, `login`, `sync`, `info`, `change`, `rates`, `push`, `referral`,
`logs` and `control`. The change server answers edge-core-js's WebSocket at
`wss://change.<pNN>.edgetest.co`; it runs with no Alchemy token and no
service keys, so only the chains it polls on public RPC nodes report
changes. An e2e build's log uploads follow the stack the app saved from
its stack link (`logsServer`, `src/util/e2eStack.ts`), so they land on the
stack's edge-logs-server (its `logs_records` database, read with
`control.find`), never on `logs1.edge.app`. The info server's
`edgeServersInternal` names the stack's own login, info, sync, rates,
referral and logs hosts; its `logsServers` is rewritten only so that it
names no production host. Mason is the record: no ledger is kept here or
in the bucket.

- **Fixed rates.** The rates server answers every rate from the stack's
  fixed rates, with no provider and no provider key: `default` is the USD
  price of one unit of every crypto asset; a crypto override
  `{ rate, pluginId, tokenId }` is USD per unit of that asset; a fiat
  override `{ rate, fiatCurrency }` (`iso:XXX`, never `iso:USD`) is units of
  that fiat per USD, and every other fiat is 1:1 with USD. Every pair is a
  ratio of those values. `stack up` (and a `run` that brings its own stack)
  takes them from `--fixed-rates <file>`, else the checkout's
  `e2e/fixtures/stack/fixedRates.json`, else `{ "default": 10000,
"overrides": [] }`, and blocks on a bad shape, naming the field: a key the
  shape does not declare is refused too, and a `tokenId` on a fiat override,
  as the rates server itself refuses them. A spec
  changes a running stack's with the control server's `POST /rates/fixed`
  (`null` puts the stack's own back), which rewrites the rates server's
  config and restarts it. Historical rates come from the stack's
  `rates_data` CouchDB database when a world stores them, and from the fixed
  rates otherwise. `run --stack` refuses `--fixed-rates`.
  The stack's coinrank (`/v2/coinrank` and its siblings) comes from the
  checkout's `e2e/fixtures/stack/coinrank.json`, else no markets; `stack up`
  blocks on a bad shape and hands it to the control server, which writes it
  into the stack's Redis as it starts. A spec changes it with
  `POST /rates/coinrank` (`null` puts the stack's own back).
- **CAPTCHA.** The login server starts in the mode `off`, which challenges
  no sign-up or password login because of its rate. The modes come from the
  checkout's `e2e/fixtures/stack/captcha.json`; `stack up` blocks when the
  file is missing or has a bad shape, and hands every mode to the control
  server. A spec changes the mode with `POST /login/captcha`
  (`ctx.stack.control.captcha`). One IP may leave 20000 CAPTCHAs a day
  unanswered (the login server's own default is 5). Past that, a login,
  username check or sign-up that needs a CAPTCHA is refused without being
  given one. The login server asks the provider to verify a solved CAPTCHA:
  `stack check egress --stack <id|handle file>` says whether each provider's
  host answers your stack, and ends blocked (exit 2), naming the hosts, when
  one does not.
- **Capture-only push.** The push server stores the app's registrations
  and runs its delivery decision, but sends nothing: each would-be push is
  a document in the `push-captures` CouchDB database, which a spec reads
  through the control server, and a spec sends one with `POST /push/notify`.
  A capture-only stack has no Firebase credential. RabbitMQ, its queue,
  listens on the machine's loopback alone.
- **Delivering push.** A spec asks for it per scenario,
  `stackOptions: { pushReal: { push: 'deliver' } }`; every other scenario
  keeps capture-only. For such a scenario, `run` fetches
  `PUSH_FIREBASE_ADMIN` (a Firebase service account's JSON key) and brings
  its stack up with `captureOnly: false` and a `db_api_keys` row for the
  app's API key whose `adminsdk` is that key, so pushes reach the phone.
  The run blocks before any build when the key is not JSON, lacks
  `private_key`, `client_email` or `project_id`, or has a `private_key`
  that is not an RSA key in PEM (its newlines escaped once more when it
  was pasted, say), naming the field. On this machine the key is held in
  memory, hidden from every line (its email also URL-encoded, as the cert
  URL carries it), and never written to a file. On the stack the deploy
  passes it through root-only files, `/root/e2e-deploy.sh` and
  `/root/e2e-doc.json`, which are removed once the deploy has run, whether
  it passed or failed, and it then lives only in the push server's
  `db_api_keys` row, for the stack's life. The control server's Couch
  routes refuse that database, so no control token reads the key back.
  `stack up --push deliver` does the same for a hand-made stack, and the
  handle records `push: 'deliver'`. `run --stack` refuses a deliver
  scenario on a stack that captures, and any other scenario on a stack that
  delivers, before any build.
- **Price alerts, in either push mode.** The push server's price-change
  daemon compares the price now with the price an hour and a day earlier.
  It reads both from the rates server, which answers a past date with no
  stored `rates_data` row from the current fixed rate, so moving the fixed
  rate alone changes nothing. An alert goes off only when a stored earlier
  price differs enough from the current fixed rate: a spec stores the
  earlier price first, then moves the fixed rate (`core/priceAlert.ts`).
- **Referral.** The referral server runs with no seed and none of its
  optional services: `GET /ref` answers `NoMatch`, and the promo and partner
  routes answer 404. A world seeds it in `couch/referral_*.jsonl`.
- **Logs.** edge-logs-server stores each upload (`PUT /v1/log/`) in its
  `logs_records` database, with `timestamp` in seconds; a spec reads them
  with `control.find('logs_records', selector)`. It has no Slack webhook.

- **Pool names** `p01` … `p32` are Mason address pairs `*.pNN.edgetest.co`,
  each a reserved IP with its wildcard A record. The pair is the lock between
  every developer: `stack up` takes `--name`, else the lowest free pair, and
  asks Mason for a machine holding it. A pair another caller took first
  moves it to the next name; with `--name` it blocks, naming the holder
  (`pNN is held by your stack <id>`, or `pNN is held by machine <tm-id>, not
yours`). With no free pair it blocks, naming each holder.
- **Ids.** A stack is `e2e-<identifier>-<YYYYMMDD-HHMMSS>-<suffix>`, from
  the identifier (Compositions and builds) of the first `--with` ref, else of
  the checkout's branch, and four random hex digits, so runs started in one
  second never share a stack (or its handle, or its teardown). The machine
  carries it as a label, beside `edge-e2e-stack` and `name:pNN`.
- **Yours alone.** Mason makes the key that created a machine its owner, and
  lets only that key (or an admin) see, reach or destroy it. Every `stack`
  command acts on your work key's own live machines; your other agents
  share your stacks by using the same work key. An id that is not among your
  machines blocks `handle`, `ssh`, `down` and `run --stack` alike, whether
  it is another developer's or never existed: `no stack <id> among the
machines of your work key (<source>): a stack is reached only with the key
that brought it up. One you lost ends at its TTL; an admin can destroy it
sooner (mason machine destroy <tm-id>)`. An admin finds it with `mason
machine list --all --target <admin target>`.
- **The handle** is `/etc/edge-e2e/handle.json` on the machine (root, mode
  0600), written last, once the stack is healthy: its presence is what "up"
  means. It holds the hosts, the control server's URL and token, the
  CouchDB admin password, the server commits, the stack's own `harness`
  and `cli` key pairs (`apiKeys`) and, on a delivering stack,
  `push: 'deliver'`. `stack handle <id>` reads it
  over `mason ssh`, copies it to `~/.cache/edge-e2e/stacks/<id>.json` (mode 0600) and prints that path; `run --stack <id>` does the same itself, from
  any computer holding your work key. The harness gets its four fields
  `name`, `hosts`, `control` and `commits`, and `push: 'deliver'` on a
  delivering stack only, never the password or the key pairs. The control
  server's admin key on the push server is in neither: it is only in the
  control server's config on the machine.
- **TTL.** Mason ends a stack after `stackTtlMinutes` (1440, a day), or
  `--ttl <minutes>` (5 or more); a lane's stack always after two hours. Take stacks down yourself when you are done.
- **The image** is a Mason snapshot `edge-e2e-stack-<hash>-<place>`, named
  by the pinned servers, the image script and where the pool's pairs are.
  Any developer's `stack up` reuses it; `stack image` makes it when it is
  missing, on a builder machine labelled `edge-e2e-image` that is destroyed
  once the snapshot is taken. Two developers making it at once share one.
- **Certificates** are one per name for its nine hosts, issued over ACME
  HTTP-01 on the machine's `:80` and kept in the testing bucket
  (`TESTING_SPACE`) under `certs/`, reused until 30 days before they end.
  One naming fewer hosts is issued again on that name's next `stack up`:
  each name's certificate from before the logs server names eight (the
  first ones named five), so each is re-issued once.
- **Servers** run at their `stacks/servers.json` pins, each its own
  systemd unit `edge-e2e-<server>` (the push daemons `edge-e2e-push-<daemon>`)
  logging to `/var/log/edge-e2e/<unit>.log`. `--with <server module>=<ref>`
  rebuilds one at a branch, tag or commit of its origin; the rates, push,
  referral and logs servers are `edge-rates-server`, `edge-push-server`,
  `edge-referral-server` and `edge-logs-server`.
- **API keys.** Once the servers answer, `stack up` registers, through the
  control server, the fixture's `app` pair (`e2e/fixtures/stack/apiKeys.json`,
  or the file `--api-keys` names), which the app's e2e build carries, and
  two pairs it makes for this stack alone and keeps only in its handle:
  `harness`, which creates and deletes accounts (the baseline check, `world
build` and `world verify`) and signs in to a secret world's (`world
capture`), and `cli`, which every `ctx.cli` session
  signs with. It then checks that the harness key creates and deletes an
  account. The `harness` and `cli` pairs are not in the repository, but the
  `app` pair is public, since the build embeds it before any stack exists.
  It is registered with the same rights as the other two, and a login server
  is reachable from anywhere, so anyone who knows a running stack's name can
  create accounts on it, and delete those they can sign in to, until it is
  taken down. A stack brought up before stacks made their own pairs (a
  version 2 handle) has none: a `cli: true` run, `world build`, `world
capture` and `world verify` refuse it, naming it.
- **The firewall** admits 80 and 443 from anywhere, and SSH only from
  Mason's relay. CouchDB listens on the machine alone: reach it with `stack
ssh <id> --forward 15984:5984 sleep 600`, then
  `http://admin:<the handle's couch.password>@127.0.0.1:15984`.
- **`stack ssh`** runs `@edge.app/mason`'s `mason ssh` to your machine with your work
  key. The words after the id are the command:
  `npm run -s e2e -- stack ssh <id> --forward 15984:5984 sleep 600`. A
  command with flags of its own follows a second `--`:
  `npm run -s e2e -- stack ssh <id> --forward 15984:5984 -- ls -la`.
- **Down** copies the logs back into `~/.cache/edge-e2e/stack-logs/<id>/`,
  destroys the machine (which frees its pair) and any other machine of yours
  labelled with the id, confirms each is destroyed, and deletes the local
  handle copy. It refuses a machine whose labels lack the id.
- **Reap** destroys, among your own machines only, a stack machine with no
  handle older than 2 hours (`EDGE_E2E_LEFTOVER_MS` overrides it, in
  milliseconds) and an image builder older than 2 hours. An up stack is
  left to its TTL or its `down`. `stack up` reaps first.
- **Ctrl-C** (or a SIGTERM, or closing the terminal) during `stack up` takes
  down what it made, waiting for a machine Mason is making at that moment,
  then exits 130 (143, 129). A second Ctrl-C or SIGTERM exits at once and can
  leave the machine to `stack down <id>` or reap; closing the terminal during
  the cleanup does not cut it short. `stack image` destroys its builder the
  same way.
- **The bucket** is `TESTING_SPACE`'s. The runner never makes or deletes a
  bucket.

### Adding a pool name

An admin makes the reserved IP in the pool's region and the `*.pNN` A record
with the testing team's DigitalOcean token, raises `POOL_SIZE` in
`stacks/names.ts`, and runs `mason address import '*.pNN.edgetest.co'
--account edge-test-team-api-key` with an admin target.

## Machine sizes

| Machine           | Size                      | Set by                                        |
| ----------------- | ------------------------- | --------------------------------------------- |
| A stack           | at least 4 cores and 8 GB | the settings `stackCores` and `stackMemoryGb` |
| The image builder | Mason's default           | the image is made from it                     |

Mason places a stack in the region of its address pair; the image builder
asks for the region of the pool's pairs, and a builder placed anywhere else
is destroyed and the image blocked.

## Compositions and builds

`npm run -s e2e -- build` answers the builds server's `e2e` build of the app, for iOS and
Android, for a composition of modules, building it once and reusing it from
any machine after that.

- **Modules.** `modules.json` lists every module a composition may name: the
  app (`edge-react-gui`), its libraries (`edge-core-js`, `edge-login-ui-rn`,
  `edge-currency-accountbased`, `edge-currency-plugins`,
  `edge-exchange-plugins`, `edge-sync-client`), its native modules
  (`react-native-monero`, `react-native-zano`, `zcash-native`) and the
  servers (`edge-login-server`, `edge-sync-server`, `edge-info-server`,
  `edge-change-server`), with where each is pinned and its pack project on
  the builds server.
- **The GUI ref** is `--with edge-react-gui=<branch>`, or the checkout's
  branch at its `HEAD`, which must already be on origin. The GUI always runs
  on a branch, and its `Masonfile.ts` must declare the `e2e` param.
- **`--with <module>=<ref>`** names a branch, tag or commit of any module in
  `modules.json`, or a published npm version (`edge-core-js=2.57.0`) of a
  library or native. Every module not named keeps the app's own version, and
  is never resolved, fetched or checked. Server refs are accepted and ignored
  here (they change only a stack). `edge-sync-client` is pinned through
  `edge-core-js`, so it needs `edge-core-js` named at a branch.
- **Identifiers and owners.** A ref's identifier is the ref with every `/`
  turned into `_` (`jon/fixLogin` → `jon_fixLogin`); its owner is the part
  before the first `/` (`jon`), or none for a shared branch such as
  `develop`. No branch name is assumed to start with anyone's name.
- **The composition's hash** is the SHA-256 of the GUI commit and each named
  app dependency's `<commit>`, `<commit>-p<pinsHash6>` or `npm:<version>`,
  sorted by module, with `production` added for a `--production` run.
  Servers are not part of it.
- **The module cache** (`cacheDir`, default `~/.cache/edge-e2e/modules`)
  holds one clone per repository and the worktrees runs make in them. Every
  checkout on the machine shares it, so every git command that writes to a
  clone (its objects, refs, config or worktrees) or reaches origin from it
  (a fetch, origin's `set-url`, a worktree's add or removal, the build
  branch's add, commit and push, a prune's delete) holds that clone's
  `edge-e2e.lock` for that one command, never across the npm, pack, Mason
  or stack work between commands. A fetch or push under the lock is killed
  once it goes 5 minutes with nothing arriving or leaving (a fetch and the
  build branch's push run with `--progress`, so one still moving says so at
  least once a second; a fetch runs without `--quiet`, which would silence
  it while its pack arrives), and after an hour in any case: a stalled one lets
  the lock go, and a slow one that still moves catches the cache up. git
  runs no automatic maintenance in the background, where it would outlive
  the lock; a fetch runs it under the lock instead, for up to 30 minutes,
  as best effort (a maintenance that fails or runs out of time is said,
  and the fetch stands; one that runs out of time is killed with its
  process group, so the gc it started stops too, and the
  `objects/maintenance.lock` the kill leaves is removed once that group is
  gone, so the next maintenance runs). The lock names the run (for `run`, the runner's
  run id, `<stamp>-<hex4>`; for `build`, `builds prune` and `stack up`,
  which have none, `pid-<pid>`), its pid and when that process started,
  the git it is running and, for a git with a time limit, when that git
  must end. Runs started at once, from one checkout or several worktrees,
  take turns on git: a waiting run looks again at least once a second,
  with jitter, for up to 10 minutes, or while the holder lives until 10
  minutes past the moment its git must end (so a slow fetch still within
  its hour never makes the others give up), and otherwise blocks naming
  the run that holds it. A lock is taken over when
  its process is gone (its pid is dead, or now names a process that started
  later, as after a reboot) and so is the git it ran; one waiter at a time
  takes over, and only the lock it found stale. The worktrees a run writes
  in are its own, labelled with its build branch's `<run4>` (the build
  branch's `build-<hash8>_<run4>`, a local pack's `<label>_<run4>`), made
  fresh and removed when done: their files first, with no lock, then git's
  removal of the rest under it. Each is locked in git naming the run's
  process, so a run that adds a worktree first removes those of runs that
  are gone (killed or interrupted before cleaning up), and those an older
  runner left unlocked once they have gone a day untouched. Every removal
  git refuses (of one whose `.git` is gone, among others) is said with
  git's reason, and the worktree is unlocked and its directory deleted. A
  worktree's label is never reused: a run that finds its label's directory
  there already fails as a harness error rather than share it.
- **One build per composition.** Runs of one composition on a machine
  build it once. A run that finds no complete build (no build branch, or
  with a module `--with` only branches with no complete builds) claims the
  composition
  (`<cacheDir>/claims/<key>/edge-e2e.lock`, the same lock; the key is the
  composition hash, or for a composition with no module `--with` its GUI
  ref, commit and app) and holds the claim until its build is requested:
  through its packs and push, or just the request. A run that waits for
  the claim waits while its holder's process lives, up to
  `buildTimeoutMinutes`, or that long past the moment a holder that packs
  names in the claim for the end of its packs and push (from their
  limits: for each level of packs, the longer of `buildTimeoutMinutes`
  for the builds server's packs and an hour for each local pack, then an
  hour for the push), then finds that build and reuses it or joins its
  run. A holder that fails records its error in the claim, and the runs
  that waited for it fail at once with that error, naming its run, instead
  of trying the same pack in turn (a run that comes to the claim after the
  failure did not wait for it, and does the work itself); a failure of the
  holder's own setup (its keys, this Mac's tools, its push access) is not
  recorded, so a waiter runs its own checks, nor is a failure of its look
  at whether the work is still to do (a fetch, a listing of builds or
  runs, a look at the dev Space), so a waiter looks itself and one run's
  network blip fails that run alone. A local pack holds a claim on its
  tarball (`<cacheDir>/claims/pack-<tarball>/`) from its first look at the
  dev Space through its upload, so two compositions that share a module
  pack it once. A tarball another machine uploads while a pack runs is
  used as already packed.
  A local pack's steps run for an hour in all at most, its claim names
  when that hour ends, and a run waiting for it waits up to an hour past
  that while its holder lives.
- **Packs.** Each named branch is packed once per commit (and pins), deepest
  first, named `<package>-<version>-<commit8>[-p<pinsHash6>].tgz` as the
  Masonfiles name tarballs, and recorded in the pack cache (`packs/` in the
  testing bucket), so any machine reuses it. A pack takes one of two
  paths:

  - **On the builds server**, when the commit's `Masonfile.ts` carries the pack workflow
    (declares the `pack`, `pins` and `pinsIntegrity` params, as each
    module's `paul/masonPack` and branches cut from it do). The runner
    requests a `build` run with `params: { pack: true, pins: "<sorted JSON>",
pinsIntegrity: "<sorted JSON>" }` on the module's branch (a tag or commit
    on its default branch). `pinsIntegrity` holds each pin's sha512, from
    the deeper pack's record or the registry, and the Masonfile checks its
    lockfile against it before any build command runs; it takes a pin only
    to another pack of the same package on balls.edge.app or that package's
    registry tarball. The runner joins the
    same pack already queued or running, and records the `upload` stage's
    output. This works from any machine, natives included, and needs no
    `DEV_SPACE`. A native pack run takes 10–15 minutes.
  - **Locally**, for a commit without the workflow: the runner runs the
    Masonfile's steps itself and uploads to the dev Space with
    `DEV_SPACE`; a native module packs this way only on a Mac with the
    Xcode, the Android SDK packages and the tools its recipe in
    `compositions/modules.json` names (`xcode`, `android`, `requires`), and
    anywhere else the build is blocked, naming what is missing. A recipe is a
    copy of the module's Masonfile `PACK`, and changes with it. A yarn
    library takes no pins, since yarn 1 locks no sha512 to check one with. `npm pack` runs the package's own scripts
    (`--ignore-scripts=false`, over this repository's `.npmrc`), and a
    tarball without package.json's `main` fails the pack before its upload.

  Within a level, every pack on the builds server is requested at once and waited for
  together, beside the local packs; the next level starts once all of them
  have settled. A pack that fails ends the build after its siblings'
  records are written. Each pack prints one line with its path (`mason run
<id>`, `local` or `cache`) and its time. A named version is pinned from
  npm with no pack. A named module the app already runs is dropped, with a
  line saying so.

- **Pins.** A packed tarball or named version is pinned in every dependency
  section that names the module except `peerDependencies`.
- **Peer ranges.** A version outside a consumer's `peerDependencies` range
  blocks before any work, naming the consumer; name a consumer branch that
  widens it, and both are packed, the native first.
- **The build branch** `e2e-build_<identifier>_<hash8>_<run4>` takes the
  identifier of the first module named by branch, in `modules.json` order,
  else the GUI ref's, and ends in a `<run4>` of four random base58
  characters (not the runner's run id).
  A branch of the composition already on origin is reused (one whose builds
  are complete first, else the newest, built under the claim, its run in
  flight joined); only with none is a new one pushed, under a new `<run4>`,
  by the run that holds the composition's claim, so runs on one machine
  push one branch and join its run, and runs on two machines that start one
  composition at once push two branches instead of racing on one. It is the GUI commit with the root pins (only `package.json` and
  `package-lock.json`, the body listing each module, ref, owner, commit and
  tarball or version), committed by this machine's own git identity (the
  runner sets no author; a machine with none blocks before any work) and
  pushed with a plain `git push` and this machine's own git credentials,
  which need push on EdgeApp/edge-react-gui (on a machine that rewrites
  `https://github.com/` to SSH, that is its SSH key). No token is used to
  push. The branch name holds the hash and the `<run4>`, so it is never
  force-pushed.
- **Builds.** With no app dependency named, the builds server builds the
  GUI ref itself; otherwise it builds the build branch. Either way the
  request sends `params: { e2e: true, production: <--production> }`, or
  `{ e2e: true }` alone for a Masonfile with no `production` param (Which
  app a run installs), and is made only when the branch has no `e2e` build
  of the run's app for that commit: a build of the other app, or one whose
  app Mason did not record, is never reused. A run already queued or
  running for the same commit is joined rather than requested again. The runner waits up to
  `buildTimeoutMinutes`, polling every 30 seconds. A failed run is a harness
  error naming the Mason run; a GUI ref without the `e2e` param is blocked,
  and so is a build of a store branch or `coinhub` itself, or of a build
  branch made from `coinhub`.
- **Nodes.** The runner names no Mason node, for builds or packs: each
  requested commit's Masonfile selectors decide where its stages run.
- **Prune.** `npm run -s e2e -- builds prune` deletes `e2e-build_*` branches whose
  tips are more than 14 days old, with the same git credentials. Tarballs and
  pack-cache records stay.

## The run

`npm run -s e2e -- run` runs one scenario of one test file of this checkout on
leased phones against a stack, and writes `<run dir>/result.json`. The runner
imports this checkout's `e2e/core/harness.ts` and loads the test file beside
it; a test file of another checkout blocks. In order:

1. The needs: the spec's surfaces, roles, apps, fixtures and secrets. The
   surface is `--surface`, else the first with a phone listed for each role
   whose model `models.json` names, held, free or excluded, else the first
   whose device classes the devices target lists. `--scenario` may be left
   out when the spec has one.
2. The checks, before anything is procured: the work target, and the
   testing secrets the run needs with each secret the spec declares, read
   with the tester key (Your Mason keys) from the one Mason project it sees.
   A missing one blocks, naming it, and so does a malformed
   `PUSH_FIREBASE_ADMIN` for a delivering stack the run brings up. Then the
   device pre-check, on the same listing of the devices server: a role with
   no physical phone of its class blocks at once (`no <class> on <target>`),
   and so does one whose every match is excluded, naming them, and one none
   of whose other matches has a model that `models.json` names. A phone that
   is only busy does not block here; the lease step waits for it. A
   `--stack` handle is read here too, and refused when its push mode is not
   the one the scenario's `stackOptions` ask for. A
   [secret world](../README.md#secret-worlds) is fetched from the testing
   Space by the checkout's pin, into memory only. One with no pin, blob or
   `expected.json`, a blob with another hash, and an `expected.json` whose
   `capturedAt` is not the blob's each block. Last, for a spec that
   declares `cli: true`, this checkout's CLI is built (`npm run build:cli`,
   `lib/edgeCli.js` and `lib/edgeEngine.js`) holding the checkout's `lib/`
   lock, as a process group a time limit ends whole, and the run keeps its
   own copy of the two files, so another run's build cannot change them
   under it; a build that fails, a checkout with no `config.json` or one
   whose `config.json` has no `corePlugins` (the CLI would see no world
   wallet), or a `config.json` that cannot be read, does not parse or does
   not fit the CLI's, is a harness error with `setupFailed.phase` `cli`, before
   any app build, stack or lease.
3. The composition's build, as `npm run -s e2e -- build` makes it (`--with`),
   and each app's id from it (App ids).
4. The stack: `--stack <stack id or handle file>` takes one already up
   (a stack id is read off your own machine, as `stack handle` reads it).
   Its handle is read again here, after the build, so a stack that went
   meanwhile blocks, and its push mode is checked once more. Otherwise the
   run brings one up with the composition's servers and takes it down at
   the end.
5. The fixtures the spec declares, restored through the control server. A
   secret world is sent with the request, without its credentials.
6. For each role, a lease (Devices). Each leased phone's model and OS, from
   Mason's listing (`model`, named by `models.json`; `platform`, and the
   major of `osVersion`), go into the handoff as `model`, `os` and
   `osMajor`. A phone that reports no OS version blocks, since its golden
   keys cannot be formed. One whose model `models.json` does not name is
   never leased (Devices, **Matching**).
7. The scenario's pinned goldens for each leased phone's class, model and OS
   major, and one other device's image for each checkpoint it has none for,
   fetched into `<run dir>/goldens-in/` (Goldens). Then, for each
   phone, the build: downloaded from the builds server
   once per build id into `buildsDir`, within an hour (holding
   `<buildsDir>/<id>/edge-e2e.lock`, which another run waits for until
   half an hour past that hour, so runs installing one build at once
   download it once; Mason's library writes `<file>.part-<uuid>` and renames
   it once whole, and a later run removes one that a killed run left). The app and
   the other Edge app are uninstalled (any answer but a lease or key refusal
   or a Mason outage, as for an app that is not there, is printed and
   passed over), then the build is uploaded to the phone's node and
   installed, so a phone that holds a newer
   build takes the run's alike. Then `clearState`, the stack link
   `edge://e2e/stack?name=<pNN>`, a wait for "Test stack set" (the link is
   opened up to three times; a "Test stack not set" refusal, from an app
   that still holds a login after `clearState`, stops the run at once as a
   harness error, with no other try), and a kill and a launch (each retried
   once after a re-attach, as a new call).
8. The handoff to the harness's `runScenario`, which attaches each phone
   with the installed build as its `appFile` and writes `result.json`. A
   stray rejection in the scenario is that run's harness error. A spec that
   declares `cli: true` gets a CLI session on the stack for `ctx.cli`
   (`edgeCli.ts`), opened before the scenario (a session that cannot be
   set up, its home, the bundle's copy or `cli.log`, fails the `cli`
   phase): a private home under `/tmp`, short enough for
   the engine's socket path, holding the stack's own `cli` pair, from its
   handle, as `keys.json` and as `.edge-cli/stacks/<name>.json` (where
   `--stack` reads a stack's pairs), and the checkout's `config.json`
   plugin settings; a private
   copy of the bundle in an `e2e-cli-*` directory under the checkout's
   `lib/`, so its requires resolve from the checkout's `node_modules`,
   never through a shared `/tmp`; and `<run dir>/cli.log` (mode 0600),
   each call written whole with its answer and exit, one call at a time,
   with every secret the runner knows, each value of 8 or more characters
   the call passed, each sessionId and each key field (`pin` among them)
   hidden. Each call passes `--timeout=270`, a little under the runner's
   5-minute limit on a call, so a request the engine is still working on,
   waiting on a slow stack, gets nearly that whole limit instead of the
   client's 120 s default before it is answered `REQUEST_TIMEOUT`, which
   `cliOk` counts as the product's failure. When the scenario ends, before the
   stray listeners come off, the session's engine is stopped and waited
   for (ended by its pid when the stop fails, killed when it is still there
   after the engine's own shutdown bound plus ten seconds, about four
   minutes; only a pid `ps` shows running this session's engine bundle is
   ever signalled, and one `ps` cannot describe is waited for and left),
   its logs are kept, redacted, in `<run dir>/cli-engine-logs/`, and its
   home and the bundle's copy are removed, whatever failed before. A run
   ended before that (by any signal) leaves its session, and its
   detached engine, which keeps a signed-in account syncing with the stack:
   each home names the run that opened it (`e2e-owner.json`: pid, start,
   bundle copy, stack). The one session a signal does end is that of the
   [check after a lane](#after-a-lane-on-a-secret-world). Every CLI build reaps first, before it reads the
   checkout's `config.json`, so a build step 2 refuses still reaps: every
   one of this user's homes whose run is gone, judged as a lock's holder
   is. Runs that start together claim a home first, by renaming it to
   `<home>.reaping-<pid>` (one rename wins; a home a live reaper holds is
   skipped). When the owner file names a stack and a `lib/e2e-cli-*` copy
   of this user's, the reaper asks the session's engine to stop as `close`
   would (`--no-spawn engine-stop` with the session's own bundle, home and
   stack, so it needs no `ps`). It then sends SIGTERM to the engines `ps`
   shows running that session's bundle and waits for them as above. Last it
   removes, in order, the path the session was opened at if a shutting-down
   engine re-created it, the bundle's copy when it is such a copy, and the
   home. A home that cannot be reaped is said and passed over, so the sweep
   never fails a run.
   `ctx.freshAccount` (`freshAccount.ts`) makes its account with that session
   and then calls the stack's `POST /login/ipValidation`. For an `enforce`
   account it first has the CLI's engine running, with `engine-status`. Then
   it signs the new account out within 25 s of calling `create-account`,
   before core's first sync of it, and in again by PIN, whose reply holds the
   token that keeps later syncs out of the access log. A step that fails is a harness error naming
   the step, never the password or PIN. Calls made at once run one after the
   other, since the steps share the CLI's one saved session
   (`e2e/README.md`, Fresh accounts).
   `ctx.oneRunSeed` (`oneRun.ts`) makes a wallet with that session and reads
   its seed with `get-display-private-key`, which `ctx.cli` refuses. The seed
   is remembered before anything else is done with it, to be hidden and to be
   searched for, as a one-run private key is (below), and
   `cli.log` hides the answer's `key` field in any case. A failed command is a
   harness error naming it, never its answer (`e2e/README.md`, One-run seeds).
   `ctx.oneRunPrivateKey` (`oneRun.ts`) opens a second session of the CLI
   with the scenario's first call, whose answers `cli.log` never holds, and
   makes a throwaway account in it with `freshAccount.ts`. It leaves out that
   account's `POST /login/ipValidation`: nothing else signs in to it, and a
   `bypass` restarts the login server, which the phone may be using. The
   session closes with the scenario's own. Each key is remembered twice, to be
   hidden and to be searched for (`rememberRunKey`), and `findRunKeys` reads
   every file of the run directory for it once `result.json` is written, or of
   the lane's directory once `lane.json` is, also before the exit after a
   signal (`e2e/README.md`, One-run private keys).
   `ctx.standingKeys` (`standingKeys.ts`) reads a stored key of the type from
   the testing Space's private `standing-keys/` objects, made once from the
   Maestro suite's tester accounts (`testerConfig.json`), with the signed
   `getObject` only. It remembers the key object for redaction, turns the
   session's answers off (`withholdAnswers`: from then on `cli.log` holds
   each command and exit code, with the value of each flag in
   `WITHHELD_FLAGS` as `<withheld>`, and no engine log is kept), and imports the
   key with `create-wallet --keys=@env`, the JSON in `EDGE_CLI_WALLET_KEYS`.
   A missing or malformed key blocks; a failed command is a harness error
   naming it, never its answer (`e2e/README.md`, Standing keys).
   For a spec with `showsKeys: true`, the phone is attached with
   `artifacts: 'none'` and `discardReports: true` (`NO_CAPTURES` in
   `devices.ts`), so Mason keeps nothing of a step that fails with a key on
   the screen. In a lane with such a scenario, or one with `photos: true`, the
   setup of every scenario captures nothing too, since the app of the one
   before may still be up. Once the scenario has ended, and before the phone
   is let go, a run and a lane stop its app (`hideKeys` in `apps.ts`), within
   `HIDE_KEYS_MS`, 30 seconds, also on a signal. The scenario's calls are
   refused first, and an attach that Mason does not answer is sent up to
   three times. An app that does not stop is a harness error that names the
   phone. A lane whose lease was lost leaves the phone alone, and says that it
   may still show a key.
   For a spec with `photos: true`, `ctx.photoLibrary` (`photos.ts`) adds the
   scenario's images with `addMedia`. The phone is attached with
   `NO_CAPTURES` as well, so a failed step saves
   nothing of a picker that shows other people's pictures. As soon as the
   scenario has ended, and before anything else is cleaned up, the runner
   takes the phone over (`takeOver` in `masonOutage.ts`: the scenario's calls
   in flight are waited for, up to `TAKE_OVER_MS`, 30 seconds, and any other
   is refused). Then it cleans all the scenario's phones at once, each for up
   to `CLEAN_MS`, 100 seconds, whatever becomes of the others. It selects the
   images by their marks in Photos (iOS) or by their file names in Files
   (Android), deletes them only when the count the phone shows is theirs,
   looks through the whole list that they are gone, and presses Home.
   `photos.json` records each image as `pending`, `added`, `removed` or
   `left`, and why it is left: `not found` or `not deleted`. Every image not
   shown to be gone is a harness error that names it, and so is a phone that
   may still show its pictures. The removal itself never throws, so the
   phones are released and the stack goes down whatever fails in it. Nothing
   ever clears a phone's library.
9. With `--accept-goldens <checkpoint>…`, the named checkpoints' candidates
   go into the run's stage and their pin files are rewritten in the
   checkout (never committed).
10. Every lease is released, in reverse order, and a stack the run brought
    up is taken down, whatever happened. After a scenario on a secret world,
    the app is cleared first (`clearState`, or an uninstall when that fails),
    so the phone's next holder finds no sign-in; when both fail, the run is
    a harness error. A SIGINT (Ctrl-C), a SIGTERM (a
    job's time limit) or a SIGHUP (a closed terminal or SSH session) mid-run
    does the same at once, says so, and exits 130, 143 or 129, with
    `result.json` written first: a `harness-error` whose reason is
    `interrupted by SIGINT` (or the other signal), after the reason a secret
    world's app could not be cleared, if it could not. An outcome the run had
    reached before the signal (the scenario ended, or a setup step broke)
    keeps its own status and reason. A signal while goldens are accepted
    lets the checkpoint in hand finish and starts no other: `result.json`
    has the reason in `runner.acceptInterrupted`, and `runner.accepted`
    lists each golden whose pin file was rewritten. No later step of the
    run starts, and no
    lease is asked for; one asked for already is waited for and released. A
    stack still coming up is taken down too: the bring-up stops, makes no
    machine after the signal, and a machine Mason is making at that moment
    is waited for and destroyed. A second Ctrl-C or SIGTERM exits without
    waiting, which can leave the leases and the stack behind; closing the
    terminal during the cleanup does not cut it short. The same signal again
    within a second is the first one delivered twice (the terminal sends
    Ctrl-C to npm and the runner, and npm forwards it), and is ignored. The
    cleanup runs once, so the run's own end never repeats it, and the
    handlers come off when the run ends by itself. A SIGKILL skips it: the leases lapse after
    their lease time, and the stack stays up until its TTL, or, when it had
    no handle yet, until your next `stack up` or `stack reap` more than two
    hours after its machine was made.

The runner merges its own `runner` object into `result.json`: `devices`
(role → device id, lease id, class), `apps` (app kind → the app id it
used), `setupFailed` (`{ phase, role, device }`
when setup broke, and not when a signal ended it: `cli`, `build`, `stack`, `stopApp`, `restore`, `lease`, `installApp`,
`clearState`, `stackLink`, `launch` or `handoff`), `accepted` and
`acceptInterrupted` (step 10), and `masonOutage`. When
setup fails before the harness runs, the runner writes `result.json` itself.

A run by itself does not check whether a secret world's accounts sent anything,
and says so. A lane does.

**Mason outages.** A call that is safe to send again (a listing, a lease, a
renewal, an attach, an uninstall, a read, a release) rides out
`DAEMON_UNAVAILABLE`, `PEER_UNAVAILABLE`, a gateway's bare 502, 503 or 504,
or a lost connection for up to five minutes, backing off from 2 s to 30 s.
An unknown host or a refused certificate fails at once, and a certificate
that does not match the pin blocks. Once one call has waited out the five
minutes, the next fail at once, and a release waits 30 s. A step (a tap, an input, a launch, an install, a link) is never sent
again: the run is a harness error, with `runner.masonOutage`
`{ code, call, during }`. An outage that setup recovered from (a launch that
worked on its second try, say) is only said in the run's log: it sets no
`runner.masonOutage`, the run's status is the scenario's, goldens can be
accepted, and the scenario's calls wait out an outage in full again. Each
command and install carries a request id of its own, which a retry of a
dropped connection reuses, so Mason runs it at most once.

The builds server has a ride of its own: its lists and looks wait out an
unknown host, a lost connection, a 502, 503 or 504, or a silent master for up
to five minutes. A build or pack request does not wait: a 502, 503 or 504 to
it is an error at once, and one whose answer was lost is looked for before it
is asked for again, once. Mason lists a requested run only
once it has fetched the repository, so when the look comes too early the
same commit is built twice; either run's builds serve. A test machine is
never asked for twice: a create that failed in any way is an error.

## A lane

`npm run -s e2e -- lane run <lane> --surface ios-app|android-app [--run-dir <dir>]`
runs the scenarios of one lane of `e2e/lanes.json`, in order, on one build,
one stack and one leased phone, through one Mason client, with the app
installed once:

1. The lane and its specs. An unknown or empty lane, one that breaks a lane
   rule (`e2e/README.md`, Lanes), a `with` that names no known module, a
   scenario without the surface, a surface that needs several phones, and
   scenarios that need different phones each block here, before the lane has
   a directory.
2. The testing secrets, the lane's secret worlds, each fetched once, and the
   device pre-check, as for a run.
3. The checkout's CLI, when a scenario calls it, and the app, built with the
   lane's `with`. Each is made once and serves every scenario, so a branch
   that moves during the lane does not change the app under test.
4. One stack, in the lane's push mode, with the lane's `with`. Mason fixes a
   stack's end when it makes it: a lane's lasts two hours.
5. Each scenario as a run on that stack (The run). The phone is leased once,
   and the app is installed by the first scenario whose install succeeds, and
   again by the one after a scenario whose `clearState` broke.
   Each one after that stops the app the last one left running, so it cannot sync into a world while it is restored, and then
   restores its fixtures, clears the app and links it to the stack like any
   run. A scenario that does not pass does not stop the next, but for three:

   - one that ends before the lane has a phone, so a phone is waited for once;
   - one after which the phone's lease has ended (an admin released it, say).
     Its app is still signed in to the lane's stack, on a phone the lane can
     no longer reach to stop it;
   - one that a stray error (a rejection nothing awaited, a throw from a
     timer) ended and whose own code still runs three minutes later. The next
     one starts only once that code has stopped, since it would share the
     stack with it.

   The rest are then recorded as `not run`, with its status, or as a
   `harness-error` when the lease ended.

   `ctx.freshAccount({ shared: true })` makes one account for the lane, at
   its first call, and signs each later scenario's CLI in to it by password.
   The lane holds it in memory only, never in `lane.json`, and drops it after
   a scenario that does not pass, so the next call makes another.

6. After scenarios on secret worlds, the app is stopped, its data cleared
   (`clearState`, or an uninstall when that fails) so the phone's next holder
   finds no secret account's sign-in on it, and the phone released, and the
   lane [looks for spends](#after-a-lane-on-a-secret-world).
   The lane's status is taken after that. A spend, or an account nobody could
   read, makes it a `harness-error`, unless a scenario still counts as
   `failed` after the check.
7. The phone is released, if it has not been, and the stack is taken down, unless a scenario
   `failed`. Then the stack stays up, and the app on the phone is stopped
   before the release, so it cannot sync into a world a re-run restores. When
   the lease has ended, or the app could not be stopped, the stack comes down
   all the same.

After a scenario that ended as a harness error, whose own cleanup a stray error
or an outage may have cut off, the lane puts the phone back itself: the
notifications away, the home screen up, and no recording left running.

Images a scenario added to the photo library are removed before the next one
starts. An interrupted `lane run` removes them before it exits, then stops an
app that shows a key or a seed, and starts no other scenario. `lanes run`
passes a Ctrl-C on as a SIGTERM, which a lane that is already doing so takes as
the same interrupt; a second Ctrl-C, or a second SIGTERM, exits at once and can
leave the images, or the key on the screen.

A stray error that comes while no scenario's own code is running, in a build,
a bring-up or a scenario's set-up (restore, install, link) say, ends the lane
as a harness error. Steps 6 and 7 follow once the step it broke has stopped, or
after three minutes. Any other ends only its scenario.

A lane runs to its end, and lets go of its phone and stack, even when nobody
reads its output any more (it was piped to `head`, say).

**A failed lane's stack is kept**, so that scenario can be re-run alone on
it before its `expiresAt`, with a `--with` for each entry of the lane's:
`run e2e/tests/<spec id>.e2e.ts --scenario <s> --surface <s> --stack <id>`.
Take it down with `stack down <id>` when you are done.

The lane's directory is `--run-dir`, else
`<runsDir>/lane-<name>-<surface>-<start>-<hex>`. Each scenario's run
directory, with its `result.json`, is in it as `<spec id>-<scenario>`, the id's
slashes turned into `_` (`platform_stack_servers-prices`), and so is
`lane.json`, written when the lane starts, once its stack is up and after each
scenario, with every secret hidden:

- `lane`, `id`, `surface`, `with`, `startedAt` and `minutes`, elapsed;
- `label`, its phone's lease label, which no other run has;
- `status` and `exitCode`, only once the lane has ended. The status is the
  worst of its scenarios', of what stopped the lane, and of the
  [check](#after-a-lane-on-a-secret-world)'s: `failed`, `harness-error`,
  `blocked`, `needs-review`, `unbaselined`, then `passed`. The exit code is
  that status's;
- `reason`, when the lane itself stopped: in steps 2 to 4, with no phone,
  with its lease ended, with a scenario that did not stop running, or on a
  stray error that came while no scenario's own code ran, in a scenario's
  set-up say. When the lane is a `harness-error` and the check holds wallets
  against it, those too;
- `stack`: `id`, `name`, `expiresAt`, and `kept`, true when the lane ended
  and left it up (a scenario failed, or it could not be taken down);
- `phone`: `id`, `class` and `os`;
- `scenarios`: each one's `id`, `status`, `reason`, elapsed `minutes` and
  `runDir`. One that has not ended has no `status`: the one a lane was in when
  it died, or when a stray error ended it, can have none, as those after it
  have none. One the lane stopped before in step 5 has a status, a `reason`
  that starts `not run: ` and no `runDir`. One that took funds has its
  `fundsFolder` in the [escrow](#escrow);
- `unspent`, after scenarios on secret worlds: each wallet's `world`, `role`,
  `wallet`, `type` and `answer`, with `sent` or a `reason`.

### Once a day on a surface

A lane with `funds: true` asks the fund pool for its `budget` right after its
secrets are read, before any build. It is `blocked` when it already ran on that
surface on this UTC day, when the pool's day or month has nothing left, when its
engine is not ready, and when no answer comes. `run` checks all but the first, so
a failed scenario can be tried again on the kept stack.

`--release-candidate`, on `lane run` or `lanes run`, runs the lane again on the
same day.

**The limit is at midnight UTC.** The pool enters the return of a lease under the
lane's name, on the day it happens. So a lane that leased before midnight and
gave the wallet back after it has used up the new day too, and says so. When you
see that it did not run on that day, pass `--release-candidate`. What a way home
or a sweep enters for a folder, its sends, its swaps and its keys, never uses up a
lane's day.

### After a lane on a secret world

Nothing may spend from a [secret world](../README.md#secret-worlds). The lint
refuses what it can see in a spec, and this check looks at the chains for the
rest. With the app stopped and the stack still up, each wallet of each account
gets one answer. `SPEND_READERS` (`spendReaders.ts`) says how its chain is read:

- An EVM wallet by its count of sent transactions, from the chain's public RPC
  servers (`evmRpcServers`, Settings). The count is read at a block stamped at
  least a minute after the app stopped, five of Ethereum's blocks, so what the
  app sent last has been mined into it however far the server lags. A server
  is given a minute more to have such a block, asked every 3 s, before the
  other is asked. A count above the captured one is a spend; one mined later
  is found by the next check.
- Any other by its history. The world is restored again, and one CLI session,
  signing with the stack's own `cli` pair as a scenario's does, signs in to
  every account with such a wallet. They sync together, for at most
  5 minutes each and 20 in all. Then each one's transactions are read, of the
  coin and of its tokens, from two hours before `capturedAt` to a day after
  now: a transaction is dated by its block, whose stamp may trail the real
  time or lead it by up to two hours. So an account's last send before its
  capture must be older than two hours, or each check finds it. If a read
  fails after a spend was found, the spend stands. Its `cli.log`, in
  `<lane dir>/unspent-<world>/`, holds the commands and not the answers, which
  name addresses nothing could hide.

| Answer            | Means                                                      | Scenarios that asked for the account        | The lane        |
| ----------------- | ---------------------------------------------------------- | ------------------------------------------- | --------------- |
| `unspent`         | it was read, and sent nothing                              | none changes                                | no change       |
| `spent`           | it has sent `sent` transactions since the capture          | each becomes a `harness-error`              | `harness-error` |
| `unread`          | its history could not be read, or nothing could be checked | each `passed` one becomes a `harness-error` | `harness-error` |
| `could not check` | both RPC servers of an EVM wallet's chain failed           | none changes                                | no change       |

The lane changes whichever scenario asked for the account, and even when none
did. A lane stays `failed` only while a scenario still is after the check: a
scenario that failed on an account that spent becomes a `harness-error`, and
its stack is not kept.

Every wallet is `unread`, with no check, when the app could not be stopped or
cleared, the phone's lease has ended, or what a stray error ended may still run. `could not
check` changes nothing because those servers are public, and a spend it
missed is not lost: the next check compares with the same captured count. A
scenario changed here says the wallet and its earlier status in its `reason`,
in `lane.json` and in its own `result.json`. A scenario that left no record of
its accounts (`accountRoles` in `result.json`) counts as having used them all.

Every lane that runs a scenario on a world that was spent from finds that spend
again, until the world is captured again (`world capture`).

A stray error during the check cuts it off: it starts no other call, and its
waits end. What it read by then stands, a spend above all, and the rest is
`unread`. A check that has not ended three minutes later has its CLI session
ended before the stack goes, and the lane's later secret worlds are not
checked: their wallets are `unread`.

Ctrl-C, SIGTERM or SIGHUP during the check kills its CLI session's engine and
removes the session's home, which names the account
([Secret worlds](../README.md#secret-worlds)), before the lane ends with no
`status`.

### Several lanes

`npm run -s e2e -- lanes run --lanes <lane>,… --surface ios-app|android-app [--parallel <n>]`
runs several lanes at once, each a `lane run` in a process of its own, with
its own stack and phone:

1. Every lane is checked as in step 1 above. One that cannot run, or is
   named twice, starts none of them.
2. The stack image is made if it is missing (`stack image`), once, before
   the first lane. If that fails, no lane starts.
3. The phones are listed. At most as many lanes of a phone class run at
   once as it has free phones, not counting excluded ones or ones whose
   model `models.json` does not name, and at least one, which waits for a
   phone as a run does. `--parallel` caps them all. When a lane has waited in vain and no other of its class is running, the phones
   are listed again. With none free, the class's other lanes are `blocked`,
   `not run: no free <class> on <target>`, with no stack and no `lane.json`,
   so one command waits for a class once. The other classes' lanes go on.
4. The lanes start in the order given. One whose class has no phone left
   does not hold up one whose class has. Each line a lane prints is shown as
   `[<lane>] …`.
5. At most four ended lanes keep their stacks, since every developer shares
   the pool's names. A later one's is taken down before another lane starts
   in its place, and its `lane.json` then says `kept: false`.

Ctrl-C (or SIGTERM, or the SIGHUP of a terminal that closes) starts no more
lanes and ends those that run, which first remove a scenario's images and stop
an app that shows a key or a seed. For up to four minutes
(`INTERRUPTED_WAIT_MS`) the command waits for them and then lets go of each
one's phone and stack, as for any lane whose process ended early (below), even
when the Ctrl-C also ended the `tee` its output goes to. Those lanes count as
harness errors, so it exits 3, or 1 when a lane had already failed. It touches
no other lease or stack. A `lane run` of its own that is interrupted lets go of
neither, unlike a `run`, since its scenarios leave the phone and the stack to
the lane: its phone stays leased until the lease's window ends, and
`stack status` lists its stack.

The last lines give each lane's status, minutes and `lane.json`, which is in
`<runsDir>/lanes-<surface>-<start>-<hex>/<lane>/`. The exit code is the worst
lane's. A lane whose process ended with no `status` in its `lane.json` counts
as a harness error. The phone leased under the `label` it names is released
and the stack it names is taken down, both before another lane takes its
place. When it names no stack, the lane may have left one that was still
coming up: `stack status` lists it.

## Escrow

A scenario with `funds: true` puts real money on wallets that die with its
stack. So the keys of each such wallet are in a private bucket, the escrow,
before any money moves, and stay there until the money is home:

```
open/<UTC time>-<lane>-<surface>/run.json
open/<…>/<wallet type without "wallet:">/<n>-<URI-encoded name>.json
swept/<…>/run.json
stuck/<…>/…
```

There is one folder for each scenario. `run.json` is written first and never
holds a key: it says what each key is, what was paid to it, and what the
scenario sent and swapped. Every write is read back. **Only the
[fund pool](../fundPool/README.md) brings money home**, through its `recover`
route, and a key is deleted only on that route's word for that very key. A
folder whose keys are all gone moves to `swept/` as its `run.json` alone.

### Bring home what is left

```sh
npm run -s e2e -- escrow sweep --dry-run
npm run -s e2e -- escrow sweep
```

A command brings its own folders home as it ends. What a crash, a failure or a
hold left there is for `escrow sweep`. It works on all folders at the same
time, sends the pool no request after 45 minutes, also no repeat of one, and
leaves the rest for the next sweep. The last request can take 50 minutes, so a
sweep ends after about 95. `--dry-run` says what it would do, changes nothing and
does not call the pool. `--since <ISO>` takes only the folders from that UTC day
or time on, and blocks on a day that does not exist.

**When it takes a folder.** An hour after the folder was opened. But a folder
whose `run.json` has neither `ended` nor `unread` is passed over until it is
three hours old, since nothing tells a scenario that still runs from one that
died. In a lane the stack is gone after two hours, and what can outlast it is a
wait for the pool, of about an hour. **Nothing ends a scenario by the clock**: a
`run` that you hold open for more than three hours, in a debugger say, can be
swept, and its wallets emptied.

**What it says of a folder:**

| It says                   | Meaning                                                                                                                        |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `swept`                   | all is home, and the keys are deleted                                                                                          |
| `held until <time>`       | the pool was asked, and more money may come, so the keys are kept: [below](#what-holds-a-folder)                               |
| `left: <reason>`          | tried, and not finished. Another sweep tries it on the next UTC day                                                            |
| `moved to stuck/`         | three UTC days did not finish it, or only a person can: [below](#a-folder-in-stuck)                                            |
| `not touched`             | its `run.json` is missing, cannot be read, does not fit its files, or has no real date; or a key file holds no key. Look at it |
| `not finished`            | the escrow itself failed. Sweep again                                                                                          |
| `passed over`             | it is too young, or had its turn today                                                                                         |
| `left for the next sweep` | the time was over, or the pool is down. That counts as no try                                                                  |

After `Not all came home` stands why money can still be on a key. `reason` at each
key in `run.json` is what the pool last said of it. Of a folder that is `not
touched` the pool got nothing, but for one with a key file that holds no key: its
entries may be in the ledger by then, and its first 50 keys may be home.

It exits 0 when nothing is left to do but what is held or passed over, 1 when a
folder is left or the ledger refused an entry in this sweep, 2 when the pool is
down, a secret is missing or the escrow refuses a listing, and 3 when the harness
failed.

The pool takes 50 keys in a call. No key of a folder is deleted before the pool
has answered for all of them, so a sweep whose time ends in between leaves every
key for the next one.

### What holds a folder

No key of a folder is deleted for 72 hours

- from a swap whose payout nobody saw arrive;
- from an outgoing transaction that nothing explains, since it may be a swap;
- from any other one that no block had as the scenario ended, since the chain can
  still drop it: `<txid> was seen in no block`;
- from the scenario's end, when the pool is done with a wallet that it had paid,
  and more than a hundredth of that money, a payment with no sure answer
  included, is neither home, nor seen by the peer to
  leave, nor still in the wallet as dust or as what
  Solana's plugin keeps in it:
  `key <n> got more than came home or was seen to leave it`. The rest may have been
  swapped. The same is said when the pool did bring it home and its answer was
  lost, and then it ends with the 72 hours, too;
- from a transaction of a leased wallet that may be another holder's, since only
  its date tells them apart: `unclear` in `run.json`, and never in the ledger;
- from the folder's start, when the scenario could not read all its wallets, or
  died, whatever `run.json` has of payments. Also when its end was not seen
  whole: the time was over before the list of its wallets was gone through, its
  own code still ran as they were read, or the process died as it waited for a
  late key to be in the escrow. `unread` in `run.json` is an empty list then. A look for money that failed within the time holds
  nothing by itself. At a wallet of the pool's types that came late, or at one of
  another type that only a new sign-in lists, it is a harness error: `run.json`
  has `ended` with `passed: false`. At one of another type in the first session's
  list it is none. The scenario can pass, and only `unseen` and the output say
  that nobody looked there.

`run.json` names the transaction, or has `isShort: true` at the key, with what is
known to have left it in `left`.

A held folder has one turn on a UTC day, after all that can be finished, and that
is no failed try. An answer of the pool on its keys uses the turn up. One that is
`busy`, `wallets loading`, `out of time`, `sent, not confirmed`,
`wallet on hold`, `no price` or `request id reused` does not: the sweep asks
again within its 45 minutes, and so does the next sweep of that day. Nor does a
turn in which the pool did not answer for every key. The first sweep after the 72
hours goes by the pool's answer, like for any other folder. What comes later
still is on a wallet that the pool's account keeps: see
[money that comes late](../fundPool/README.md#money-that-comes-late-to-a-worn-out-wallet).

### What the ledger can lack

What a scenario sent and swapped is entered in the pool's ledger from
`run.json`. The ledger lacks a cost in these cases, and the output says so:

- **`its cost is not in the pool's ledger`**: the pool refused the entry for
  good, or did not take it on three days. `run.json` has it as `refused`, with
  the code. It is said once and keeps no folder open. A person can enter one that
  was only not taken, with the pool's `record` route. One with the code
  `bad request` gets the same answer there, and stays out of the ledger: the
  pool's settings lack its currency, or it costs more than a whole day's cap.
- **`its wallets were not all read`**: the scenario died, or could not read a
  wallet at its end. What that wallet sent or swapped may be in no entry.
- **`its end was not seen whole`**: each wallet was read, but the time was over
  before their list was gone through, or the scenario's own code still ran. What
  it sent or swapped last may be in no entry.
- **`its spread is not in the ledger`**: a swap was entered as a send. The peer
  could not read what the phone saved of it, or one of its currencies is not the
  pool's, or it was a send through a swap partner. `run.json` has
  `spreadMissing` at the entry, and `savedType` when the type is known.
- **`its fee is not in the ledger`**: a payment that came in may be the phone's
  sweep of a one-run key, or something else. While a wallet is unread, nobody can
  tell.

`unseen` in `run.json` lists the types of wallets, none of them the pool's, that
nobody could look whether they got money, those that had not synced among them.

### A folder in `stuck/`

`escrow sweep` lists these folders by name, on every run, and never reads them.
The keys are still there. `run.json` has the reason, under `stuck` and at each
key:

- `not a wallet type of the pool`: the pool's settings lack the chain. Add it. Or
  bring the money home by hand, and then the key is
  [kept for good](../fundPool/README.md#a-key-that-is-kept);
- `no seed or key to import`, `the import has another format or coin type`: see
  [a key that is kept](../fundPool/README.md#a-key-that-is-kept);
- `empty, and not known to be swept`: a one-run key, [below](#a-one-run-key-that-stays-empty);
- any other: a code of
  [the pool's](../fundPool/README.md#when-a-request-fails). Mend what it says.

Once the cause is mended, try that folder alone, which has no limit of days. Never
do that for a key whose money a person moved by hand, since the sweep deletes a
key that is empty:

```sh
npm run -s e2e -- escrow sweep --stuck <folder>
```

A `wif` that waits needs this every few days, since the pool does nothing by
itself for it.

### A one-run key that stays empty

The phone sweeps a one-run key itself. When the scenario ended before that sweep
was in a block, or the pool gave no sure answer to the payment, the pool can only
say that the key is empty now. The chain could still drop the sweep, or the
payment still arrive. So no command deletes such a key. Look up the key's
`address` from `run.json` in a block explorer:

- **What was paid to it left it, in a transaction that is in a block:** the money
  is home. Delete that key's file in the bucket by hand, and the whole folder
  when it was the last key.
- **It was never paid,** and the pool's `budget` lists no open payment that may
  be this one: the same.
- **Anything else:** `escrow sweep --stuck <folder>`, again every few days.

A key that `run.json` names and that has no file counts as finished.

### A command's own way home

A `run`, a `lane run` or a `lanes run` brings its folders home last: after the
result is written and its files were searched for keys, with the phone, the stack
and its place in `--parallel` let go. It asks for each key once, and ends after 30
minutes. What is not home then stays under `open/`, and the output names it. That
is no failure of a test. So a Ctrl-C at that point changes no result, and
`escrow sweep` finishes the folders.

It asks the pool for at most 52 leases at once, since the pool's service takes 64
connections. A return that one of its own scenarios began, and that has no answer
yet, is one of the 52. With more than that the output says so, and the others
wait for their turn. Those that got none in the 30 minutes are a `harness-error`
of a lane or a run that had passed. None is lost: the pool takes each back by
itself, at the latest an hour after it was lent. Start fewer scenarios that lease
in one command.

`lanes run` starts each lane that takes funds with `--leave-funds`, which leaves
the folders to its caller, and brings them all home together at its end. A lane
that died, and an interrupted `lanes run`, leave theirs to `escrow sweep`.

The keys of a scenario that did not pass stay in its folder, whatever the pool
says, until an `escrow sweep`. That goes by the scenario's own outcome and the
reading of its wallets. What the run finds only after that, such as a Mason outage
or a key left on the phone's screen, changes the result and not the way home.

A Ctrl-C during a scenario reads no wallet and brings nothing home. It asks the
pool once to take the scenario's leased wallets back, for 10 seconds at most, and
leaves the folder to `escrow sweep`. When it comes as the wallets are read, it
waits as long for the keys that are on their way into the escrow. What is in a
wallet that came late is lost with the account when its key was not found by
then, or is not there after those 10 seconds.

### Set the escrow up

Once, by a person:

1. Make a private bucket for the escrow alone, and a Spaces key that is limited
   to it.
2. Put `E2E_POOL_URL`, `E2E_POOL_KEY` and `E2E_ESCROW_SPACE` into the Mason
   project of the [testing secrets](#secrets). A client key of the pool is made
   as in [its README](../fundPool/README.md#client-keys).
3. Set the rule that deletes what is under `swept/` after 30 days. The bucket's
   own key cannot do that, so give a full-access Spaces key for this one
   command. It is stored nowhere:

   ```sh
   read -r 'EDGE_E2E_SPACES_KEY_ID?Key id: '
   read -rs 'EDGE_E2E_SPACES_SECRET?Secret: '
   export EDGE_E2E_SPACES_KEY_ID EDGE_E2E_SPACES_SECRET
   npm run -s e2e -- escrow setup
   unset EDGE_E2E_SPACES_KEY_ID EDGE_E2E_SPACES_SECRET
   ```

   It stops when the bucket has any other lifecycle rule, since a write replaces
   them all.

4. `npm run -s e2e -- secrets check` lists the three as `present`.
5. Run the [selftest](#try-it-with-real-money) once.

### Try it with real money

```sh
npm run -s e2e -- escrow selftest --stack <id|handle file>
```

This takes a stack that is up, and no phone. It moves **real Litecoin**, and
spends the network fees of four payments. It makes a fresh account, a one-run key
and a wallet, puts both keys in the escrow, has the pool pay each 200000 litoshi,
waits until the wallet shows its payment, and brings both home. The pool's
`maxFund` for Litecoin has to be 200000 or more.

It exits 0 only when both folders, `…-selftest-wif-none` and
`…-selftest-wallet-none`, are under `swept/`. Bringing them home takes up to an
hour, or up to 50 minutes more when the last request to the pool is slow. When it
stops before that, or exits 1, the keys are still in the escrow: `escrow sweep`
brings the money home, by the same rules as for a scenario.

### Try it with no money

```sh
node -r sucrase/register e2e/runner/test/fundsBench.ts <scenario>
```

This runs the runner's own commands against the pool's service on a fake engine,
a small S3 server and a fake Mason, all on this computer. `secrets`, `sweep`,
`stuck`, `scenario`, `lane` and `selftest` take a minute or two each, and `many`
about ten. Each checks the pool's ledger and the objects in the escrow, searches
all that was written for a key, and exits 1 at the first check that does not hold.
Do not start one in the minutes before midnight UTC, when the pool's day changes.

## Goldens

Golden images live in the private testing bucket (`TESTING_SPACE`) as
`goldens/<stage>/edge/<goldenKey>.<sha256>.png`, where a golden key is
`<spec id>#<scenario>/<checkpoint>-<device class>-<Model>-<width>x<height>-<os><major>`:
one per model, screen size and OS major version, since each draws the same
screen another way
(`platform/devices/tour#tour/settings-scrolled-ios-phone-iPhone15-1178x2556-ios27`,
`…-android-phone-Pixel6Pro-1440x3120-android17`). An image stored under the
old key, `…-<device class>-<os><major>`, is still found by its pin's hash; a
pin under one blocks, saying how to rename it. A GUI commit pins each
one in `e2e/goldens/edge/<goldenKey>.sha256`, and `e2e/goldens.json` names
the directory and each stage's parents. A branch's stage is its name with
`/` turned into `_`; `develop` and `master` are the shared stages.

- **Before the scenario**, once the phones are leased, the scenario's pins
  for each phone's class, model and OS major are fetched from the run's
  stage, then its parents in order, into `<run dir>/goldens-in/`. A pin no
  stage holds blocks, naming it. A phone with no pin yet has no golden: its
  checkpoints are `unbaselined` until one is accepted, and for each of them
  one other device's image is fetched for the agent judging the run to
  compare with (`e2e/README.md`, A new device).
- **`run … --accept-goldens <checkpoint>…`** uploads those checkpoints'
  candidates (`<run dir>/goldens/<goldenKey>.png`, those its `result.json`
  records, whatever an earlier run left there) into the run's own stage
  and rewrites their pins in the checkout. It never accepts into `develop`
  or `master`, and never commits: commit the pin yourself.
- **`goldens merge --from <stage> --to <stage> [--dry-run]`**
  copies a stage onto one of its parents in the checkout's `e2e/goldens.json`
  (develop over master when it has none), empties it, and records `promotions/<from>.json`.
  `--dry-run` says what it would copy and changes nothing.
- **`goldens drop --stage <stage>`** deletes a stage only once a promotion
  recorded it, and never `develop` or `master`. An object that is not also
  under the stage it was promoted to (one accepted after the merge) keeps
  the whole stage, naming it.

## Settings

`~/.config/edge-e2e/local.json` (or the file `EDGE_E2E_CONFIG` names) holds
no credentials. Unknown keys are ignored, and a missing file means every
default.

| Key                   | Default                               | For                                                                                                                                   |
| --------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `stackTtlMinutes`     | 1440                                  | how long Mason keeps a stack, unless `--ttl` says otherwise; a lane's, always two hours                                               |
| `stackCores`          | 4                                     | a stack machine's minimum cores                                                                                                       |
| `stackMemoryGb`       | 8                                     | a stack machine's minimum memory                                                                                                      |
| `devSpace`            | `publicBase` `https://balls.edge.app` | the public base local packs are fetched from (their bucket and key are `DEV_SPACE`'s)                                                 |
| `cacheDir`            | `~/.cache/edge-e2e/modules`           | the module cache                                                                                                                      |
| `buildTimeoutMinutes` | 90                                    | the wait for each pack and build run                                                                                                  |
| `apps`                | none                                  | app ids, by app kind, for a build whose record names none; one naming another app than the build's blocks (App ids)                   |
| `deviceWaitMinutes`   | 20                                    | the wait for a free device                                                                                                            |
| `excludeDevices`      | none                                  | devices the runner never leases (below)                                                                                               |
| `leaseSeconds`        | 7200                                  | each device lease's window, renewed at two thirds of it                                                                               |
| `runsDir`             | `~/.cache/edge-e2e/runs`              | each run's directory, when `--run-dir` names none                                                                                     |
| `buildsDir`           | `~/.cache/edge-e2e/builds`            | builds downloaded from the builds server, one folder per build id                                                                     |
| `evmRpcServers`       | two public hosts a chain              | plugin id → the two `https` servers that count an address's transactions ([Secret worlds](../README.md#secret-worlds))                |
| `moduleRemotes`       | none                                  | module → a git URL or path its cache clone fetches instead of GitHub (a fake bench's local GUI repository; empty on a runner machine) |

Stack handle copies and logs go to `~/.cache/edge-e2e/stacks/` and
`~/.cache/edge-e2e/stack-logs/`: caches only, so losing them loses nothing.

## Excluded devices

`excludeDevices` is a list of Mason device ids, `<device>@<mesh>`, that the
runner will never lease, list as a candidate or count as available: devices
reserved for someone else, such as a workstation's dedicated phones, or one that
fails every attach. `run --exclude-devices` adds to it for one run, and
`devices` marks each one it names.

```json
{ "excludeDevices": ["FAKEIPHONE01@example-mesh", "FAKEPIXEL01@example-mesh"] }
```
