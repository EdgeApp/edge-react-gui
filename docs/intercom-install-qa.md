# In-app Intercom identity — QA build only

Build ID (both platforms):
`app.edge.intercomqa`. This is a separate Android app / iOS Simulator app, not a
production change. Do not distribute these binaries outside private QA, use customer profiles, or
include the Messenger Unified Secret or a JWT in Git, the build, logs, or chat.

**Mason handoff.** After merging into `jared/build-handoff`, request workflow
`intercom-qa` at the merged upstream commit. Do not request the normal
`build` workflow for this experiment. The QA workflow produces an arm64 Android
APK and an arm64 iOS Simulator ZIP in the run's private artifacts. No push
trigger, install-catalog publication, release signing, or TestFlight upload.
Both stages use the project's existing native Edge API signer, not an Intercom
key. No JWT or device fixture belongs in Mason.

Retrieve only the artifacts for the requested commit and successful stages;
verify the enclosed SHA-256 before installing into the separate QA slot.
The ZIP is for Simulator, not a physical iPhone. Use only throwaway QA
accounts for account-switch or device-authorization checks.

**What runs.** Help and Authorize Device use the existing Web Messenger page.
The QA adapter is restricted to this app slot and Edge's existing support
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
