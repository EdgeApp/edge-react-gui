# In-app Intercom identity — QA build only

**Build and download.** Request `intercom-qa` on the exact merged commit of
`jared/build-handoff`. Both stages publish to the existing Mason catalog app
`app.edge.develop`, variant `intercom-qa`: Android arm64 APK and arm64 iOS
Simulator ZIP. Select the matching run/commit, branch, platform and variant;
verify each file's size and SHA-256 against its catalog entry before installing.
These are catalog builds for testers who can see the app and branch, not private
run artifacts. The ZIP is not for a physical iPhone. There is no push trigger, default variant,
production release signing, or TestFlight upload. No merge into Develop is needed.

**Install only on a clean QA target.** These files use the same app ID as
ordinary Edge Develop, not a separate slot. Do not install over an existing
Develop wallet or uninstall it to resolve a signing conflict. Use a fresh
emulator, Simulator, or dedicated empty Android device and throwaway accounts.
The APK is debuggable for QA fixture provisioning and is not signed with the
Develop release certificate. Only distribute within the authorized QA audience;
do not put a customer identity, Messenger signing secret, JWT or fixture in
Mason. The native Edge API signer is not an Intercom credential.

**What runs.** The Intercom experiment is off by default, including in
normal Develop and Beta builds. Only this workflow seeds
`ENABLE_INTERCOM_QA: true`, with live Edge servers (no Maestro/tester flag).
Help and Authorize Device use the existing Web Messenger page.
The QA adapter also checks the Develop app ID and Edge's existing support
origin/workspace/API. On the first Live Chat open it makes a random synthetic
identity in private, non-backed-up app storage; it is independent of account,
wallet, username, email and Lock ID. Existing build/authorization context is
unchanged. All later opens on the same install use that ID. A fresh install may
get a different ID. Local signed-token provisioning replaces a server for this
experiment only; nothing here automatically issues production tokens.

**Provisioning.** Use a clean QA install and a labeled test conversation.
Opening Live Chat once creates `edge-chat-qa-install-v1/id` under the app's
private documents directory (Android files directory; iOS Documents).
Use that generated test ID (not an email or customer ID) when requesting a
short-lived **Messenger JWT**, signed off-device by the authorized key holder.
The payload is restricted to that exact `user_id`, numeric `iat` and `exp`
(maximum 30 minutes). Intercom verifies the signature; local shape and expiry
checks are not evidence the workspace accepted it.

Place a private fixture named `edge-chat-qa-install-v1.json` inside **that QA
app's** caches directory, using a private local file transfer, not a URL,
clipboard in a chat, or token on a command line. JSON shape:
`{"mode":"boot","token":"<short-lived QA token>"}` (or mode `manual`).
Open a new Help → Live Chat modal to load the fixture. Do not clear shared
WebView data, touch the normal Edge install, or enable workspace enforcement.
No Intercom configuration or serverless deployment is needed.

- **boot:** starts identified from the first page load. Returning anonymous
  QA leads can be exercised with their original WebView data intact.
- **manual:** starts anonymously. After sending a labeled QA message, use
  **Identify QA chat** in the open chat, then send a follow-up without a
  refresh. The click requests identification; it is not proof of success.
  Change back to boot mode for the reopen/restart portion.
- **Fallback:** missing, malformed, wrong-install and expired fixtures open
  Help without claiming an identity. If a signed widget cannot initially
  load, the build retries without a token before the existing support-site
  fallback. Existing cookies may resume a session; this does not prove a new
  signed authentication. A visible composer is not reloaded by late failure.

**Live proof, still separate from building.** For Android and iOS Simulator,
confirm the test-only User ID and conversation on the Inbox side, receive an
agent reply, reply from the same composer, and reopen after force-quit. Verify
continuity across logged-out and account-switch entry points without sending
real account details. A missing history during outage is not a continuity pass.
Use separate isolated QA installs for fresh-state cases. Delete the short-lived
fixture after the run. No cross-device deduplication or automatic customer
contact consolidation is claimed.
