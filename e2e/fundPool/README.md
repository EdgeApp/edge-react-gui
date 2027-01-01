# The fund pool's service

Some end-to-end tests spend real money. It comes from one Edge account, the
**pool account**, and this service is the only thing that may move it. It runs
on one Mac that is always on, beside an Edge CLI engine that is signed in to
the pool account. Test runs call it over the local network. It pays small
amounts, lends wallets, brings money home, and enters every cost in a ledger.
It refuses a payment that would take network fees and swap spreads past USD
2,000 in a month, or past one day's share of that.

A person installs it by hand, with the steps below. Do them in order. Each step
has one action, what a good result looks like, and what to do otherwise. When a
step fails and its text does not help, stop there. Nothing is lost by waiting.

- [Install](#install)
- [A user of its own](#a-user-of-its-own)
- [Call it from another computer](#call-it-from-another-computer)
- [Put money in](#put-money-in)
- [The first check with real money](#the-first-check-with-real-money)
- [After the Mac or the engine restarts](#after-the-mac-or-the-engine-restarts)
- [Add another chain](#add-another-chain)
- [Client keys](#client-keys)
- [Update](#update)
- [Repairs](#repairs): [an open payment](#an-open-payment),
  [a payment the chain dropped](#a-payment-the-chain-dropped),
  [a wallet that waits](#a-wallet-that-waits),
  [a funding wallet that shows an old balance](#a-funding-wallet-that-shows-an-old-balance),
  [a wallet that will not load](#a-wallet-that-will-not-load),
  [money that comes late to a worn-out wallet](#money-that-comes-late-to-a-worn-out-wallet),
  [a recovered key's wallet that stays](#a-recovered-keys-wallet-that-stays),
  [a token that cannot be sent home](#a-token-that-cannot-be-sent-home),
  [a ledger that will not load](#a-ledger-that-will-not-load)
- [The routes](#the-routes)
- [The files](#the-files)

## What you need first

| Value                                              | Where it comes from                                                                                                                                                                                                                                                                                                                                                                                      |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A Mac with Apple silicon that is always on         | yours. Do every step of [Install](#install) at its own screen, signed in as the user who will own the service                                                                                                                                                                                                                                                                                            |
| The pool account's username, password and 2FA code | the pool's owner. Never the treasury's: this service must not know it                                                                                                                                                                                                                                                                                                                                    |
| The Mac's address on the local network             | your router. Have the router give the Mac the same address every time                                                                                                                                                                                                                                                                                                                                    |
| `git`, from Apple's command line tools             | type `git --version`. If macOS offers to install the tools, accept, wait until they are installed, and type it again until it prints a version. `xcode-select --install` asks for them by hand                                                                                                                                                                                                           |
| `jq`                                               | type `jq --version`. macOS 15 and later have it. On an older one, put the program from [its releases](https://jqlang.org/download/) in `~/.local/bin` under the name `jq`, and `chmod +x` it                                                                                                                                                                                                             |
| The CLI's version                                  | the [CLI releases](https://github.com/EdgeApp/edge-react-gui/releases?q=cli-v), whose names begin with `cli-v`. It must be a release that installs, and at least as new as the CLI in the service's own code: the `version` in `package.json` on the branch or commit that [step 9](#9-get-the-services-code) gets. If there is no such release, stop and ask whoever maintains this code to publish one |
| 0.002 LTC, for the first check                     | the pool's owner, who sends it when [Put money in](#put-money-in) says so                                                                                                                                                                                                                                                                                                                                |

Text between `<` and `>` is a value to fill in. Type everything else as it is,
in the Terminal app, whose shell is zsh.

If the Mac also runs other work, such as builds, first read
[A user of its own](#a-user-of-its-own). It changes steps 1, 4, 5, 16 and 17.

## Install

### 1. Make a private folder with its settings for the shell

```sh
mkdir -m 700 ~/fund-pool
cat > ~/fund-pool/env <<'END'
umask 077
POOL="$HOME/fund-pool"
CONFIG="$POOL/pool.json"
CHECKOUT="$HOME/edge-react-gui"
CLI="$HOME/.edge-cli/app/current"
NODE="$CLI/node/bin/node"
AGENTS="$HOME/Library/LaunchAgents"
PATH="$HOME/.local/bin:$CLI/node/bin:$PATH"
pool() {
  (cd "$CHECKOUT" && "$NODE" -r sucrase/register e2e/fundPool/cli.ts "$@" --config "$CONFIG")
}
start_job() { launchctl bootstrap "gui/$(id -u)" "$AGENTS/$1.plist"; }
stop_job() {
  launchctl bootout "gui/$(id -u)/$1"
  while launchctl print "gui/$(id -u)/$1" > /dev/null 2>&1; do sleep 1; done
}
END
. ~/fund-pool/env
```

- **Good:** `echo $POOL` prints the folder's path.
- **Otherwise:** if `mkdir` says that the folder exists, an install was begun
  before. Look at what it holds. If it has a `ledger` folder, do not go on:
  the service is installed already.

**In every new Terminal window, type `. ~/fund-pool/env` first.** The steps
below need it.

### 2. Keep the Mac awake

```sh
sudo pmset -a sleep 0
```

- **Good:** `pmset -g | grep ' sleep'` shows `0`.
- **Otherwise:** turn off sleep in System Settings, under Energy.

### 3. Install the Edge CLI from its release

```sh
cd "$POOL"
v=<the CLI's version, without cli-v>
base=https://github.com/EdgeApp/edge-react-gui/releases/download/cli-v$v
curl -fsSLO "$base/install.sh" -O "$base/SHA256SUMS"
grep ' install.sh$' SHA256SUMS | shasum -a 256 -c - && bash install.sh --version "$v" --user
```

`4.53.3-dev-paul-fixCliReleaseLock` is a version that installs, and is new
enough for a service whose `package.json` says 4.53.3. A development release
like this one can go away when a later one takes its place.

- **Good:** it prints `install.sh: OK`, and at the end `Installed the Edge
CLI`. Then `edge-cli --version` prints the version.
- **Otherwise:** if it says `FAILED`, nothing was installed. Delete both files
  and download them again. If it fails twice, do not run the file. If the
  installer itself stops with an error, such as a package that `npm` cannot
  download, this release does not install. Take another one that is as new as
  [what you need first](#what-you-need-first) says. If there is none, stop and
  ask for one.

### 4. Write the engine's launchd job

The engine holds the pool account. launchd starts it, and starts it again when
it exits. It listens on this Mac only, and never stops for want of work.

```sh
mkdir -p "$AGENTS"
cat > "$AGENTS/app.edge.cli-engine.plist" <<END
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>app.edge.cli-engine</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE</string>
    <string>$CLI/package/edgeEngine.js</string>
    <string>--tcp=9008</string>
    <string>--idle-timeout=0</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ExitTimeOut</key><integer>60</integer>
  <key>Umask</key><integer>63</integer>
  <key>StandardOutPath</key><string>$POOL/engine.log</string>
  <key>StandardErrorPath</key><string>$POOL/engine.log</string>
</dict>
</plist>
END
plutil -lint "$AGENTS/app.edge.cli-engine.plist"
```

- **Good:** the last line ends with `OK`.
- **Otherwise:** do step 1's last line again, and then this step.

### 5. Start the engine

```sh
start_job app.edge.cli-engine
```

- **Good:** after half a minute, `edge-cli --no-spawn engine-status` answers
  with `"tcpPort": 9008`, `"testMode": false` and `"idleShutdownAt": null`.
- **Otherwise:** if `tcpPort` is `null`, a command started another engine.
  Type `edge-cli --no-spawn engine-stop`, and launchd's own takes its place
  within a minute. If nothing answers, read `$POOL/engine.log`. `Bootstrap
failed` means that the job is loaded already, or that you are not at the Mac's
  own screen. If port 9008 is taken, change it in step 4, type `stop_job app.edge.cli-engine`, and start
  again from step 4.

Always write `--no-spawn`, so that no command ever starts a second engine.

Then see that the engine has Litecoin. It leaves a chain off when Edge's info
server does not give it that chain's settings:

```sh
edge-cli --no-spawn currency-configs | jq '.pluginIds | index("litecoin") != null'
```

- **Good:** `true`.
- **Otherwise:** turn it on by hand, in `~/.edge-cli/config.json`. If
  `ls ~/.edge-cli/config.json` finds that file, add `"litecoin": true` to its
  `corePlugins` in an editor. If not, make it:

  ```sh
  echo '{ "corePlugins": { "litecoin": true } }' > ~/.edge-cli/config.json
  ```

  Then type `stop_job app.edge.cli-engine`, do this step again, and look again.

**Each restart of the engine signs the account out.** After one, always do step
6 again.

### 6. Sign in to the pool account

The password is asked for, and never part of a command: other users can see a
command, and the shell keeps it.

```sh
read -rs "EDGE_CLI_PASSWORD?Password of the pool account: "; export EDGE_CLI_PASSWORD
edge-cli --no-spawn --solve-captcha login-with-password --username='<the pool username>' --otp='<2FA code>' > /dev/null && echo signed in
unset EDGE_CLI_PASSWORD
```

Leave out `--otp` when the account has no 2FA.

- **Good:** it prints `signed in`. What the command itself prints is thrown
  away, since it holds the session's id, which is as good as the password.
- **Otherwise:** `PASSWORD_ERROR` is a wrong username or password.
  `OTP_REQUIRED` is a missing or an old 2FA code. Do the whole step again.

Never type `edge-cli logout` on this Mac. It signs the service out too.

### 7. See that the account does not sign itself out too soon

```sh
edge-cli --no-spawn engine-sessions | grep -E 'username|autoLogoutSeconds'
```

The engine signs an idle account out after this many seconds, an hour unless
the account says otherwise. Once it runs, the service calls the engine every 5
minutes, so that the account is never idle.

- **Good:** the pool's username, with `autoLogoutSeconds` at `0` or at `900` or
  more.
- **Otherwise:** sign in to the pool account in the Edge app, set a longer time
  under Settings, Auto Log Off After, and look again after a minute.

If you take longer than this time over the next steps, do step 6 again.

### 8. Find the Litecoin wallet

```sh
edge-cli --no-spawn wait-for-all-wallets > /dev/null
edge-cli --no-spawn currency-wallets | jq -r '.currencyWallets[] | [.walletId, .type, .syncRatio, .name] | @tsv'
```

- **Good:** one line for each wallet, with one `wallet:litecoin` that is to
  hold the pool's Litecoin. The first word of its line is its **wallet id**.
- **Otherwise:** see first whether the account has one that did not load:

  ```sh
  edge-cli --no-spawn currency-wallets | jq -c '.unloadedWallets[] | {walletId, walletType, pluginRegistered}'
  ```

  - **It lists a `wallet:litecoin`:** the wallet is there. **Do not make a second
    one.** With `"pluginRegistered":false`, or an empty `walletType`, see that
    step 5 says `true` for Litecoin. With `true`, wait some minutes: a wallet
    that was just made can fail to load at first. Then type
    `stop_job app.edge.cli-engine`, do steps 5 and 6, and look again.
  - **It lists none:** make one, once, and look again. If it does not show, look
    at this list again before anything else.
    `edge-cli --no-spawn create-currency-wallet --wallet-type=wallet:litecoin --name='Pool Litecoin' > /dev/null`

### 9. Get the service's code

```sh
git clone https://github.com/EdgeApp/edge-react-gui.git "$CHECKOUT"
git -C "$CHECKOUT" checkout <the branch or commit to run>
```

- **Good:** `ls "$CHECKOUT/e2e/fundPool/cli.ts"` prints the file's path.
- **Otherwise:** if it says `xcrun: error` or `No developer tools were found`,
  the Mac has no `git` yet: see [what you need first](#what-you-need-first),
  and do the step again. If both commands went well and the file is not there,
  the branch or commit does not have the service yet.

### 10. Install what the code needs

```sh
(cd "$CHECKOUT" && npm ci --ignore-scripts)
```

- **Good:** `pool` prints `error: There is no such command` and the list of
  commands.
- **Otherwise:** `Cannot find module` means that `npm ci` did not finish. Do
  the step again.

### 11. Make the certificate

```sh
/usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj /CN=fund-pool \
  -keyout "$POOL/tls.key" -out "$POOL/tls.cert"
```

- **Good:** `ls -l "$POOL"` shows `tls.key` with `-rw-------`.
- **Otherwise:** `chmod 600 "$POOL/tls.key"`.

Callers know the service by this certificate's **pin**, which step 15 prints. A
new certificate has a new pin, so make it once.

### 12. Write the settings

This is the file to start with. It has Litecoin alone, which is all that
[the first check](#the-first-check-with-real-money) needs, and it lets one
request pay 0.0001 LTC at most.

```sh
HOST=<the Mac's address on the local network>
WALLET_ID='<the wallet id of step 8>'
RUN_DIR=$(dirname "$(edge-cli --no-spawn engine-status | jq -r .socketPath)")
cat > "$CONFIG" <<END
{
  "listen": { "host": "$HOST", "port": 8443 },
  "tls": { "cert": "$POOL/tls.cert", "key": "$POOL/tls.key" },
  "clients": "$POOL/clients.json",
  "ledgerDir": "$POOL/ledger",
  "engineRunDir": "$RUN_DIR",
  "maxLeaseMinutes": 60,
  "chains": {
    "litecoin": {
      "pluginId": "litecoin",
      "walletType": "wallet:litecoin",
      "fundingWalletId": "$WALLET_ID",
      "assets": {
        "litecoin": { "tokenId": null, "maxFund": "10000", "floor": "50000" }
      }
    }
  }
}
END
```

- **Good:** `cat "$CONFIG"` shows your address, your wallet id, and an
  `engineRunDir` that ends with a name of 16 letters and digits.
- **Otherwise:** if `engineRunDir` is `.` or empty, the engine did not answer.
  Do step 5's check, and then this step again.

### 13. Make the ledger, once

```sh
pool init-ledger
```

- **Good:** `The ledger is made. Never make another one in its place`.
- **Otherwise:** `The ledger directory is in use already` means that there is
  one. Keep it, and go on. `The ledger cannot be made` has the system's reason
  in brackets, such as `ENOSPC` for a full disk. Mend that, and do this step
  again: a ledger that was only begun is no ledger yet. An error that names
  `pool.json` names the field that is wrong, too: go back to step 12.

**Never do this step again once it went well**, and never delete or move the `ledger`
folder. It is the only record of what was paid.

### 14. Make the first client key

```sh
pool mint-key runner
```

- **Good:** one line of 43 characters, the **client key**. It is shown this
  once, and the service keeps only its hash. Copy it to where the test suite's
  other secrets are, and clear the window with Command-K.
- **Otherwise:** if you lost it, see [Client keys](#client-keys).

### 15. Look at it all before it starts

```sh
pool check
```

This moves nothing.

- **Good:** every line begins with `ok`: the settings, the certificate, the
  client keys, the ledger, the engine, and `litecoin: the funding wallet is
synced`. The certificate's line ends with the **pin**, which begins with
  `sha256//`. Copy it to where you put the client key.
- **Otherwise:** a line with `FAILED` says what is wrong.

  | It says                                                               | Do                                                                                                                   |
  | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
  | `is open to other users`                                              | `chmod 600` the file it names                                                                                        |
  | `The engine's engine.json is missing`                                 | step 5                                                                                                               |
  | `The engine's session.json is missing`, or `answered INVALID_SESSION` | step 6                                                                                                               |
  | another fault of `engine.json` or `session.json`                      | step 5's check. If that is good, `stop_job app.edge.cli-engine`, and then steps 5 and 6, which write both files anew |
  | `not loaded yet, or not in this account`                              | wait a minute and look again; then step 12, with the right wallet id                                                 |
  | `…% synced`                                                           | wait and look again. A new wallet takes some minutes                                                                 |

### 16. Write the service's launchd job

```sh
sed -e "s|@NODE@|$NODE|" -e "s|@CHECKOUT@|$CHECKOUT|" \
  -e "s|@CONFIG@|$CONFIG|" -e "s|@LOG@|$POOL/service.log|" \
  "$CHECKOUT/e2e/fundPool/launchd.plist.template" > "$AGENTS/app.edge.fund-pool.plist"
plutil -lint "$AGENTS/app.edge.fund-pool.plist"
```

- **Good:** the last line ends with `OK`.
- **Otherwise:** do step 1's last line again, and then this step.

### 17. Start the service

```sh
start_job app.edge.fund-pool
```

- **Good:** `tail "$POOL/service.log"` shows `The service has started, with 0
open payments`. If macOS asks whether `node` may accept incoming connections,
  allow it.
- **Otherwise:** the log's last line says why, and launchd tries again every
  few seconds.
  - `cannot listen where the settings say (EADDRNOTAVAIL)`: the address in
    `pool.json` is not this Mac's.
  - `(EADDRINUSE)`: another program has the port.
  - Anything else: `stop_job app.edge.fund-pool`, and then step 15.

## A user of its own

On a Mac that also does other work, that work must not run as the user who owns
the pool: it could read the engine's token and the session, which are enough to
move the money. Give the pool a hidden user of its own, who is no
administrator, has no password and owns a home that nobody else can open.

**This does not keep out an administrator of the Mac.** Whoever can use `sudo`
can become the pool's user and move its money, and so can any job that runs as
an administrator whose `sudo` asks for no password. If that is too much, use a
Mac that does nothing else.

1. In an administrator's window, make the user. The first command shows the
   highest numbers that are taken. Choose a free one over 501:

   ```sh
   dscl . -list /Users UniqueID | awk '{print $2}' | sort -n | tail -5
   ```

   ```sh
   homes=/Users
   P=<a new name for the pool's user>
   id=<the free number>
   sudo dscl . -create "$homes/$P"
   sudo dscl . -create "$homes/$P" UniqueID "$id"
   sudo dscl . -create "$homes/$P" PrimaryGroupID 20
   sudo dscl . -create "$homes/$P" UserShell /bin/zsh
   sudo dscl . -create "$homes/$P" NFSHomeDirectory "$homes/$P"
   sudo dscl . -create "$homes/$P" IsHidden 1
   sudo dscl . -create "$homes/$P" Password '*'
   sudo mkdir -m 700 "$homes/$P"
   sudo chown "$id":20 "$homes/$P"
   ```

   - **Good:** `ls -ld "$homes/$P"` shows `drwx------` and the new name, and
     `dseditgroup -o checkmember -m "$P" admin` begins with `no`.
   - **Otherwise:** stop. The pool must not run as a user that others can use.

2. Open the pool's shell in a second window. Everything that these steps have
   you type on the Mac goes in there, but for step 2, `start_job` and
   `stop_job`:

   ```sh
   cd / && sudo -u <the pool's user> -H /bin/zsh -f
   ```

   Do step 1 there. Then let the jobs' files stay in the pool's folder:

   ```sh
   echo 'AGENTS="$POOL/jobs"' >> ~/fund-pool/env
   . ~/fund-pool/env
   ```

3. In the administrator's window, put this in place of step 1's `start_job` and
   `stop_job`, each time you open one. The jobs belong to the Mac, not to
   somebody who is signed in, and launchd runs them as the pool's user:

   ```sh
   homes=/Users
   P=<the pool's user>
   start_job() {
     local job="/Library/LaunchDaemons/$1.plist"
     sudo cp "$homes/$P/fund-pool/jobs/$1.plist" "$job" &&
       sudo plutil -replace UserName -string "$P" "$job" &&
       sudo plutil -replace EnvironmentVariables -json "{\"HOME\":\"$homes/$P\"}" "$job" &&
       sudo chown root:wheel "$job" && sudo chmod 644 "$job" &&
       sudo launchctl bootstrap system "$job"
   }
   stop_job() {
     sudo launchctl bootout "system/$1"
     while sudo launchctl print "system/$1" > /dev/null 2>&1; do sleep 1; done
   }
   ```

4. Do the other steps in their order. Steps 5 and 17, and every later
   `start_job` and `stop_job`, are for the administrator's window.

   - **Good:** after step 17, `ps -Ao user,comm | grep "^$P"` shows two
     lines that end with `node`.
   - **Otherwise:** if another user's name is there, `stop_job` both, and do
     this section's third step again.

## Call it from another computer

Do this on another computer of the same network, in zsh. It shows that the
service answers there, and only to its own key.

### 18. Keep the address, the pin and the key for this window

```sh
URL='https://<the Mac's address>:8443'
PIN='<the pin of step 15>'
read -rs "KEY?Client key: "
(umask 077; print -r -- "Authorization: Bearer $KEY" > ~/fund-pool-header)
unset KEY
call() {
  curl -sS -k --pinnedpubkey "$PIN" -H 'content-type: application/json' -w '\n%{http_code}\n' "$@"
}
```

The key is in a private file, so that no command shows it. `-k` is there
because nobody else vouches for the certificate. The pin does: curl refuses any
other certificate.

### 19. Ask for the budget

```sh
call -H @"$HOME/fund-pool-header" "$URL/budget"
```

- **Good:** `200` at the end, and an answer with `"state":"ready"`.
- **Otherwise:**
  - `SSL: public key does not match pinned public key`: the pin is wrong, or
    this is another machine. Send nothing until you know which.
  - `401`: the key is wrong. Do step 18 again.
  - `Couldn't connect` or a timeout: see that the Mac's firewall, in System
    Settings under Network, lets `node` accept connections, and that the address
    is right.
  - `"state":"loading"`: the wallets are still syncing. Ask again later.
  - `"state":"unavailable"`: the engine is not running or not signed in. Do
    step 15 on the Mac.

## Put money in

Only a person tops up the pool, from the treasury or from a wallet of their own.

### 20. Ask where the money goes

```sh
call -H @"$HOME/fund-pool-header" "$URL/wallets"
```

- **Good:** an entry for each currency, with its `address`.
- **Otherwise:** `503` with `engine unavailable`: do step 15 on the Mac.

### 21. Send it

Send the money to that address from the wallet it comes from. For the first
check this is **0.002 LTC, in one payment**. More is fine too.

- **Good:** step 20 shows it in `nativeAmount`, once the chain has confirmed
  it. 0.002 LTC is `200000`.
- **Otherwise:** look for the payment on the chain by its txid. Do not send it
  again before you know that it failed.

### 22. Enter it in the ledger

The service did not make this payment, so it has to be told. `feeNative` is the
network fee that the payment cost, in the smallest unit of the chain's own coin,
as the sending wallet or the chain shows it. `nativeAmount` is what arrived,
without that fee: change the `200000` below if you sent another amount. One
litoshi is 0.00000001 LTC.

```sh
call -H @"$HOME/fund-pool-header" "$URL/record" -d '{
  "kind": "topUp", "currency": "litecoin", "txid": "<the txid>",
  "nativeAmount": "200000", "feeNative": "<the fee in litoshi>",
  "runId": "by-hand", "lane": "by-hand", "scenario": "top-up", "surface": "none"
}'
```

- **Good:** `200`, and `feeUsd` is what the wallet or the chain shows as this
  fee, in USD. For the first check that is some cents at most.
- **`400` with `Expected a cost of USD`:** `feeNative` is wrong. Mostly it is in
  whole LTC or has too many digits. Nothing was entered, so mend it and send it
  again.
- **`feeUsd` is not that fee:** it is in the ledger, and nothing takes it back.
  It counts against the caps until the month is over.
- **Otherwise:** `already recorded` means that it was entered before, which is
  fine. `400` names the field that is wrong. `503` with `no price`: try again
  in some minutes. `busy`: the same in a minute, since the pool is paying that
  very amount just now. `unresolved`: the pool has an open payment of the same
  amount in this currency. Close that one first, as in
  [an open payment](#an-open-payment), and then send this again.

Later, `budget` says when to top up: a currency whose `belowFloor` is `true`
holds less than its `floor`.

## The first check with real money

This proves the whole installation, with 0.002 LTC in the pool's Litecoin
wallet. It pays 0.0001 LTC from the pool to the pool itself, so only the network
fee is spent. That is about 0.0006 LTC at the most, and mostly far less. Do it
on the other computer, after steps 18 to 22, and keep what each step printed,
with the key written as `<key>` and the address as `<pool>`.

### 23. Ask with no key, and with a wrong one

```sh
call "$URL/budget"
call -H 'Authorization: Bearer wrong' "$URL/budget"
```

- **Good:** `bad key` and `401`, both times.
- **Otherwise:** stop the service with `stop_job app.edge.fund-pool` on the
  Mac. It must not run like this.

### 24. Ask for the budget with the key

```sh
call -H @"$HOME/fund-pool-header" "$URL/budget"
```

- **Good:** `200`, today's and this month's spend, and the Litecoin balance:
  what you sent, such as `200000`, or a little more.
- **Otherwise:** see step 19.

### 25. Ask for a route that is not there

```sh
call -H @"$HOME/fund-pool-header" "$URL/spend"
```

- **Good:** `no route` and `404`.
- **Otherwise:** stop the service, as in step 23.

### 26. Pay

```sh
call -H @"$HOME/fund-pool-header" "$URL/fund" -d '{
  "requestId": "first-check", "currency": "litecoin",
  "address": "<the address of step 20>", "nativeAmount": "10000",
  "runId": "by-hand", "lane": "by-hand", "scenario": "first-check", "surface": "none"
}'
```

- **Good:** `200`, with a `txid` and the fee. On the Mac,
  `grep first-check "$POOL"/ledger/*.jsonl` shows its `intent` line, with
  `feeNative` and `feeMicros`.
- **Otherwise:** if you got no answer, send **the same request, with the same
  `requestId`**. It never pays twice. `blocked: pool funds`: the money of step
  21 is not there yet. `unresolved`: go to
  [an open payment](#an-open-payment), and do not use another `requestId`.

### 27. Try to enter that payment a second time

```sh
call -H @"$HOME/fund-pool-header" "$URL/record" -d '{
  "kind": "send", "currency": "litecoin", "txid": "<the txid of step 26>",
  "nativeAmount": "10000", "feeNative": "0",
  "runId": "by-hand", "lane": "by-hand", "scenario": "first-check", "surface": "none"
}'
```

- **Good:** `already recorded` and `409`.
- **Otherwise:** `200` means that the ledger did not know its own payment. Stop
  the service, as in step 23, and report it.

### 28. See that the log holds no key

Do this on the Mac. It asks for the client key, and shows nothing as you paste
it. Then it counts the lines of the log that hold that key, the engine's token or
the session's id.

```sh
read -rs "KEY?Client key: "
RUN_DIR=$(jq -r .engineRunDir "$CONFIG")
grep -cF -f <(print -r -- "$KEY"
  jq -r .tcpToken "$RUN_DIR/engine.json"
  jq -r .sessionId "$RUN_DIR/session.json") "$POOL/service.log"
unset KEY
```

- **Good:** `0`.
- **Otherwise:** stop the service, delete the log, make
  [a new client key](#client-keys), and report it.

## After the Mac or the engine restarts

launchd starts both jobs when the user signs in to the Mac, or, with
[a user of its own](#a-user-of-its-own), when the Mac starts. Nobody but a person
can sign in to the pool account, so until then the service answers `503` with
`engine unavailable`, and nothing moves.

1. Sign in to the Mac at its screen. With a user of its own, open its shell
   instead.
2. `. ~/fund-pool/env`
3. Do [step 6](#6-sign-in-to-the-pool-account).
4. Do [step 15](#15-look-at-it-all-before-it-starts). The ledger's line says
   `in use, as by a running service`, which is right.

The service finds the new session by itself. The same steps help when `budget`
says `"state":"unavailable"`, or when its `lastTouch` has `"ok":false`: the
account was signed out.

## Add another chain

The service knows how to pay safely on these chains, by their `pluginId`, and
refuses to start with any other one. A new one needs code first, in
`e2e/fundPool/plugins.ts`.

| `pluginId`                                                                               | The least that a payment of its own coin can be |
| ---------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `bitcoin`                                                                                | `546`                                           |
| `litecoin`                                                                               | `5460`                                          |
| `dogecoin`, `cardano`                                                                    | `1000000`                                       |
| `solana`                                                                                 | `1238880`                                       |
| `algorand`, `base`, `cosmoshub`, `osmosis`, `ripple`, `stellar`, `thorchainrune`, `tron` | `1`                                             |

A payment that opens an account must also be as large as the chain's reserve.
On Solana the least above is that. On Algorand, the XRP Ledger and Stellar the
engine refuses a smaller one, and `fund` answers `refused by the engine`.

1. See that the engine has the chain, as at the end of step 5, with its
   `pluginId`. Find or make its funding wallet, as in step 8. A chain's wallet type and
   `pluginId` are in `edge-cli --no-spawn currency-wallets`.
2. For a token, find its token id, by its currency code:

   ```sh
   edge-cli --no-spawn wallet-tokens --wallet-id='<wallet id>' \
     | jq -r '.allTokens | to_entries[] | select(.value.currencyCode == "USDC") | [.key, .value.displayName] | @tsv'
   ```

   Then enable it on the funding wallet:
   `edge-cli --no-spawn change-enabled-token-ids --wallet-id='<wallet id>' --add='<token id>'`

3. On a chain whose new addresses cost a reserve, make the spend wallets: some
   wallets of the same type, each sent its reserve by a person.

   On the XRP Ledger and Algorand a wallet must also accept a token on the
   chain before anybody can send it one. So activate each token of `assets` in
   the funding wallet and in every spend wallet, in the Edge app, signed in to
   the pool account. The service did not make those payments, so enter each one
   once it runs, as in [step 22](#22-enter-it-in-the-ledger), with the kind
   `send`, the chain's own coin and a `nativeAmount` of `0`.

4. Stop the service: `stop_job app.edge.fund-pool`
5. Add the chain to `chains` in `pool.json`. These two show every field there
   is:

   ```json
   {
     "base": {
       "pluginId": "base",
       "walletType": "wallet:base",
       "fundingWalletId": "<wallet id>",
       "assets": {
         "base": { "tokenId": null, "maxFund": "<wei>", "floor": "<wei>" },
         "base-usdc": {
           "tokenId": "<token id>",
           "maxFund": "<units>",
           "floor": "<units>"
         }
       },
       "feeCoinTopUp": "<wei>"
     },
     "ripple": {
       "pluginId": "ripple",
       "walletType": "wallet:ripple",
       "fundingWalletId": "<wallet id>",
       "assets": {
         "xrp": {
           "tokenId": null,
           "maxFund": "<drops>",
           "floor": "<drops>",
           "dailyFunds": 20
         }
       },
       "spendWallets": [
         {
           "walletId": "<wallet id>",
           "inServiceSince": "<the day it was made, as YYYY-MM-DD>"
         }
       ],
       "activation": "<drops>"
     }
   }
   ```

6. Look at it: `pool check`. Every line begins with `ok`.
7. Start the service: `start_job app.edge.fund-pool`

The pool's owner sets the amounts. Each is a whole number, as text, in the
smallest unit of its own currency.

| Field                 | Meaning                                                                                                                                                                                                                                           |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| the names in `assets` | what callers call the currency. Each is used once in the file                                                                                                                                                                                     |
| `tokenId`             | `null` for the chain's own coin                                                                                                                                                                                                                   |
| `maxFund`             | the most that one `fund` or one lease's top-up pays                                                                                                                                                                                               |
| `floor`               | below this balance, `budget` says `belowFloor`                                                                                                                                                                                                    |
| `dailyFunds`          | optional: the most payments of this currency in one UTC day                                                                                                                                                                                       |
| `feeCoinTopUp`        | optional: the coin given to a recovered wallet that has a token and nothing to pay its fee with. At least the chain's least payment. On Algorand and Solana, more than the reserve that the wallet must keep: a token's fee cannot come out of it |
| `spendWallets`        | optional: the wallets that tests borrow                                                                                                                                                                                                           |
| `activation`          | needed with `spendWallets`: what a worn-out one's replacement is given. At least the chain's reserve, with room for its tokens, and at least the chain's least payment                                                                            |
| `maxLeaseMinutes`     | for the whole file: the longest that a test may ask to keep a spend wallet                                                                                                                                                                        |

**A spend wallet is replaced** once it has more than 200 transactions or is 90
days old, since a test imports it on a phone, which then reads its whole
history. The service makes the replacement and pays it its `activation`. It
cannot activate a token there. Until a person does, as in step 3, the
replacement is lent without that token, and a lease that asks for it gets
`blocked: no free spend wallet`. The service's log then says `does not accept`
with the currency, and `grep '"replaced"' "$POOL"/ledger/*.jsonl` shows each
replacement's wallet id.

## Client keys

A key is a caller's password. The service reads its list only when it starts,
so each change ends with a restart:

```sh
stop_job app.edge.fund-pool
start_job app.edge.fund-pool
```

- **To add one:** `pool mint-key <name>`, and restart. The name is what the log
  shows.
- **To take one away**, or to replace one that was lost or seen: delete its
  entry, from `{` to `}`, in `$POOL/clients.json`, and restart. The file is a
  JSON list: leave no comma before the `]`. When it was the only entry, delete
  the file and make a new key.

## Update

First wait until no test run uses the pool: `budget` shows no wallet with
`"leased":true` and nothing in `unresolved`, and an explorer shows the funding
wallets' last payments in a block.

1. Stop the service: `stop_job app.edge.fund-pool`. It lets a payment under way
   end, so this can take 6 minutes.
2. For a new service: `git -C "$CHECKOUT" pull`, or check out the new commit,
   and then [step 10](#10-install-what-the-code-needs).
3. For a new CLI: [step 3](#3-install-the-edge-cli-from-its-release) with the
   new version, then `stop_job app.edge.cli-engine`,
   [step 5](#5-start-the-engine) and
   [step 6](#6-sign-in-to-the-pool-account).
4. `pool check`. Every line begins with `ok`.
5. [Step 16](#16-write-the-services-launchd-job), since its template may have
   changed.
6. Start the service: `start_job app.edge.fund-pool`

The settings, the ledger, the certificate and the keys stay as they are.

## Repairs

While something is wrong, the service pays too little, never too much. So take
your time.

For the steps here that say "with the service stopped", type
`stop_job app.edge.fund-pool` first, and `start_job app.edge.fund-pool` at the
end. The engine stays on. With the service stopped, nothing keeps the account
signed in, so after a long break do step 6 again.

`call`, `$URL` and the header file are not on the Mac. They are on the other
computer, and `call` and `$URL` only in the window where you did
[step 18](#18-keep-the-address-the-pin-and-the-key-for-this-window). In a new
window, do step 18 again first. A command with `pool`, `$POOL`, `edge-cli`,
`start_job` or `stop_job` is for the Mac.

### An open payment

A payment is **open** from its broadcast until its wallet shows it. If the
answer was lost, the service does not know whether the money moved. Then the
payment keeps its place in the budget, and its wallet is **on hold**: it pays
nothing else, and callers get `wallet on hold`. The service looks for the
payment every 5 minutes and closes it when it shows. Leave it 15 minutes first.

When the answer came and only the ledger failed, the service's log has the
txid: `Payment <intent id> was sent as <txid>`. That one is sent. Enter it as
in step 4 below.

It cannot find a payment whose txid it never learned. On **Stellar, Solana,
Algorand, Tron, Cardano, Cosmos Hub (ATOM), THORChain (RUNE and TCY) and
Osmosis** the txid comes only with the broadcast's answer. When that is lost,
only a person can close the payment.

1. List the open ones. Each has its **intent id** in `id`:

   ```sh
   call -H @"$HOME/fund-pool-header" "$URL/budget" | head -1 | jq .unresolved
   ```

2. On the Mac, read what the ledger has on it:

   ```sh
   grep -h '<intent id>' "$POOL"/ledger/*.jsonl | jq .
   ```

   Its `intent` line has the time in `at`, in UTC, and `chain`, `address`,
   `nativeAmount`, `purpose`, and where they are known the `txid` and the number
   the payment was signed with, `signedWith`.

3. Look for it on the chain, in a block explorer: by its `txid`, or else among
   the payments to `address` just after `at`.
4. **If it is on the chain and confirmed**, enter that. With the service
   stopped:

   ```sh
   pool settle <intent id> --sent <txid>
   ```

   **Good:** `… is entered as sent`.

5. **If it is not there**, it may still come. Being absent is not enough. Make
   [the chain's check](#the-check-for-each-chain). When the time, the ledgers or
   the blocks that it asks for are enough, look for the payment **once more**.
   With no `txid`, look through **all** payments to `address` from `at` until now,
   not only those just after `at`. If it is there now, go back to step 4. Only
   when it is still absent, with the service stopped:

   ```sh
   pool settle <intent id> --not-sent
   ```

   **Good:** `… is entered as not sent, and its fee is given back`. The caller
   can then send the same request again. Not when its `purpose` is `topUp`: that
   lease is over, and the caller asks for a new one. If its `purpose` is
   `activation`, and
   `grep '"replaced"' "$POOL"/ledger/*.jsonl` shows a line with the wallet that
   it was for, nobody asks again: pay the same amount to the same `address` with
   `fund`, as in [step 26](#26-pay).

   **Otherwise:** `The chain can still take this payment` names the time from
   which the command works, and what else must be true by then. Nothing was
   entered. Start the service, and come back after that time.

6. **On Cardano**, restart the engine as well, before you start the service:
   `stop_job app.edge.cli-engine`, [step 5](#5-start-the-engine) and
   [step 6](#6-sign-in-to-the-pool-account). Until it restarts, the engine
   can offer a coin that is spent.

`The ledger is in use by another process` means that the service still runs.
`saves a payment twice` means that the service has closed the payment itself, so
nothing is left to do.

#### The check for each chain

`--not-sent` says that a payment **can never land**. If you say it and the
payment lands after all, the caller may be paid twice. `settle` refuses it
before the times below are over. It cannot see the chain, so the rest is for you
to look at. It prints what that is.

| Chain                                         | The payment can never land when                                                                                                                  |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Base, Stellar, Cosmos Hub, THORChain, Osmosis | another transaction of the same wallet is confirmed with the payment's number, its `signedWith`. These payments never run out of time            |
| XRP Ledger                                    | 10 minutes have passed since its `at`, the ledger has validated more than 20 ledgers since then, **and after both** it is still not on the chain |
| Solana                                        | 10 minutes have passed since its `at`, the chain has made more than 150 blocks since then, **and after both** it is still not on the chain       |
| Tron                                          | the chain has a block that is dated more than 10 minutes after its `at`, **and after that** it is still not on the chain                         |
| Algorand                                      | 3 hours have passed since its `at`, the chain has made more than 1,000 rounds since then, **and after both** it is still not on the chain        |
| Cardano                                       | it is not on the chain 3 hours after its `at`                                                                                                    |
| Litecoin, Dogecoin, Bitcoin                   | every coin that the wallet had has been spent by another transaction, and that is confirmed                                                      |

- **On the XRP Ledger, Solana, Tron and Algorand, time alone proves nothing.** A
  chain that is slow or halted can still take the payment when it goes on.
  Compare the chain's height now with its height at `at`, or on Tron look at the
  date of its newest block, in UTC as `at` is. Until that is enough, the payment
  stays open.
- **On these four chains, look for the payment again once that is enough.** A
  look from before proves nothing: the first ledgers or blocks after a halt can
  have taken it, hours after its `at`. So with no `txid`, look through all
  payments to its `address` from `at` until now. If it is there now, enter it
  with `--sent`. Use `--not-sent` only if it is still absent.
- **On Cardano**, the payment can land at any time in those 3 hours. So look for
  it again **once they are over**, here too with no `txid` through all payments
  to its `address` from `at` until now.
- **On the XRP Ledger**, ask an XRP node, such as one of the
  [public ones](https://xrpl.org/docs/tutorials/public-servers), when the ledger
  30 before its newest validated one was closed:

  ```sh
  XRP='<the https address of an XRP node>'
  NEWEST=$(curl -sS "$XRP" -d '{"method":"ledger","params":[{"ledger_index":"validated"}]}' | jq .result.ledger_index)
  curl -sS "$XRP" -d '{"method":"ledger","params":[{"ledger_index":'$((NEWEST - 30))'}]}' | jq -r .result.ledger.close_time_iso
  ```

  It looks 30 back and not 21, since the time that a ledger was closed is
  rounded. When it prints a time that is **later** than the payment's `at`,
  enough ledgers have passed: now look for the payment again. With an earlier
  time, `null` or an error they have not, as far as you know: try again later.

- **On the first row's chains, when no payment has used the number yet**, use it
  yourself: [a payment the chain dropped](#a-payment-the-chain-dropped).
- **On Litecoin, Dogecoin and Bitcoin, when the coins are not spent yet**, spend
  them yourself, with the service stopped. Send the whole balance to the
  wallet's own address, and wait until it is confirmed:

  ```sh
  edge-cli --no-spawn resync-blockchain --wallet-id='<wallet id>'
  edge-cli --no-spawn spend-max --wallet-id='<wallet id>' --to='<its own address>'
  ```

  Then `settle`, start the service, and enter your payment with `record`, as in
  [step 22](#22-enter-it-in-the-ledger), with the kind `send`.

- **A `purpose` of `return` or `recovery`** goes to the pool itself, so it pays
  nobody twice. For it, absence from the chain is enough, once the time above
  is over. If it lands after all,
  enter it with `record`, with the kind `return`, so that its fee counts.

### A payment the chain dropped

A chain can take a payment and then forget it. Base, Stellar, XRP Ledger,
Cosmos Hub, THORChain and Osmosis number each wallet's payments and take them in
order, so after a dropped one the wallet can pay no more. Every request gets
`wallets loading`, and the service's log says `The chain may have dropped` with
one or more intent ids.

Do these steps for each of those ids that is not on the chain, **the lowest
`signedWith` first**.

1. Read its `intent` line, as in step 2 of [an open payment](#an-open-payment),
   and look for its `txid` in a block explorer. If it is confirmed, it was not
   dropped. Leave it, and go on with the next id.
2. **On the XRP Ledger**, wait until 10 minutes after its `at` and until more
   than 20 ledgers are validated since then, as
   [the chain's check](#the-check-for-each-chain) shows. Only then look once
   more. If it is there now, it was not dropped. Leave it, or if it is still
   [an open payment](#an-open-payment), enter it as sent, and go on with the next
   id. If it is still absent, go to step 8. The number stays free, and the next
   payment takes it.
3. On the other chains, look in the explorer whether another confirmed payment
   of the wallet has the number `signedWith`. If so, go to step 8.
4. With the service stopped, have the engine read the wallet again. Wait until
   it is synced, as step 8 of the install shows it:

   ```sh
   edge-cli --no-spawn resync-blockchain --wallet-id='<walletId in the intent line>'
   ```

5. Make a very small payment by hand, to an address of the pool's or your own,
   but not the wallet's own, which the engine refuses:

   ```sh
   edge-cli --no-spawn spend --wallet-id='<the same>' --to='<address>' --native-amount='<a very small amount>'
   ```

6. **If it is refused, or if the first payment lands instead**, that one was not
   dropped. There is nothing to settle. Start the service again.
7. Wait until your payment is confirmed, and see in the explorer that it has the
   number `signedWith`.
8. With the service stopped, enter that the first one can never land:

   ```sh
   pool settle <intent id> --not-sent
   ```

9. Start the service. If you paid by hand, enter that payment with `record`, as
   in [step 22](#22-enter-it-in-the-ledger), with the kind `send`.

The wallet pays again a minute or so later. Never void the payment before its
number is used, but on the XRP Ledger: the first request's address could be
paid twice.

**On every other chain** a dropped payment blocks nothing, but on Litecoin,
Dogecoin and Bitcoin it can
[stop payments for a day](#a-funding-wallet-that-shows-an-old-balance). `settle`
refuses it once it is saved. It stays in the ledger and counts. Make
[the chain's check](#the-check-for-each-chain), and have the caller ask again
with a **new** `requestId`. On Litecoin, Dogecoin and Bitcoin it must ask for
**another amount** too, less by the chain's [least payment](#add-another-chain)
or by more. The same coins, address and amount give the same transaction, which
belongs to the first request, and the answer is `blocked: payment amount` each
time. If the wallet's balance stays too low, its
coins are still marked as used. On Litecoin, Dogecoin and Bitcoin type
`edge-cli --no-spawn resync-blockchain --wallet-id='<wallet id>'`, with the
service stopped. It pays with those coins again a day after the first payment that
was refused for them, as [here](#a-funding-wallet-that-shows-an-old-balance).
On Cardano, restart the engine, as in step 6 of
[an open payment](#an-open-payment).

### A wallet that waits

`503` with `wallets loading` means that the engine has not read something from
the chain yet: a balance, a block, or the number of the next payment. Nothing
was sent. It mostly ends by itself in a minute or two.

- If it goes on, look in the service's log. With `last payment is not
confirmed`, look for that payment in a block explorer. While the chain still
  has it, wait. If the chain dropped it, type
  `edge-cli --no-spawn resync-blockchain --wallet-id='<wallet id>'`, and then go
  to [a payment the chain dropped](#a-payment-the-chain-dropped).
- With `The chain may have dropped` and without those words, go to
  [a payment the chain dropped](#a-payment-the-chain-dropped) at once.
- Otherwise see that the chain itself works, in an explorer. If it does and the
  wallet still waits after 15 minutes, restart the engine: stop the service,
  `stop_job app.edge.cli-engine`, [step 5](#5-start-the-engine),
  [step 6](#6-sign-in-to-the-pool-account), and start the service.
- `The wallet did not read the chain in 45 minutes` says after the colon what
  was wrong at the end, if anything was. The next call starts the reading from
  the beginning, so see to the cause first: the chain's nodes, or a history that
  is too long.
- `The engine has not loaded every wallet` names the wallets by their ids. If
  one is still named after a restart of the engine, go to the next part.

`503` with `busy` means that something else was first, and the caller asks again.

### A funding wallet that shows an old balance

On Litecoin, Dogecoin and Bitcoin the engine's servers tell it of new blocks and
payments. When they stop, the wallet goes on showing what it had, and says that
it is synced. It looks like this:

- `budget` and `wallets` give a balance that is too low, though an explorer shows
  the money at the wallet's address in a block;
- `recover` answers `sent, not confirmed` for a one-run key, though an explorer
  shows the payment in a block;
- a payment is refused with `blocked: pool funds`, though the money is there.

The money is not lost: only the view is old. **The service mends this by itself.**
It looks every 5 minutes. When the wallet has read no new block, or does not show
a payment home in one, for 30 minutes (2 hours on Bitcoin), it has the wallet read
the chain again. Its log then says `The funding wallet on <chain> reads the chain
again`, and why. It waits an hour before it does so once more, and twice as long
each time that it did not help. It never does so while a payment out of the wallet
is open.

So first close [an open payment](#an-open-payment) if `budget` lists one, and wait
40 minutes, or 2 hours and 10 minutes on Bitcoin. If the wallet still shows the old
balance, or the log says that it read the chain again and that did not help, do it
by hand. Only do this on Litecoin, Dogecoin and Bitcoin:

1. Stop the service: `stop_job app.edge.fund-pool`. It lets a payment under way
   end, so this can take 6 minutes.
2. Have the wallet read the chain, with the chain's `fundingWalletId` from
   `pool.json`:

   ```sh
   edge-cli --no-spawn resync-blockchain --wallet-id='<wallet id>'
   ```

3. Type `pool check` until it says that the chain's funding wallet is synced. That
   takes some seconds, or some minutes when its history is long.
4. Start the service: `start_job app.edge.fund-pool`

While a wallet reads, `budget` has no balance for it, and payments wait or are
refused with `wallets loading`.

**When payments are refused** with `wallets loading` and the log says `it would
spend the coins of` with an intent id: the wallet read the chain again, and its
server does not know that earlier payment. Other nodes may still have it, so the
service does not pay with the same coins for a day after the first refusal. That
one day is for all earlier payments together. The wallet takes its largest coins
first, so **this can stop all payments on the chain for that day**. Look for the
earlier payment's `txid`, as in step 2 of [an open payment](#an-open-payment), in
two explorers:

- **One of them has it, in a block:** the wallet missed it. Do the four steps above.
- **One of them has it, in no block:** wait. Payments go on when the wallet's server
  has it too. If it is still in no block when the day ends, a new payment may spend
  its coins, and then it never arrives.
- **None has it:** wait for the day to end. Do not restart the service meanwhile,
  since the day then begins anew. After it the service pays with those coins by
  itself.

Until other payments spend its coins, the earlier payment can still arrive. So
whoever asked for it asks again **only after**
[the chain's check](#the-check-for-each-chain) says that it can never land: an
explorer shows another confirmed payment that spent the same coins. Else it could
be paid twice.

### A wallet that will not load

While the engine does not load a wallet, no new key can be recovered on its
chain and no worn-out spend wallet can be replaced there. The other spend
wallets are still lent. If its id is a `fundingWalletId` in the settings, never archive it:
ask whoever maintains this code. Any other one can be archived, which takes it
out of the way. **It can hold the pool's money, and the service does not look
for that any more.** So do these steps in order.

1. Write down its id, and see which kind it is, on the Mac:

   ```sh
   grep -h '<wallet id>' "$POOL"/ledger/*.jsonl | jq -c '{kind, chain, walletId, replacement}'
   ```

   With a line of the kind `imported` it is a recovered key's. With the id as
   `walletId` in a line of the kind `replaced` it is a worn-out one. Any other
   one is a spend wallet in service, or not the pool's at all.

2. See whether it holds money. This shows its public side also while it is not
   loaded:

   ```sh
   edge-cli --no-spawn get-raw-public-key --wallet-id='<wallet id>'
   ```

   Look its address up in a block explorer, with its tokens. The address is
   `bech32Address` where there is one, and else `publicKey`. On Litecoin,
   Dogecoin and Bitcoin it is an extended public key, which only some explorers
   can look up. Write down what is there, or that you could not tell.

3. Archive it. This deletes nothing:

   ```sh
   edge-cli --no-spawn change-wallet-states --wallet-id='<wallet id>' --archived=true
   ```

What the service does then:

- **A spend wallet in service:** it stays in the service's list. It is not lent,
  since it cannot be opened, and the log says so. If it was lent, or is worn
  out and not replaced yet, its return or its replacement waits until the wallet
  is back.
- **A worn-out one:** the service takes it for done, and never looks at it
  again, also when it is back.
- **A recovered key's:** the service does not look at it while it is in the
  archive. From four days after its `recover` the log names it once a day, since it
  can hold money. The next `recover` with its key takes the wallet out of the
  archive, and the chain is blocked again. So [set the key aside](#a-key-that-is-kept).

If it held money, or you could not tell, try again after the next update of the
CLI: the same command with `--archived=false`, and then this, which shows the
ids of the wallets that did not load:

```sh
edge-cli --no-spawn wait-for-all-wallets | jq -r '.unloadedWallets[].walletId'
```

**If its id is there, or the command ended with an error**, take it for not
loaded: archive it again. With no error and without its id there, it did load.
The service goes on with a spend wallet in service by itself, and with a
recovered key at its next `recover`, or by itself: four days after the first
one, or within a day when those are over. A worn-out one
you empty by hand: in the Edge app, signed in to the pool account, send its
tokens and then all of its coin to the funding wallet. Enter each payment with
`record`, as in [step 22](#22-enter-it-in-the-ledger), with the kind `return`,
and archive the wallet again.

### Money that comes late to a worn-out wallet

Some minutes after a worn-out spend wallet is replaced, the service sees that it
is empty and archives it. **It never looks at it again**, and `budget` does not
show it. Somebody else can still send money to its address, such as the payout
or the refund of a swap that a test ordered. The pool account keeps the key, so
that money is not lost, but nothing tells you of it. So look when such a payout
is missing, and after a time in which the engine or a chain's nodes were away.

1. List the archived worn-out wallets, each with its chain, on the Mac:

   ```sh
   jq -rs '(map(select(.kind == "archived").walletId)) as $done | .[] | select(.kind == "retiring" and (.walletId | IN($done[]))) | [.at, .chain, .walletId] | @tsv' "$POOL"/ledger/*.jsonl
   ```

2. Look each one's address up, as in step 2 of
   [the part before](#a-wallet-that-will-not-load). That works for an archived
   wallet too. Most of them still hold their chain's reserve, which cannot be
   sent. So go on only with one that holds a token, or more of its coin than the
   reserve and a fee.
3. Take it out of the archive:

   ```sh
   edge-cli --no-spawn change-wallet-states --wallet-id='<wallet id>' --archived=false
   ```

4. See that it loaded, empty it by hand, enter each payment and archive it
   again, all as at the end of [the part before](#a-wallet-that-will-not-load).

### A recovered key's wallet that stays

`recover` puts a wallet's key into the pool account, and takes the wallet out
again when it is empty. Four days after a `recover` that could not do that, the
service tries by itself, and again an hour after each try ended. It sends home
what the wallet holds. One that it cannot empty stays, and the log names it each
time:

- `Its last payment is in no block`: look for that payment in a block explorer.
  While the chain has it, wait. **On Cardano**, if the chain has dropped it,
  restart the engine, as in step 6 of [an open payment](#an-open-payment):
  until then the wallet does not show the coins. If the wallet still stays, and
  the explorer shows nothing at its address, leave it. It costs nothing.
- `A payment to it is in no block`: the pool sent the wallet some money that has
  not come. While the chain has that payment, wait. If the chain dropped it, the
  service looks for it for 14 days and then lets the wallet go.
- `its number is one that a payment has`: go to
  [a payment the chain dropped](#a-payment-the-chain-dropped).
- `its coin does not pay the fee`, or `the funding wallet does not accept it`:
  go on with [the next part](#a-token-that-cannot-be-sent-home).
- `The settings have no feeCoinTopUp on` a chain: the wallet has a token and no
  coin for its fee. Set [`feeCoinTopUp`](#add-another-chain) for that chain in
  `pool.json` and restart the service, or send the wallet some of its coin, as
  in [the next part](#a-token-that-cannot-be-sent-home).
- `is in the archive, and may hold money`, once a day: the ledger does not say
  that the wallet was found empty. A person archived it, or the service
  stopped at that very moment, or the engine was very slow. If a person archived
  it because it does not load, go on as at the end of
  [a wallet that will not load](#a-wallet-that-will-not-load). Otherwise take it
  out of the archive:

  ```sh
  edge-cli --no-spawn change-wallet-states --wallet-id='<wallet id>' --archived=false
  ```

  **Good:** within a day the service sends home what it holds and archives it, and
  the log names it no more.

- `The settings have no` and only a chain's name: put the chain back into
  `pool.json`, or leave the wallet where it is.
- Anything else mostly ends by itself in some hours.

### A token that cannot be sent home

The service then keeps the wallet, and its log says `The <currency> of wallet
<wallet id> cannot be sent home`, and why. `budget` shows a spend wallet like
that with `"stranded":true`. Trying again never ends this.

**When `its coin does not pay the fee`**, a test left the wallet with a token and
none of the coin that pays for sending it. Send it some:

1. Find its address, on the Mac:

   ```sh
   edge-cli --no-spawn get-addresses --wallet-id='<wallet id>'
   ```

2. Pay it with `fund`, as in [step 26](#26-pay), with a new `requestId`, the
   chain's own coin as `currency`, and enough for one or two fees. On Algorand
   and Solana that comes on top of the reserve that the wallet must keep.

**When `the funding wallet does not accept it`**, somebody sent the wallet a
token that the pool's own wallet has not activated. The other tokens went home.
The coin stays until this one can go too, since it pays the fee. So activate
that token in the chain's funding wallet, in the Edge app, signed in to the pool
account. In `<chain>/<token id>` its token id comes after the `/`.

**Good:** a lent wallet is emptied within some minutes, and `budget` shows it
with `"leased":false` and `"stranded":false`. So is a worn-out one, which is
then not shown any more. For a recovered key the next `recover` goes on.

A worn-out wallet that cannot be emptied is read again once an hour, since that
reads its whole history. A `fund` to it has the service look at once.

### A ledger that will not load

The service does not start when anything in its ledger is wrong or missing. Its
log and `pool check` name the file and the line.

**Never answer this with `init-ledger`, and never with an older copy of a
file.** Either one forgets payments, and the caps and the holds with them.

**When it says `is unfinished: it has no newline`**, the disk was full or the
power failed in the middle of a write. This is the only case in which the
ledger may be edited, and only like this:

1. Stop the service: `stop_job app.edge.fund-pool`
2. See that the disk has room: `df -h ~`. If it is full, make room first.
3. Name the file that the error names: `FILE=<YYYY-MM>.jsonl`
4. Keep a copy, outside the ledger's folder:

   ```sh
   cp -p "$POOL/ledger/$FILE" "$POOL/$FILE.unfinished"
   ```

5. Remove the unfinished last line, and nothing else:

   ```sh
   /usr/bin/perl -0777 -pi -e 's/[^\n]*\z//' "$POOL/ledger/$FILE"
   ```

6. See what changed: `diff "$POOL/$FILE.unfinished" "$POOL/ledger/$FILE"`
   shows one line that is gone, with `No newline at end of file`.
7. See that the file is still private: `ls -l "$POOL/ledger/$FILE"` shows
   `-rw-------`. If not, `chmod 600` it.
8. `pool check` shows `ok      ledger`.
9. Start the service: `start_job app.edge.fund-pool`

Never complete the line by hand. Nothing is lost without it. A payment is
entered before it is sent, so one whose `intent` was cut off was never sent. One
whose `sent` or `saved` was cut off is [open](#an-open-payment). If you were
running `settle`, or a caller was sending a `record`, do that again.

**When it says that a file `is missing`**, find that very file where it was
moved to, and put it back. If it is gone, leave the service stopped.

**When it says `is open to other users`**, `chmod 600` the file it names. When
it says that the directory is not this user's own with mode 0700, `chmod 700`
the folder.

**When it says anything else**, change nothing. Leave the service stopped, keep
the whole folder as it is, and ask whoever maintains this code.

`ledger unavailable` from a service that runs means that a write failed. See
that the disk has room, and restart the service. If it does not start, the
ledger's last line is unfinished, as above.

## The routes

These seven, and no other. This is the whole contract, for whoever writes a
client.

Every request has `Authorization: Bearer <client key>`. A body is JSON of 256
KiB at most, and a field that is not listed is refused. The `GET` routes take no
body. An amount is a whole number as text, in the smallest unit of its currency.
`feeNative` is always in the chain's own coin, and `feeUsd` is a number.

| Route           | What it does                                                                                                |
| --------------- | ----------------------------------------------------------------------------------------------------------- |
| `POST /fund`    | pays an amount of a currency to an address, once for its `requestId`                                        |
| `POST /lease`   | lends a spend wallet for some minutes, with its private key                                                 |
| `POST /release` | takes it back, with what it holds                                                                           |
| `POST /recover` | brings home what is left on a failed run's keys                                                             |
| `GET /budget`   | the day's and the month's spend, the balances, the spend wallets, the open payments, and the engine's state |
| `GET /wallets`  | the funding wallets' addresses and balances                                                                 |
| `POST /record`  | enters a payment that the service did not make                                                              |

A caller that got no answer sends **the same request again**. It may wait 19
minutes for `fund`, 25 for `lease`, 30 for `release` of one currency and 20 more
for each further one, and 50 for `recover`. The other routes answer within two
minutes.

### What each route takes and answers

All of `fund`, `lease`, `recover` and `record` also take `runId`, `lane`,
`scenario` and `surface`: who asks. Each of these, `requestId`, `folder`,
`leaseId` and a key's `name` is a text of 1 to 200 characters, with no control
character. An address or a txid is 1 to 200 letters and digits.

**`POST /fund`**

| Takes          |                                                                                                        |
| -------------- | ------------------------------------------------------------------------------------------------------ |
| `requestId`    | the caller's own name for this payment. The same one never pays twice, also after a restart            |
| `currency`     | a name in the settings' `assets`                                                                       |
| `address`      | who is paid                                                                                            |
| `nativeAmount` | from the chain's [least payment](#add-another-chain), for its own coin, up to the currency's `maxFund` |

It answers `{ id, txid, feeNative, feeUsd }`. `id` is the payment's intent id. A
repeat has the same answer.

**On the XRP Ledger, 200 means that the ledger took the payment, and not that it
arrived.** The ledger can take one, keep its fee and move nothing else: when the
address needs a destination tag, or has no trust line for the token. So look the
`txid` up at an XRP node, with its `tx` command. The payment arrived when the
answer has `"validated": true` and its `meta.TransactionResult` is
`tesSUCCESS`. With `"validated": true` and any other result it never will: mend
the cause, and ask with a new `requestId`. When the node does not know it, or
has not validated it, ask the node again until 10 minutes after the 200 **and**
until it has validated more than 20 ledgers since then, as
[the chain's check](#the-check-for-each-chain) shows. A ledger that stood still
can take the payment when it goes on. If it is still not validated after both, it
never will be, and the pool's wallet pays nobody until a person has mended that.
Tell a person, who does the steps of
[a payment the chain dropped](#a-payment-the-chain-dropped). Ask with a new
`requestId` only after that, and **never send the old one again**: it would pay
a second time.

**`POST /lease`**

| Takes                      |                                                                                                        |
| -------------------------- | ------------------------------------------------------------------------------------------------------ |
| `requestId`                | the caller's own name for this lease                                                                   |
| `chain`                    | a name in the settings' `chains`                                                                       |
| `ttlMinutes`               | a whole number, from 1 to the settings' `maxLeaseMinutes`                                              |
| `currency`, `nativeAmount` | optional, and only together: a top-up of the wallet, in a currency of that chain, with `fund`'s limits |

It answers `{ leaseId, walletType, address, importText, expiresAt, topUp }`.
`importText` is **the wallet's private key**: keep it out of every log.
`expiresAt` is a time in UTC. `topUp` is `null`, or what `fund` answers.

- While the lease is held, a repeat has the same answer.
- At `expiresAt` the wallet's return begins by itself. From then on the lane must
  not use it.
- When the top-up fails, the lease ends at once, and a repeat gets `lease over`.
- After `stopping` or `ledger unavailable`, or when the service ended in the
  middle of the call, a repeat goes on with the same lease.

**`POST /release`** takes `{ leaseId }`. It sends every token and then the coin to
the funding wallet, and looks again until nothing is left to send. It answers
`{ returned }`, a list of `{ currency, nativeAmount, txid, feeUsd }` with every
payment that this lease's return made. A repeat goes on where the last one
stopped, and has the same answer once the return is over. The service also goes
on with it by itself, every 5 minutes.

**`POST /recover`**

| Takes    |                                                                                                                                                                         |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `folder` | the caller's own name for this set of keys. A repeat with the same `keys` joins a call that is still under way, and one with other `keys` is refused until that is over |
| `keys`   | 1 to 50 of `{ name, walletType, privateKeys }` or `{ name, walletType, wif }`, each with its own `name`                                                                 |

`walletType` is as in the settings, such as `wallet:litecoin`. `privateKeys` is an
object with a wallet's raw keys, as Edge has them: its `format` is a text and its
`coinType` a number, where it has them. `wif` is one lone private key of
Bitcoin, Litecoin or Dogecoin; for any other chain send `privateKeys`. What it
answers is [below](#what-recover-answers).

**`GET /budget`** answers all of this also when the engine does not, with `null`
for what it cannot tell:

| Field          |                                                                                                                                                                     |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `day`, `month` | `{ spent, reserved, cap, remaining }` in USD, for the UTC day and month. `reserved` is what payments under way may cost                                             |
| `balances`     | a list of `{ currency, nativeAmount, usd, floor, belowFloor }` for the funding wallets                                                                              |
| `spendWallets` | a list of `{ chain, walletId, transactions, leased, stranded }`                                                                                                     |
| `ranToday`     | each lane that leased, paid, recovered or recorded something today: a list of `{ lane, surface }`                                                                   |
| `unresolved`   | the [open payments](#an-open-payment), each `{ id, purpose, currency, nativeAmount, day, txid }`                                                                    |
| `engine`       | `{ state, lastTouch }`, where `state` is `ready`, `loading` or `unavailable`, and `lastTouch` is `null` or `{ at, ok }`, the last try to keep the account signed in |

`"stranded":true` means that the wallet holds a token that cannot be sent home.
It is not free until a person has mended that: see
[a token that cannot be sent home](#a-token-that-cannot-be-sent-home).

**`GET /wallets`** answers a list of `{ currency, address, nativeAmount,
displayAmount, synced }`. Three of them can be `null`:

- `address`: the wallet is not loaded.
- `nativeAmount`: the wallet is not loaded or not `synced`, or it does not have
  the token enabled, also when it is `synced`.
- `displayAmount`: the same, or the engine has no way to write the amount.

**`POST /record`**

| Takes                      |                                                                        |
| -------------------------- | ---------------------------------------------------------------------- |
| `kind`                     | `send`, `return`, `swap` or `topUp`                                    |
| `currency`, `nativeAmount` | what was paid                                                          |
| `txid`                     | its transaction. Each is entered once                                  |
| `feeNative`                | the network fee, in the chain's own coin                               |
| `received`                 | for a `swap`, and only then: `{ currency, nativeAmount }` that it gave |

It answers `{ id, feeUsd, spreadUsd }`. It is never refused for the caps. But a
fee, or a loss of a `swap`, that is more than the cap of a whole day is taken
for a slip, and gets `400` with nothing entered.

While a payment of the pool is open and has no txid, a `record` of the same
currency and amount, with or without its fee, may be that same payment. It gets
`409` with `unresolved` and that payment's `id`. A person closes the payment
with `settle`, which also takes its txid: see
[an open payment](#an-open-payment). If the `record` was for something else, it
is sent again after that, and is entered. While the service is still sending
that payment, the answer is `503` with `busy`, and the caller sends the `record`
again in a minute.

`release` and `recover` also bring home a token that the settings do not name.
In `returned`, `sent` and `dust` its currency is `<chain>/<token id>`.

### When a request fails

An answer other than 2xx is `{ error, code }`. `error` is for a person, and its
words can change. A client goes by `code`. With `unresolved` there is an `id`
too: the payment's intent id, by which a person closes it.

`lease`, `release` and `recover` can make several payments. For them the table
speaks of the step that failed. What was sent before it stays sent, is in the
ledger, and is not sent again by the repeat.

`release` and `recover` take no `requestId`. Where the table names it, the
`leaseId` stands for it in `release`, and the `folder` with the same `keys` in
`recover`.

Two answers have no JSON, and nothing moved for them. A request that takes more
than 20 seconds to arrive gets a bare `408`. A connection beyond the 64 that the
service holds at once is closed with no answer.

| Status | `code`                          | The money                                                                                                                                                                | The caller                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------ | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400    | `bad request`                   | none moved                                                                                                                                                               | mends the field that `error` names                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 400    | `request id reused`             | none moved                                                                                                                                                               | takes a new `requestId`: this one was used for another request. In `recover`: a call with this `folder` and other `keys` is under way, so it waits for that or takes another `folder`                                                                                                                                                                                                                                                                                   |
| 401    | `bad key`                       | none moved                                                                                                                                                               | uses its client key                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 404    | `no route`                      | none moved                                                                                                                                                               | asks for one of the seven                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 404    | `unknown lease`                 | none moved                                                                                                                                                               | has a wrong `leaseId`                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 409    | `already recorded`              | none moved                                                                                                                                                               | is done: the ledger has this `txid`                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 409    | `blocked: no free spend wallet` | none moved, and nothing is lent                                                                                                                                          | asks again later: every wallet is lent or worn out, or the free ones do not accept the token, which a person must mend. If it goes on, it tells a person                                                                                                                                                                                                                                                                                                                |
| 409    | `blocked: payment amount`       | none moved                                                                                                                                                               | asks for **another amount**, less by the chain's [least payment](#add-another-chain) or by more, with a new `requestId`. The same amount is refused again, and one that is only a little different can be too: the payment leaves change that the chain does not take, or it is the same transaction as [another one](#a-payment-the-chain-dropped). A `lease` is over then, so it asks for a new one with another top-up. In `release` and `recover` it tells a person |
| 409    | `blocked: pool budget`          | none moved                                                                                                                                                               | asks again on the next UTC day, or in the next month: a cap or the currency's `dailyFunds` is reached                                                                                                                                                                                                                                                                                                                                                                   |
| 409    | `blocked: pool funds`           | none moved                                                                                                                                                               | tells a person. The funding wallet holds too little. In `release` and `recover`: a wallet's coin does not pay for sending its token                                                                                                                                                                                                                                                                                                                                     |
| 409    | `lease over`                    | a top-up may have been paid, and comes home with the wallet                                                                                                              | asks for a new lease, with a new `requestId`                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 409    | `unresolved`                    | none by this call. An **earlier** one broadcast this payment, and it is not known whether it was sent                                                                    | asks again later with the **same** `requestId`, never with a new one. A `lease` is [the exception](#after-unresolved)                                                                                                                                                                                                                                                                                                                                                   |
| 409    | `unresolved`, from `record`     | none moved, and nothing is entered                                                                                                                                       | tells a person: this may be the open payment that `id` names. See [`record`](#what-each-route-takes-and-answers)                                                                                                                                                                                                                                                                                                                                                        |
| 409    | `wallet on hold`                | none by this step. A payment of the same wallet is open: **another** one, or in `release` and `recover` also one that an earlier call of the same made. There is no `id` | asks again later with the same `requestId`. If it lasts more than 15 minutes, a person closes [the open payment](#an-open-payment)                                                                                                                                                                                                                                                                                                                                      |
| 413    | `too large`                     | none moved                                                                                                                                                               | sends less than 256 KiB                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 500    | `internal error`                | not known                                                                                                                                                                | asks again with the same `requestId`, which never pays twice                                                                                                                                                                                                                                                                                                                                                                                                            |
| 502    | `refused by the engine`         | none moved: it was refused before it was broadcast                                                                                                                       | looks at the address and the amount. It can ask again with the same `requestId`. In `release` and `recover` it tells a person when it goes on: the pool may not accept a token, which [only a person can mend](#a-token-that-cannot-be-sent-home)                                                                                                                                                                                                                       |
| 502    | `unresolved`                    | **this call** broadcast the payment, and it may have moved                                                                                                               | asks again later with the **same** `requestId`, never with a new one. A `lease` is [the exception](#after-unresolved)                                                                                                                                                                                                                                                                                                                                                   |
| 503    | `busy`                          | none moved                                                                                                                                                               | asks again in a minute, with the same request: other payments were first, or another call of `recover` or the service itself works on the key, or for a `record` the pool is sending a payment that it may be, or the payment came out as the same transaction as another one, which the repeat does not                                                                                                                                                                |
| 503    | `engine unavailable`            | none moved                                                                                                                                                               | asks again. If it goes on, a person [signs in](#after-the-mac-or-the-engine-restarts)                                                                                                                                                                                                                                                                                                                                                                                   |
| 503    | `ledger unavailable`            | none moved                                                                                                                                                               | tells a person: nothing is paid until the service restarts                                                                                                                                                                                                                                                                                                                                                                                                              |
| 503    | `no price`                      | none moved                                                                                                                                                               | asks again in some minutes                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 503    | `stopping`                      | none moved                                                                                                                                                               | asks again when the service is back                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 503    | `wallets loading`               | none moved                                                                                                                                                               | asks again in a minute or two. If it goes on for more than 15 minutes, it tells a person: see [a wallet that waits](#a-wallet-that-waits). For `privateKeys` in `recover` it tells a person only after 45 minutes. It asks again **at once** when the call took a minute or more, and else after 20 seconds: see [a history that takes long](#a-history-that-takes-long)                                                                                                |

#### After `unresolved`

The service closes the payment by itself when its wallet shows
it, and the same `fund` then answers 200. If it does not within 15 minutes, a
person does it: see [an open payment](#an-open-payment). When that person enters
that it was never sent, the same `fund` pays.

A `release` or `recover` that got `unresolved` gets `wallet on hold` when it is
repeated, for as long as its own payment is open. Once that is closed, by the
service or by a person, the same request goes on from there.

A `lease` whose top-up is `unresolved` is over, whatever becomes of the payment.
What arrived comes home with the wallet. The caller sends the same request once
more. When the answer is `lease over` or again `unresolved`, it asks for a new
lease, with a new `requestId`.

`internal error` means that the service failed in a way that nobody foresaw. If
it goes on, the service's log has a line that begins with `An unforeseen`, or
has those words in it. Give that line to whoever maintains this code.

### What `recover` answers

It answers 200 with `{ recovered, results }`. `results` has one entry for each
key, `{ name, outcome, reason, sent, dust }`, and `recovered` is true when none
of them is `failed`. `sent` lists `{ currency, nativeAmount, txid, feeNative,
feeUsd }`, and `dust` lists `{ currency, nativeAmount }`, whose amount is `null`
when it is not known. The same key listed twice has its payments told once.

| `outcome`   | Meaning                                                                                                                   | The caller                  |
| ----------- | ------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| `recovered` | all that could be sent is sent. For a `wif`, the sweep is also in a block                                                 | deletes the key             |
| `empty`     | it holds nothing. For `privateKeys` an earlier call can have brought it all home. For a `wif`, the service never swept it | deletes the key             |
| `dust`      | it holds too little to pay a fee, or less than the chain takes. `dust` says what is left                                  | deletes the key             |
| `failed`    | it is not finished. `reason` says why. `sent` still has what was sent                                                     | keeps the key: see `reason` |

**Nothing else is a ground for a program to delete a key**: no line of a log or
of the ledger, and no block explorer. Nor is one of these answers, when a person
moved the key's money by hand, or while a caller's own sweep of it is in no
block. See [a key that is kept](#a-key-that-is-kept).

A `recovered` key can have `dust` too, such as the rest of a token that grows by
itself. It is what the last look at the wallet left, also when the service could
not look once more at the end of the call. A `reason` is a `code` of
[the table above](#when-a-request-fails), or one of these. `busy` can last for up
to three hours, when the service itself works on the key four days after a call.

| `reason`                                     | The caller                                                                                                    |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `sent, not confirmed`                        | calls again some minutes later                                                                                |
| `out of time`                                | calls again: the call had no time left for this key                                                           |
| `not a wallet type of the pool`              | keeps the key for a person: the settings have no such chain                                                   |
| `no seed or key to import`                   | keeps the key for a person: `privateKeys` has none for this chain                                             |
| `the import has another format or coin type` | keeps the key: the pool account gives it other addresses, so [the service cannot end it](#a-key-that-is-kept) |

**A `wif` is never `recovered` by the first call.** The key is the only way to
its money, and a chain can drop a payment that it took. So the first call sends
the sweep and answers `failed` with the reason `sent, not confirmed`, with the
payment in `sent`. The caller keeps the key and calls again some minutes later:

- The sweep is in a block: `recovered`, with that sweep in `sent`. Every later
  call answers the same.
- It still waits: `sent, not confirmed` again. Nothing more is paid.
- The chain dropped it: the call sweeps again. When that comes out as the same
  transaction, it is the same payment, with the same `txid` and no second fee.
  Otherwise it is another one that spends the same coins, so only one of the
  two can land. Until one does, `sent` has both.

So `sent` can name a payment that an earlier answer named too. Count each `txid`
once.

**When it still waits after a day**, [set the key aside](#a-key-that-is-kept).
Somebody may have moved its money by hand. Then this answer never ends.

A service that is told to stop meanwhile, or whose ledger fails, answers `503`
with `stopping` or `ledger unavailable`. When the call has already sent
something, or may have, it answers 200, and each key that it did not finish is
`failed` with that reason, or with `unresolved` for a payment that may have been
sent. `sent` has what was sent, so read it before you call again.

A caller that sweeps a key itself, and not with `recover`, waits until that sweep
is in a block. Then it calls `recover`, and deletes the key on `recovered`,
`empty` or `dust`. Never before: the service does not know that sweep, and
answers `empty` as soon as the key shows nothing, also when the chain drops the
sweep later. When the caller is gone before it saw the sweep in a block, it
keeps the key, and a person looks for the sweep in a block explorer.

For `privateKeys` the pool account keeps the key, so `recovered` does not wait
for a block. A payment that is dropped after that is
[made again by the service](#a-recovered-keys-wallet-that-stays). `sent` has only
what this call sent. What an earlier call sent is in the ledger, and not in a
later answer.

#### A history that takes long

`empty` and `dust` for `privateKeys` need a reading of the whole wallet that
ended less than a minute before the service decides. When the call had more to do
since then, such as to send what its other keys hold, it reads the wallet again
at its end. The wallets of a call are taken out of the account one after another,
so with many keys and a slow engine one can be read several times. When the
engine takes longer than that minute to show what was read, the answer is
`wallets loading` too.

A call waits 10 minutes for a reading, which then goes on by itself for up to 45.
The next call sends home what that one showed, if it comes **within 90 minutes of
the reading's start** and neither the engine nor the service was restarted
meanwhile. Later than that the reading begins anew. So call again within the
hour, and not once a day.

But when the reading showed nothing, that counts only for a call that waits as
the reading ends, or that comes within the minute after it. So call again **at
once** after a `wallets loading` that took a minute or more, until 45 minutes are
over. One that came sooner did not wait for a reading, so pause 20 seconds before
the next call. Leave out the keys that are finished. With longer pauses, a
key that holds nothing, and whose history takes more than 10 minutes to read,
can be `failed` in every call.

If calling at once does not end it, [set the key aside](#a-key-that-is-kept).

#### A key that is kept

Keep a key until a `recover` call answers `recovered`, `empty` or `dust` for it.
**One whose money a person moved by hand is kept for good**, whatever a later
`recover` answers. That is not so for a key that the calling program swept
itself: see [above](#what-recover-answers). To set a key aside, move its file out of the folder that the
client calls with, to a place kept for such keys, with a note of its chain, the
date and which of these it is:

- **Its wallet does not load, and a person archived it:** do not call with it until
  [that wallet loads again](#a-wallet-that-will-not-load).
- **Another format or coin type:** look first whether the file has the `format`
  and the `coinType` that Edge gave the wallet. When one is missing, put it back
  and call again. Otherwise the service cannot end this key. Its money can only
  be moved by hand, by somebody who knows that wallet, with the service stopped.
- **`not a wallet type of the pool`:** the settings have no such chain.
  [Add it](#add-another-chain), and call with the key again.
- **`no seed or key to import`:** look whether `privateKeys` is all that Edge gave
  for the wallet, and whether `walletType` is that wallet's. If both are right,
  the service cannot end this key either.
- **A `wif`:** the service does nothing by itself, so call with it again every few
  days until one of the three answers comes.
- **Any other:** call with it again at any later time. When the pool account has
  its wallet, the service [goes on by itself](#a-recovered-keys-wallet-that-stays)
  four days after the first call. With the log line
  `The engine has not loaded every wallet`, see [a wallet that waits](#a-wallet-that-waits).

## The files

| In `~/fund-pool`      | Holds                                                                                       |
| --------------------- | ------------------------------------------------------------------------------------------- |
| `env`                 | the shell's settings for these steps                                                        |
| `pool.json`           | the service's settings                                                                      |
| `ledger/`             | one file a month, only ever added to. Back it up by copying; never put an older copy back   |
| `clients.json`        | the hash of each client key                                                                 |
| `tls.cert`, `tls.key` | the certificate and its private key                                                         |
| `service.log`         | one line for each request, and what a person should look at. No key, token, body or address |
| `engine.log`          | what the engine prints                                                                      |

The code's tests run on a fake engine, with `npm run test:runner`. They need
macOS, since the ledger's lock is one of macOS's own.
