# Stealth Send and Stealth Swap: send to any address, on any chain, privately

| | |
|---|---|
| Status | Implemented (pending dependency publishes) |
| Author | Jon Tzeng |
| Reviewer | - |
| Last updated | 2026-11-12 |
| Repos | [edge-react-gui](https://github.com/EdgeApp/edge-react-gui), [edge-core-js](https://github.com/EdgeApp/edge-core-js), [edge-exchange-plugins](https://github.com/EdgeApp/edge-exchange-plugins), [edge-info-server](https://github.com/EdgeApp/edge-info-server) |
| Implementation | [edge-react-gui#6066](https://github.com/EdgeApp/edge-react-gui/pull/6066), [edge-core-js#730](https://github.com/EdgeApp/edge-core-js/pull/730), [edge-exchange-plugins#469](https://github.com/EdgeApp/edge-exchange-plugins/pull/469) |
| Supersedes | prototype PRs [#6054](https://github.com/EdgeApp/edge-react-gui/pull/6054), [#6031](https://github.com/EdgeApp/edge-react-gui/pull/6031) (kept open as reference) |
| Related | [Asana task](https://app.asana.com/0/1215088146871429/1216251688512498) |

<!-- tdd-code-fingerprint: ded6c2f942f75cec31ca279fc204d5fd9b69e78a -->

This document describes what is built on branch `jon/stealth-send-swap` across the three repos above. Direction came from the Asana task and its UI proposal A, plus follow-up operator comments on the task. The code is the source of truth: every code block is quoted from the branch and captioned with a link pinned to the commit it was quoted from.

## Contents

1. [Problem](#1-problem)
2. [Prior art](#2-prior-art)
3. [Goals and non-goals](#3-goals-and-non-goals)
4. [Design overview](#4-design-overview)
5. [Detailed design: edge-core-js](#5-detailed-design-edge-core-js)
6. [Detailed design: edge-exchange-plugins](#6-detailed-design-edge-exchange-plugins)
7. [Detailed design: edge-react-gui](#7-detailed-design-edge-react-gui)
8. [The send scene UX, end to end](#8-the-send-scene-ux-end-to-end)
9. [Testing](#9-testing)
10. [Phase history](#10-phase-history)
11. [Decisions](#11-decisions)
12. [Glossary](#12-glossary)
13. [References](#13-references)
14. [Post-implementation retrospective](#14-post-implementation-retrospective)

## 1. Problem

Edge can send an asset to an address on its own chain, and it can swap between two wallets the user holds. It cannot do the thing users actually ask for: pay someone whose address is on a different chain, or send without the recipient being able to link the payment back to the sender's wallet.

Both limits show up in ordinary payment flows:

- **Cross-asset send.** A user holding ETH who owes someone 0.25 LTC has to swap ETH to LTC into their own wallet, then send. Two operations, two fees, and the swap leg needs a Litecoin wallet they may not want.
- **Privacy.** Every ordinary send writes a direct sender-to-recipient edge on chain. The recipient, and anyone reading the chain, can walk back to the sender's wallet and its balance history.

A swap provider that pays out to an arbitrary address solves both, because the provider address sits between sender and recipient. Edge's swap stack could not express that: `EdgeSwapRequest` required a `toWallet`, an `EdgeCurrencyWallet` the user owns.

## 2. Prior art

**Prototype PRs [#6054](https://github.com/EdgeApp/edge-react-gui/pull/6054) and [#6031](https://github.com/EdgeApp/edge-react-gui/pull/6031)** proved the flow but are not shippable. They add a parallel `HoudiniSendScene` reached by rerouting the wallet Send button from `TransactionListTop`, hardcode four destination chains with hand-written `memoNeeded` flags, recreate the price-delta UI that `SwapConfirmationScene` already has, and fake the destination wallet in GUI code. The fork means every other send entry point in the app keeps the old behavior.

**A GUI-built fake destination wallet** was tried first and does not work. The object has to cross the [yaob](#yaob) bridge into the core to reach the swap plugin, and a plain JavaScript object's function properties do not survive that wire format, so any plugin call on it fails. This is the finding that moved the synthetic wallet into the core, recorded in [Decision: build the synthetic destination wallet in the core](#build-the-synthetic-destination-wallet-in-the-core).

**Existing swap-provider address entry** (the "send to address" some providers expose) is not reusable either: it lives inside the swap scenes and assumes the user is trading between their own assets, so it does not give the send scene a destination.

## 3. Goals and non-goals

Goals:

- Send from any wallet to an address on any chain the provider serves, from the ordinary send scene.
- Offer a privacy-routed send (Stealth Send) and a privacy-routed swap (Stealth Swap) that pin the request to the privacy provider.
- Accept the recipient address through every entry path a user might reach for: paste, typed entry, and scanned QR.
- Leave every constrained send flow exactly as it is: payment protocol, [FIO](#fio) requests, deep links, and any caller that pre-locks tiles or takes over broadcast.

Non-goals:

- **Token detection from a pasted address.** A pasted address picks a chain and the payout defaults to that chain's coin. An address has the same format for every asset on its chain, so a token payout is picked by hand, see [What the recipient receives](#what-the-recipient-receives).
- **A Max button in swap-send mode.** Max is pressed in the plain send. A max that is still standing when the send becomes a swap is sized by the provider, see [Linked amounts](#linked-amounts).
- **Multiple recipients with swap-send.** Gated off in both directions, see [Multi-recipient gating](#multi-recipient-gating).
- **Telling two [EVM](#evm) chains apart from a bare address.** Physically impossible from the address alone; see [Decision: ask the user when the address format is ambiguous](#ask-the-user-when-the-address-format-is-ambiguous).

## 4. Design overview

| Repo | Deliverable | Scope |
|---|---|---|
| [edge-core-js#730](https://github.com/EdgeApp/edge-core-js/pull/730) | `EdgeSwapSendRequest` beside `EdgeSwapRequest`, core-built [synthetic destination wallet](#synthetic-destination-wallet), `EdgeTxActionSwapSend`, `EdgeCurrencyConfig.parseUri` | [Section 5](#5-detailed-design-edge-core-js) |
| [edge-exchange-plugins#469](https://github.com/EdgeApp/edge-exchange-plugins/pull/469) | Houdini plugin, chain mapping, destination-[memo](#memo) threading, the `swapSend` action | [Section 6](#6-detailed-design-edge-exchange-plugins) |
| [edge-react-gui#6066](https://github.com/EdgeApp/edge-react-gui/pull/6066) | Send scene becomes a send-to-address swap, Stealth toggles, cross-chain address entry | [Section 7](#7-detailed-design-edge-react-gui) |

The seam is one request type. The GUI describes the destination as data (an `EdgeSwapSendRequest` naming a chain and its addresses); the core turns that description into an object shaped like a wallet; the plugin consumes it through the wallet surface it already knows. No plugin needs to learn about addresses-instead-of-wallets to quote one. The plugin that wins does name the result, by writing a `swapSend` action instead of a `swap` action, because it is the one party that knows the destination was an address and whether the route was private.

```mermaid
sequenceDiagram
  box edge-react-gui
    participant Send as SendScene2
  end
  box edge-core-js
    participant API as swap-api
    participant Synth as synthetic-wallet
  end
  box edge-exchange-plugins
    participant Plug as houdini plugin
  end
  participant H as Houdini API

  Send->>API: fetchSwapQuotes({ toPluginId, toAddresses, toMemos, privacy }, stealthOptions)
  API->>API: resolveSwapRequest: send request becomes toWallet
  API->>Synth: makeSyntheticDestinationWallet(currencyConfig, toAddresses, toMemos)
  Synth-->>API: bridgified EdgeCurrencyWallet
  API->>Plug: fetchSwapQuote(request with toWallet = synthetic)
  Plug->>Plug: getAddress(toWallet) / getDestinationMemos(toWallet)
  Plug->>H: GET /tokens, GET /quotes
  H-->>Plug: routes
  Plug->>H: POST /exchanges (destinationTag from memos)
  H-->>Plug: deposit address
  Plug-->>Send: EdgeSwapQuote (pays the deposit address, saves a swapSend action)
```

## 5. Detailed design: edge-core-js

### The request contract

A send to an address is its own request type rather than an optional field on the wallet-to-wallet one. `EdgeSwapRequest` keeps its required `toWallet`, and `EdgeSwapSendRequest` names the destination chain and addresses in its place. Both share `EdgeSwapRequestBase`, which carries the source, the amount, and the route-privacy requirement.

[`src/types/types.ts`](https://github.com/EdgeApp/edge-core-js/blob/master/src/types/types.ts)
```ts
/**
 * A swap between two wallets. This is also the resolved shape swap plugins
 * receive: for an `EdgeSwapSendRequest`, `toWallet` is a synthetic destination
 * wallet the core builds from the destination address.
 */
export interface EdgeSwapRequest extends EdgeSwapRequestBase {
  toWallet: EdgeCurrencyWallet
}

/**
 * A swap that pays out to an address rather than one of the user's wallets.
 */
export interface EdgeSwapSendRequest extends EdgeSwapRequestBase {
  toPluginId: string

  /** The destination addresses. The first entry is the payout address. */
  toAddresses: EdgeAddress[]

  /**
   * Destination memos (e.g. an XRP destination tag) for memo-required payout
   * chains. Swap plugins read them off the synthetic destination wallet's
   * `getMemos` (see `EdgeSyntheticDestinationWallet`).
   */
  toMemos?: EdgeMemo[]
}
```

Two types instead of one type with two optional fields means the compiler, not a runtime check, rules out a request with no destination, and every existing caller of `EdgeSwapRequest` keeps a `toWallet` it can read without a null guard. `toAddresses` is the same `EdgeAddress` list `getAddresses` returns, so a chain with several address formats can pass them all.

The `getMemos` split matters: a request field the plugin could read directly would give plugins two ways to find destination memos, one of which does not exist on real wallets. Routing memos through the wallet surface keeps one code path in the plugin.

### Resolving the request

`resolveSwapRequest` in `src/core/swap/swap-api.ts` passes a wallet request through, refuses one that carries both shapes, validates the destination plugin and token, and builds the synthetic wallet from the rest:

[`src/core/swap/swap-api.ts`](https://github.com/EdgeApp/edge-core-js/blob/bf0b9b6e07210b33a45f7262193d824d96d827aa/src/core/swap/swap-api.ts)
```ts
  const { toPluginId, toAddresses, toMemos, ...base } = request
```

Destructuring the send fields off is what keeps the resolved request re-submittable: `quote.request` rides back to the GUI carrying only `toWallet`, so resubmitting it cannot trip the both-shapes check.

### The synthetic wallet

`src/core/swap/synthetic-wallet.ts` builds an object backed by the real `EdgeCurrencyConfig` the core already holds, so `currencyInfo` and `allTokens` are authentic while `getAddresses` returns the caller's addresses and `getReceiveAddress` returns the first:

[`src/core/swap/synthetic-wallet.ts`](https://github.com/EdgeApp/edge-core-js/blob/bf0b9b6e07210b33a45f7262193d824d96d827aa/src/core/swap/synthetic-wallet.ts)
```ts
export function makeSyntheticDestinationWallet(
  currencyConfig: EdgeCurrencyConfig,
  toAddresses: EdgeAddress[],
  toMemos: EdgeMemo[] = []
): EdgeCurrencyWallet {
```

The id prefix (`synthetic://`) is a public contract: plugins branch on it to skip address-type lookups that make no sense for a pasted address, and to write a `swapSend` action rather than a `swap` action (see [Section 6](#6-detailed-design-edge-exchange-plugins)).

The wallet is bridgified so plugin calls work unchanged across the core's WebView boundary, and anything bridgified stays in [yaob](#yaob)'s object table until something closes it. One synthetic wallet is built per `fetchSwapQuotes` call and shared by every quote that call returns, and the caller reaches it through `quote.request.toWallet`, so it is released by reference count: closed when the last quote carrying it is closed, and immediately when no quote survives to carry it. Without that, every quote refresh on a swap-to-address screen would leave another wallet in the table for the life of the account. The same reasoning is why `resolveSwapRequest` reuses the account's long-lived `currencyConfig` instead of building one per request.

### The send action

A swap that paid out to an address is saved as its own action type, written by the plugin that ran it:

[`src/types/types.ts`](https://github.com/EdgeApp/edge-core-js/blob/master/src/types/types.ts)
```ts
/**
 * A send that settled through a swap provider: the payout went to an address
 * the user entered, not to one of their own wallets.
 */
export interface EdgeTxActionSwapSend {
  actionType: 'swapSend'
  swapInfo: EdgeSwapInfo
  orderId?: string
  orderUri?: string
  isEstimate: boolean
  fromAsset: EdgeAssetAmount
  toAsset: EdgeAssetAmount

  /** The recipient. */
  payoutAddress: string
  refundAddress?: string

  /** Routed privately (a Stealth send). */
  privacy: boolean
}
```

It has no `payoutWalletId`, because there is no payout wallet. `EdgeTxActionSwap` keeps its required `payoutWalletId`, so no consumer of an ordinary swap learns to handle a missing one. `EdgeTxActionSwapSend` joins the `EdgeTxAction` union, so a plugin writes it through the same `spendInfo.savedAction` a swap action uses.

### Chain URI parsing without a wallet

A scanned code for a chain the user holds no wallet on still needs that chain's own URI parser. `EdgeCurrencyConfig.parseUri` takes the same `(uri, currencyCode?)` arguments as `EdgeCurrencyWallet.parseUri` and returns the same result, because both delegate to one helper:

[`src/core/account/custom-tokens.ts`](https://github.com/EdgeApp/edge-core-js/blob/bf0b9b6e07210b33a45f7262193d824d96d827aa/src/core/account/custom-tokens.ts)
```ts
export async function parseCurrencyUri(
  ai: ApiInput,
  accountId: string,
  pluginId: string,
  uri: string,
  currencyCode?: string
): Promise<EdgeParsedUri> {
  const tools = await getCurrencyTools(ai, pluginId)
  const { state } = ai.props
  const { allTokens, customTokens } = state.accounts[accountId]

  const parsedUri = await tools.parseUri(
    uri,
    currencyCode,
    makeMetaTokens(customTokens[pluginId])
  )

  if (parsedUri.tokenId === undefined) {
    const { tokenId = null } = upgradeCurrencyCode({
      allTokens: allTokens[pluginId],
      currencyInfo: state.plugins.currency[pluginId].currencyInfo,
      currencyCode: parsedUri.currencyCode ?? currencyCode
    })
    parsedUri.tokenId = tokenId
  }
  return parsedUri
}
```

The parser receives the account's custom tokens, and a result that names its asset only by the deprecated `currencyCode` gains a `tokenId`. A URI therefore parses the same whichever entry point ran: `tokenId` is `null` for the chain's own coin and a resolved id for a token, custom ones included. The gui's cross-chain reader relies on that when it refuses a URI that names a token ([Payment URI amounts](#payment-uri-amounts)).

`EdgeParsedUri` also gains an optional `addressTypes: string[]`, so a chain with several address formats can say which `getAddresses` labels a parsed address matches. Nothing in this branch writes it yet; it is the slot a multi-format chain fills when a send request has to name its address type.

### Error reporting

`SwapCurrencyError` takes the resolved request, which always carries `toWallet`, so its destination pluginId reads straight off the wallet whether that wallet is real or synthetic.

## 6. Detailed design: edge-exchange-plugins

### Plugin identity and transport

[`src/swap/central/houdini.ts`](https://github.com/EdgeApp/edge-exchange-plugins/blob/947cd65b7d1a0804cabd49a673814c5c990cd71e/src/swap/central/houdini.ts)
```ts
export const swapInfo: EdgeSwapInfo = {
  pluginId,
  isDex: false,
  displayName: 'Houdini',
  supportEmail: 'support@houdiniswap.com'
}
```

Two transport facts decide whether any call works at all, and neither is obvious:

- Auth is `Authorization: <key>:<secret>` with no `Bearer` prefix. Every endpoint returns 402 without it.
- The partner API is server-to-server and answers browser-origin requests with 403. The core runs plugins inside a WebView, so `io.fetch` carries `Origin` / `Sec-Fetch-*` headers. Every call therefore passes `corsBypass: 'always'`, which routes through the native fetch host-side and matches the contract the API expects.

### Destination handling

The plugin reads the destination through the wallet surface, with two branches for the synthetic case:

[`src/swap/central/houdini.ts`](https://github.com/EdgeApp/edge-exchange-plugins/blob/947cd65b7d1a0804cabd49a673814c5c990cd71e/src/swap/central/houdini.ts)
```ts
async function getDestinationMemos(
  toWallet: EdgeCurrencyWallet
): Promise<EdgeMemo[]> {
  const { getMemos } = toWallet as EdgeCurrencyWallet &
    SyntheticDestinationMethods
  if (getMemos == null) return []
  return await getMemos()
}
```

and, in `fetchSwapQuoteInner`:

[`src/swap/central/houdini.ts`](https://github.com/EdgeApp/edge-exchange-plugins/blob/947cd65b7d1a0804cabd49a673814c5c990cd71e/src/swap/central/houdini.ts)
```ts
    // A synthetic (swap-to-address) destination holds exactly one pasted,
    // caller-validated address, so a typed-address lookup does not apply.
    const isSyntheticDestination = toWallet.id.startsWith(
      SYNTHETIC_WALLET_ID_PREFIX
    )
```

Memos become `destinationTag` on order creation, which is what [memo](#memo)-required chains (XRP, XLM, Cosmos Hub, Hedera, Thorchain) need to credit the payment.

### Naming the send

The plugin writes the transaction's saved action, and it is the one party that holds both facts a send needs recorded: the destination was a synthetic wallet, and the request asked for privacy. So it writes the `swapSend` shape from [The send action](#the-send-action) for a synthetic destination and the ordinary `swap` shape for a real one:

[`src/swap/central/houdini.ts`](https://github.com/EdgeApp/edge-exchange-plugins/blob/947cd65b7d1a0804cabd49a673814c5c990cd71e/src/swap/central/houdini.ts)
```ts
      const swapAction: EdgeTxActionSwapPlugin = isSyntheticDestination
        ? {
            ...action,
            actionType: 'swapSend',
            privacy: request.privacy === 'required'
          }
        : { ...action, actionType: 'swap', payoutWalletId: toWallet.id }
```

A token send's parent network-fee row carries the identical `swapSend` shape and `privacy` flag, because `makeSwapPluginQuote` files that row by copying the signed transaction's own saved action under `tokenId: null`. The GUI writes nothing after approval, so there is no second write that could fail and leave the two rows disagreeing.

### Chain mapping

`src/mappings/houdini.ts` maps every Edge `EdgeCurrencyPluginId` to a Houdini chain `shortName`, or `null` where Houdini has no compatible chain. [IBC](#ibc)-family chains (coreum, osmosis, axelar) are deliberately `null`: Houdini reports no `memoNeeded` flag and a permissive `^.*$` address validation for them, so their payout semantics are not trustworthy enough to offer.

The table answers what Houdini calls a chain, not whether Houdini serves it. Those are different questions with different lifetimes: the name is stable, while what is served changes whenever the provider adds or drops a native coin. Whether a chain has a tradable native is discovered at runtime by `resolveTokenId`, which declines with the same `SwapCurrencyError` `checkWhitelistedMainnetCodes` raises, so a mapped-but-unserved name costs one memoized lookup rather than a wrong answer. `celo`, `fantom` and `polkadot` are absent from `GET /tokens?mainnet=true` entirely, and all three decline through that path without the table having to say so. Houdini does serve DOT, under the chain name `AssetHub` rather than `polkadot`; that remapping is untested and deliberately not made here.

The lookup takes the query's answer as given. The native query asks for `mainnet=true`, the catalogue's own definition of a chain's coin, and every mapped chain answers it with at most one row, so that row is the native. Testing the row again only adds ways to miss. A coin's address field is `null` on most chains, an empty string on six and a contract-style address on TON, and a row's `chain` is not always the name the query used: a `bitcoincash` query answers with rows on `bch`. The contract path matches on the address, which is what identifies a token, and on nothing else. [Retrospective item 8](#where-this-document-was-wrong-or-silent) records the two chains the earlier checks lost.

The memoization is what makes this affordable. `resolveTokenId` caches misses as well as hits, so an unserved chain is asked about once per ten-minute window instead of once per quote. The window matters in both directions: without it, a chain Houdini lists later in the session stays refused until the app restarts, which is the failure `.cursor/BUGBOT.md`'s `catalog-cache-expiry` rule exists to prevent for exactly this kind of provider catalog. A lookup the provider FAILED to answer is deliberately not cached at all: a rate limit or a server error says nothing about whether the chain is served, and caching it would turn one bad minute into a chain that stays dead for the rest of the window.

### Route selection

Quotes are filtered by route type, and the caller decides which types are acceptable:

[`src/swap/central/houdini.ts`](https://github.com/EdgeApp/edge-exchange-plugins/blob/947cd65b7d1a0804cabd49a673814c5c990cd71e/src/swap/central/houdini.ts)
```ts
    const privateOnly = request.privacy === 'required'
    const candidateQuotes = quotes
      .filter(
        (quote): quote is HoudiniQuote =>
          quote != null &&
          (quote.type === 'private' ||
            (!privateOnly && quote.type === 'standard'))
      )
```

A request carrying `privacy: 'required'` takes `private` (multi-exchange) routes only, which is what makes Stealth private. Without it, `standard` routes are acceptable too, ranked below private. The distinction decides what a user can send: Houdini serves no private route under 25 USD but serves standard routes down to 10, so a plain Swap & Send between those two figures is only possible on a standard route, while a Stealth Send at the same amount has nothing to route through. See [Minimum order sizes](#minimum-order-sizes).

A `standard` route still settles through Houdini, so the recipient never sees the sender's address, but it uses a single exchange leg that can relink the two sides. That is why a privacy request must decline rather than accept one: the caller has no way to inspect which route it got, so a silent downgrade would be undetectable.

Houdini prices exact-out on fixed-rate quotes alone, which its private routing does not serve, so a privacy request priced by the receive side finds nothing and declines. The send scene answers that by re-pricing from the send side and keeping its privacy, which is the [fixed-to fallback](#availability-fallbacks) it already had.

This filter is the reason a live availability change on the provider's side can disable forward swap-to-address sends without any code change here; see [Retrospective item 2](#where-this-document-was-wrong-or-silent).

### Rate limits

Houdini is an aggregator behind Cloudflare, and tight request loops get blocked in a way that poisons the answers: a 429 arriving where a quote was expected reads exactly like an unavailable pair, and caching that verdict would teach the UI something false. Every call therefore goes through one wrapper that retries a 429 behind the `retryAfter` the API reports, doubling on top of it so a burst does not re-collide the moment the window reopens, and gives up after three attempts with an error that says rate limit rather than unavailable. Since only a plain `Error` comes back, the send scene's `SwapCurrencyError` branch never fires, so no `routeCaps` entry is written and no toggle turns itself off on the strength of a throttled request.

Two bounds sit on that retry, and they pull in opposite directions. The doubling is capped, but the cap bounds OUR OWN growth only: the window the API asked for always survives it, because retrying inside a window the provider named just draws another 429 and spends the budget for nothing. Against that, a retry is only worth waiting for if what it resends is still alive when the wait ends. Houdini quote ids live about a minute and the exchange budget reports `retryAfter` near sixty seconds, so honoring the window and re-POSTing the same quote id hangs the user for a minute and then fails as an expired quote, blaming the wrong thing. The create-exchange call therefore passes the candidate quote's own expiry into the wrapper, and a wait that would land past it fails immediately as a rate limit. `validUntil` arrives as Unix seconds inside a string, which `new Date` reads as an invalid date, so the parse reads the number first.

The `max` path is the other place the exchange budget bites. `getMaxSwappable` runs the quote function once to size the spend and the real quote runs it again, so creating an order on the sizing pass spends one of the one-per-minute slots and guarantees the real create is throttled. The sizing pass builds its spend shape from the quote alone, standing in the user's own refund address for the deposit address it does not have.

Standing in the user's own address is what forces the other two properties of that probe. An [EVM](#evm) engine compares a spend target against its own public key, which IS the address, and rejects the match with `SpendToSelfError`; that error escapes `getMaxSwappable` and fails every max swap from an EVM wallet unless the probe's `spendInfo` sets `skipChecks: true`. And the probe deliberately quotes the full PRE-FEE balance to find the ceiling, so an above-limit balance has to clamp through `getMaxSpendable` rather than throw `SwapAboveLimitError` and abort a max swap that fits once the network fee comes off: the route maximum is enforced on the real quote only. Both are pre-PR checklist items in `docs/CREATING_AN_EXCHANGE_PLUGIN.md` and both are modelled in `src/swap/central/template.ts`.

### Amount safety

Three rules govern every amount that crosses the provider boundary, and all three come from the repo's own checklist rather than from anything Houdini-specific.

Provider amounts arrive as JSON floats, so they reach `biggystring` through `floatToDecimalString`, which expands scientific notation at both ends of the range. Comparison and sorting go through `biggystring` too, not through the floats: `String(smallFloat)` can produce notation that a string comparison misreads, and the rule covers ranking as much as arithmetic.

Rounding to whole atomic units has a DIRECTION, and it is not cosmetic. A minimum rounds UP, so the floor Edge enforces never lands below the provider's own and a deposit is not rejected on arrival. A maximum, the receive amount, and the deposit amount round DOWN, so none of them is ever larger than what the provider will honor.

The deposit amount is also a trust boundary. `order.inAmount` comes back from Houdini and becomes a signed spend, so a `from` quote refuses an order asking for more of the source asset than the user requested. On a reverse (`to`) quote the user pinned the receive amount and the send side is the provider's to price. The bound there comes from the route the order was created on: the smaller of the send amount that route quoted (plus 1% for the provider's rounding) and its published from-side ceiling. The quoted amount does the real work, since routes commonly publish a ceiling of `9007199254740991`; a live fixed-rate order restated its quote at +0.012%.

Their published tiers are 5 quote requests per minute on free and 500 on pro. Nothing in the app probes them; the wrapper is the only rate-limit machinery, per the no-probing rule in [Learn route availability from live failures](#learn-route-availability-from-live-failures-not-probes-or-tables).

### What the plugin reports as fixed

Only the exact-out path sends `fixed=true`, and that is the only path Houdini serves fixed rates on, so `isEstimate` is `!reverseQuote` rather than a constant. A forward quote reports itself as an estimate whether its route is private or standard, because its rate can still move. `makeSwapPluginQuote` reads `isEstimate` off the saved action, so the quote and the transaction details agree from one source.

### Same-asset is allowed here, and only here

Every other central swap plugin rejects a swap from an asset to itself through the shared `checkInvalidTokenIds`, which is right for a provider where it would be a no-op the user cannot have meant. Routing an asset to itself through a mixer is this provider's main flow, so the shared helper grew an `allowSameAsset` option that Houdini passes and nothing else sets. Houdini passes it only for a request carrying `privacy: 'required'`. A same-asset request that did not ask for privacy is the no-op every other plugin rejects, and quoting it would charge exchange fees to return what the user already had. The blocked-token half of the helper applies either way.

## 7. Detailed design: edge-react-gui

### Where the feature is allowed to appear

`SendScene2` gains the feature in place rather than in a parallel scene. The gate is a single predicate:

[`src/components/scenes/SendScene2.tsx`](https://github.com/EdgeApp/edge-react-gui/blob/708912cd96884e443086063a6f21492e193db575/src/components/scenes/SendScene2.tsx)
```ts
  const swapSendAllowed =
    houdiniChains.size > 0 &&
    lockTilesMap.address !== true &&
    lockTilesMap.amount !== true &&
    lockTilesMap.wallet !== true &&
    hiddenFeaturesMap.address !== true &&
    hiddenFeaturesMap.amount !== true &&
    fioPendingRequest == null &&
    onDone == null &&
    alternateBroadcast == null &&
    beforeTransaction == null &&
    initSpendInfo?.spendTargets[0]?.publicAddress == null
```

Every constrained caller fails at least one clause, so payment protocol, [FIO](#fio) requests, deep links, and any caller taking over broadcast keep their existing behavior exactly. The last clause is also why deep links do not enter this flow: they pre-fill an address.

Activation is then:

[`src/components/scenes/SendScene2.tsx`](https://github.com/EdgeApp/edge-react-gui/blob/708912cd96884e443086063a6f21492e193db575/src/components/scenes/SendScene2.tsx)
```ts
  const destPluginId = pickedRecipientAsset?.pluginId ?? pluginId
  const destTokenId =
    pickedRecipientAsset == null ? tokenId : pickedRecipientAsset.tokenId
  const sameAsset = destPluginId === pluginId && destTokenId === tokenId
  /**
   * A recipient asset was explicitly adopted. This is what turns a plain send
   * into a swap-send on its own, and it is also the test for whether turning
   * Stealth off would help: without an adopted recipient, the toggle is the
   * only thing making this a swap, so switching it off degrades to a plain
   * same-chain send.
   */
  const crossAssetPicked = pickedRecipientAsset != null && !sameAsset
  const swapSendActive = swapSendAllowed && (stealth || crossAssetPicked)
```

The destination is an asset, a plugin id and a token id together, and `pickedRecipientAsset` holds one only after the user adopts it. Until then the destination is the source asset itself, token included, so a USDT sender with Stealth on asks for a private USDT to USDT route. `sameAsset` compares both halves: USDT on Tron to TRX crosses assets on one chain, and so does TRX to USDT on Tron.

`crossAssetPicked` is what turns a plain send into a swap-send on its own, and it is also the test for whether switching Stealth off would help: without an adopted recipient asset, the toggle is the only thing making this a swap. The flow titles and the amount-side rules read `sameAsset`.

### Quote request

When active, the scene requests a quote instead of building a spend. `makeSpend` is skipped entirely (`if (swapSendActive) { setEdgeTransaction(null); … return }`) because the transaction comes from the quote.

Stealth restricts the request to the privacy provider through a shared helper, `src/util/stealthSwap.ts`, used by both the send scene and the swap scene:

[`src/util/stealthSwap.ts`](https://github.com/EdgeApp/edge-react-gui/blob/1def6fec2ddac8edc67a35d6c3a987a2d96431fb/src/util/stealthSwap.ts)
```ts
export function makeStealthSwapRequestOptions(
  account: EdgeAccount,
  opts: EdgeSwapRequestOptions = {}
): EdgeSwapRequestOptions {
  const disabled: EdgePluginMap<true> = { ...opts.disabled }
  for (const swapPluginId of Object.keys(account.swapConfig)) {
    if (swapPluginId !== STEALTH_SWAP_PLUGIN_ID) disabled[swapPluginId] = true
  }
  return {
    ...opts,
    disabled,
    forceEnabled: { ...opts.forceEnabled, [STEALTH_SWAP_PLUGIN_ID]: true },
    preferPluginId: undefined,
    preferType: undefined
  }
}
```

Clearing `preferPluginId`/`preferType` matters: a user's saved provider preference would otherwise fight the restriction. The `forceEnabled` entry is how a stealth request opts out of the account's exchange settings, per [Provider availability versus exchange settings](#provider-availability-versus-exchange-settings). It is unconditional, so the send scene and the Exchange scene build the same request.

Every send-to-address quote goes through these options, stealth toggle on or off: send-to-any is a privacy feature and is Houdini-exclusive by operator direction. Making the restriction conditional on the toggle (`stealth ? ... : undefined`) breaks that guarantee, whatever a stale description elsewhere may say; the reasoning is in [Decision: send-to-any is Houdini-exclusive, toggle or no toggle](#send-to-any-is-houdini-exclusive-toggle-or-no-toggle).

### Linked amounts

"You send" and "Recipient gets" are linked through one piece of state, `guaranteedSide`. The edited side is guaranteed and the other tracks the live quote as an estimate. Each row says which it is in its own title rather than under the amount: `You send (Guaranteed)` with the state word in green, `Recipient gets (Estimated)` with it in warning orange, so the amount is the last thing on the row and the pair reads as one line each. The estimated side keeps the `~` prefix on its number. `EdgeRow` renders the word from a `titleState` node, which is how a row tints part of its header without rebuilding the shared header style. Editing "Recipient gets" issues `quoteFor: 'to'`, a reverse quote.

Both amounts are entered through the standard crypto/fiat flip input (`FlipInputModal2`), committed on close so quotes still fire per commit rather than per keystroke; a zero or untouched amount is a dismissal. The modal hides Max in swap-send mode. The destination side has no wallet, so its modal borrows the user's own wallet on the destination chain for denominations and rates (with a plain text modal as the fallback when no such wallet exists); the borrowed wallet's balance row reads as that wallet's balance, which is cosmetic noise accepted for reusing the standard modal.

A max set in the plain send stays a max when Stealth, or another recipient asset on the same chain, turns the send into a swap. It is quoted with `quoteFor: 'max'`, because the Houdini deposit can cost more in network fees than the plain send the max was sized for. The send amount then shows what the quote asks for, without costing another request. These rules follow:

- The local USD minimum check is skipped for a max, since the provider sizes the amount and names its own minimum.
- The provider sizes a max with a transaction to the wallet's own address. Stellar refuses those and sizes the max as zero, which comes back as a below-minimum error. When the plain send's max clears that minimum, it is quoted as an exact send amount instead. If that fails too, the first error is shown. Once the exact amount gets a quote, the scene remembers that wallet and asset, and later max quotes go straight to the exact amount.
- A quote of a max waits while the plain send calculates it, also when a new PIN digit or turning Stealth off and on calculates it again. When Stealth goes on before that calculation has started, the swap runs it first. A max that failed or came out as zero is not quoted, and its error stays on screen.
- A submit that arms Stealth sends one request, already private: the quote effect seeds the toggle before it asks.
- An amount typed on either side replaces the max, and a new recipient ends it, as clearing the address clears any amount. A code for the same address ends it too and retires a running quote, whose answer would otherwise replace the amount the code states. A new wallet on the same asset keeps the max and has it calculated again, and Stealth waits for the result.

Both sides open on **fiat**. That is what the Exchange scene's two inputs and the plain send both do, so opening on crypto made this scene the only amount entry in the app that did not; it is also the denomination the decision is actually made in here, since the provider states its floors in USD and a cross-asset pair has no common crypto unit to compare its two sides in. The one entry still denominated in crypto is the no-destination-wallet fallback: a plain text modal has no rate to price against, and the account holding no wallet on the destination chain is exactly the case where no rate is guaranteed to be loaded. `FlipInputModalResult` does not report which side the user finished on, so nothing remembers a per-session preference; the Exchange scene does not either, and one fixed opening denomination beats two divergent memories.

### Cross-chain address entry

A destination on another chain cannot go through the source wallet's `parseUri`, so `AddressTile2` takes two hooks. The first, `parseCrossChainAddress`, reads input once the destination chain is known, using that chain's own parser through `EdgeCurrencyConfig.parseUri`:

[`src/components/tiles/AddressTile2.tsx`](https://github.com/EdgeApp/edge-react-gui/blob/708912cd96884e443086063a6f21492e193db575/src/components/tiles/AddressTile2.tsx)
```ts
  parseCrossChainAddress?: (
    text: string
  ) => Promise<CrossChainPayment | undefined>
```

The second, `onUnparsedAddress`, is the one that makes the feature discoverable:

[`src/components/tiles/AddressTile2.tsx`](https://github.com/EdgeApp/edge-react-gui/blob/708912cd96884e443086063a6f21492e193db575/src/components/tiles/AddressTile2.tsx)
```ts
  onUnparsedAddress?: (
    address: string,
    addressEntryMethod: AddressEntryMethod
  ) => Promise<boolean | string>
```

It fires when this wallet's chain cannot read the input, immediately before the address is declined. Because it hangs off `changeAddress`, which every entry affordance funnels through, one hook covers Paste, Enter address, and Scan at once.

A declined address leaves the scene exactly as it was, so the tile always says why. The hook resolves `true` when the consumer took ownership (it adopted the address, or the user dismissed the network picker and got a toast saying so), and otherwise resolves the reason as a message. The tile shows that message in a toast of the default three seconds, the same surface the no-network-selected notice uses. A toast expires by itself, so the tile keeps no handle on it and has nothing to retract when the recipient changes or the scene loses focus. `describeAddressRejection` in `src/util/addressRejection.ts` writes the reasons: the text is not an address on the network it was read against, it is an address on another network in a send that cannot become a swap, or no network the send could reach recognizes it (that one names the app from `config.appName`). The reason picked depends on what `findPayableChains` and `isOwnChainAddressText` report. `findPayableChains` in `src/util/paymentUri.ts` keeps only the detected networks whose own parser accepts the text, because fitting a network's address pattern does not make the text an address there: a mistyped `0x` address fits every served [EVM](#evm) pattern while passing no checksum. `isOwnChainAddressText` in `src/util/houdiniChains.ts` reads text written for a network, a bare address in its format or a payment URI that names it, as a bad address on that network, whatever other networks share the format. In a send that cannot become a swap, text in the wallet's own format is invalid there, and other text one of the detected networks accepts is an address on another network. In a send that can become a swap, text no detected network accepts is invalid on the network it was read against when it fits that network's format (the picked recipient network, else the wallet's own), invalid on the one network whose format it fits when there is exactly one, and unrecognized otherwise. Detection leaves the wallet's own network out of its matches for a coin source, so without the format check a mistyped Bitcoin address on a Bitcoin send read as unrecognized, and a mistyped `0x` address on an Ether send opened the network picker. The picker lists only the networks that accepted the text, which keeps a network with its own checksum rule, such as Rootstock's, reachable for an address only it accepts. The message never repeats the address.

An address on the wallet's own network is not declined for the recipient being set elsewhere. With another network picked under "Recipient receives", the tile reads the text against that network alone and detection leaves out the wallet's own coin. So the wallet's own parser reads the text before any other network is matched, as it does on a plain send: `parseOwnNetworkPayment` in `src/util/paymentUri.ts` tries it with the sent asset's code, and refuses a parse that names a different asset. An accepted parse sets the recipient back to the source asset, whichever other networks share the format. A legacy Bitcoin address also fits Bitcoin Cash, and an Ethereum address fits every [EVM](#evm) network, so matching the other networks first would offer or adopt one of them for an address the wallet itself can pay. `adoptOwnNetworkDestination` clears the picked network, drops the tag and quote held for it as picking the source asset by hand does, and applies the whole parse, so a payment code keeps its amount and [memo](#memo). A bare address keeps the amount already entered (`keepEnteredAmount`), which is in the source asset the send now pays. The scene then shows "Recipient network changed to Bitcoin." with the wallet's network as the name. A token source goes back to the token, although detection offers its chain's coin as a payout. One code is the exception: an [EIP-681](#eip-681) coin payment (`ethereum:<payee>?value=<wei>`) entered on a token send. It asks for the chain's coin, so the switch leaves it to detection, which pays it as a swap to that coin for the amount the code states.

The tile turns down a send to the wallet's own address before it adopts one, and the switch adopts in the tile's place, so it makes the same check first. `isOwnEvmAddress` in `src/util/CurrencyInfoHelpers.ts` holds it for both: an EVM wallet has one address on every EVM network, so on its own network that address pays the sender. The switch declines with "You cannot send to the same wallet" and leaves the recipient where it was. The same address on another network is still a valid destination, which is what "Myself" picks.

The switch happens only when the send can pay the wallet's own network. A plain send always can. With Stealth on, `getOwnNetworkBlock` in `src/util/houdiniChains.ts` asks what the toggle asks: a source asset, token or coin, that the served list marks with no private route to itself, or a pair this session has learned has none, leaves the recipient where it was and declines with the toggle's own message for that case.

The same toast marks the other direction: an address exactly one other network accepts is adopted, and the scene names the network the recipient moved to. One rule covers both. A network change the user did not choose is announced, and one chosen by name is not, so nothing is shown after the network picker or a "Myself" pick.

`SendScene2`'s handler detects the chain, adopts it as the recipient asset, and applies the address. Chain detection lives in `src/util/houdiniChains.ts`:

[`src/util/houdiniChains.ts`](https://github.com/EdgeApp/edge-react-gui/blob/708912cd96884e443086063a6f21492e193db575/src/util/houdiniChains.ts)
```ts
export function detectHoudiniChains(
  text: string,
  opts: {
    /** Every chain Houdini serves. */
    houdiniChains: HoudiniChains
    /** The sending wallet's chain. */
    sourcePluginId: string
    /** The sending wallet's token, or `null` for the chain's own coin. */
    sourceTokenId: string | null
    /** Whether the account has a currency plugin for this chain. */
    isSupported: (pluginId: string) => boolean
  }
): HoudiniChain[]
```

A URI scheme names its chain outright and wins. The scheme is matched against the Edge pluginId alone (`ethereum:`, `bitcoincash:`). Houdini's own chain names (`bsc`, `doge`, `xlm`) are not URI schemes any wallet writes, so they no longer name a chain. A bare address is matched against each served chain's regex, as a prefilter only: whichever chain is picked, its own `parseUri` reads the input before anything is adopted; several chains share a format, so every match is returned and the caller disambiguates. The source chain is dropped from the candidates only when the source IS that chain's coin: from a TOKEN it is a real destination, since USDC on Ethereum paying out native ETH is a cross-asset route no plain send can make, and dropping it left a pasted `0x` address offering every other [EVM](#evm) network but not the one the recipient holds. The chain table entry is:

[`src/util/houdiniChains.ts`](https://github.com/EdgeApp/edge-react-gui/blob/708912cd96884e443086063a6f21492e193db575/src/util/houdiniChains.ts)
```ts
export interface HoudiniChain {
  pluginId: string
  memoNeeded: boolean
  addressValidation: RegExp
  evmChainId?: number
  coin?: HoudiniAssetSupport
  tokens: Map<string, HoudiniAssetSupport>
}
```

Every field but `evmChainId` comes from the info server, per [Destination assets are route-derived](#destination-assets-are-route-derived). `evmChainId` and seven address patterns are Edge's own data, kept in `EDGE_CHAIN_DATA` beside the cleaner: Houdini's list carries no EVM chain id, and the seven served patterns it replaces are wrong in ways listed in [Decision: correct the provider's address regexes rather than route around them](#correct-the-providers-address-regexes-rather-than-route-around-them). Six served chains are [memo](#memo)-required (`cosmoshub`, `hedera`, `ripple`, `stellar`, `thorchainrune`, `ton`), and `EDGE_CHAIN_DATA` pins the flag on for those six: their deposits are credited only by tag, so a served `false` there would hide the Destination Tag row and pay a deposit nobody can attribute. The served flag can add a memo chain but never remove one of these. `coin` and `tokens` are covered in [Same-asset private capability](#same-asset-private-capability).

The intersection is by pluginId, and a matching pluginId is not a matching network. Houdini's `telos` is the Telos EVM network (`0x` addresses, chain id 40), while Edge's `telos` plugin is the EOSIO-based native chain, whose accounts are names. No Edge Telos wallet can pay a `0x` deposit address or be paid at one, so the info server's chain table leaves `telos` out rather than offering a destination the user's own Telos wallet cannot use.

Because `setPickedRecipientAsset` has not re-rendered when the address is applied, the detected chain is threaded through the result object rather than read back from state:

[`src/components/scenes/SendScene2.tsx`](https://github.com/EdgeApp/edge-react-gui/blob/708912cd96884e443086063a6f21492e193db575/src/components/scenes/SendScene2.tsx)
```ts
      // A destination detected from the address itself makes this a cross-asset
      // send. `setPickedRecipientAsset` has not re-rendered yet, so the routing
      // below reads the detected chain rather than the stale render-time state.
      const uriGuaranteesReceiveSide = isReceiveSideGuaranteed({
        detectedDestPluginId,
        destinationCleared,
        swapSendActive,
        sameAsset
      })
```

`isReceiveSideGuaranteed` in `src/util/houdiniChains.ts` holds the rule, so it is unit-tested apart from the scene. `destinationCleared` is the reverse of a detected chain: a "Myself" pick of the source asset has just cleared the destination, so the send is same-asset although the render-time state still shows a cross-asset swap-send.

### Payment URI amounts

A scanned QR carries a payment URI, not a bare address. Reading one is split in two, in `src/util/paymentUri.ts`. `peekPaymentUri` reads only what the code says about its own chain, the scheme and the [EIP-681](#eip-681) `@chainId`, plus bare-address candidates for detection, and loads no chain's parser:

[`src/util/paymentUri.ts`](https://github.com/EdgeApp/edge-react-gui/blob/708912cd96884e443086063a6f21492e193db575/src/util/paymentUri.ts)
```ts
export interface PaymentUriPeek {
  addressCandidates: string[]
  scheme?: string
  evmChainId?: number
}
```

Candidates are returned in priority order (raw trimmed text, scheme-prefixed path, naked path) so [cashaddr](#cashaddr)-style addresses that keep their `prefix:` on chain still match. The chain table's address patterns are a prefilter over those candidates: they pick which chains to offer, and never decide on their own that an address is valid.

Once a chain is picked, `parseCrossChainPayment` hands the text to that chain's own parser, asking for the chain's own coin, and checks the asset the parse names against the payout:

[`src/util/paymentUri.ts`](https://github.com/EdgeApp/edge-react-gui/blob/d27ef0a98bc7e24f1cf595c8fa8ce076143c6edc/src/util/paymentUri.ts)
```ts
    const parsed = await parseAsPayout(
      currencyConfig,
      text.trim(),
      payoutTokenId
    )
    const { publicAddress, nativeAmount, uniqueIdentifier } = parsed
    if (publicAddress == null || publicAddress === '') return
    const statedTokenId = parsed.tokenId ?? null
    if (statedTokenId != null && statedTokenId !== payoutTokenId) return
    return {
      publicAddress,
      nativeAmount: statedTokenId === payoutTokenId ? nativeAmount : undefined,
      memo: uniqueIdentifier
    }
```

The chain's parser covers what a generic reader cannot: its URI dialect, its checksums, its amount units and its memo parameter names. The amount comes back in the chain's native units, so the scene no longer converts a display amount. A code naming the payout token is accepted with its amount, so a USDT invoice scanned for a USDT payout sets both the payee and the amount. Asked for the coin, an EVM parser throws on an [EIP-681](#eip-681) `transfer` code for any other asset. When that first ask throws, `parseAsPayout` asks again with the payout token's own code. It retries only for a payment URI: bare text asked as a token can become a different payment, such as Tron's PIX lookup for USDT. A code naming any other token is refused, since paying it would send the wrong asset. Detection passes no payout token, so it still refuses every token code and adopts the chain's coin; a token payout is picked by hand first. A token payout on the sending chain takes neither path, since the sending wallet reads its codes with the source asset's code. When that read refuses a payment URI, `handleUnparsedAddress` in `SendScene2.tsx` asks the wallet again with the payout token's code through `parseOwnNetworkPayment`. A USDT invoice on an ETH-to-USDT send then sets the payee and a guaranteed USDT receive amount.

A URI amount is what the recipient should **receive**, so for a cross-asset destination it sets the receive side as guaranteed and lets the quote price the send side. Same-asset (stealth) sends keep it on the send side, because the provider offers no receive-priced route when source and destination assets match; guaranteeing the receive side there would make every same-asset payment URI unquotable. The amount is in the units of the asset its parser read it for, so it becomes a receive amount only when that asset is the destination. A coin code on a token payout keeps its address and drops its amount, which is in the coin, and an amount the sending wallet parsed for its own asset is never carried to a different destination asset.

A payout on the sending chain is the exception. Its payment codes are read by the sending wallet, which states the amount in the asset its parse names, and a parse naming no asset states the chain's coin. `getUriAmountSide` in `src/util/paymentUri.ts` places the amount by that asset: stated in the payout, it guarantees the receive side; stated in the asset being sent, it guarantees the send side; stated in an asset neither side holds, it guarantees neither. A token sent with its own chain's coin as the payout states the token, so five USDT stays five USDT sent; priced as the payout, it would read as five millionths of a millionth of an ETH. A coin sent to a token on its own chain states the coin, so that amount is what the wallet sends. An amount another chain's parser supplied is in that chain's coin, which is the payout, so it always guarantees the receive side.

The wallet's parse names the wrong asset for one code. An [EIP-681](#eip-681) coin payment carries its amount in `value`, in wei of the chain's coin, and names no asset. The wallet stamps the asset it was asked about on a parse that names none, so a token send's parse of that code reports the token with a wei amount: a `value` of 500000000 would read as 500 USDT. `withStatedAsset` in `src/util/paymentUri.ts` reads the text again and corrects the parse to the chain's coin when the code carries a `value` and no function call. The tile and `parseOwnNetworkPayment` both apply it, so `getUriAmountSide` sees a coin amount and guarantees the receive side when the coin is the payout. A plain or same-asset send pays the asset being sent, so it keeps a code's amount only when the parse names no asset or names that one. A coin `value` scanned on a USDT send leaves the amount empty for the user to enter, where a raw copy would ask to send 2,000,000,000 USDT.

### Availability fallbacks

Whether the provider offers a private route, or a receive-priced (fixed) route, is a live property of each pair. The scene learns it from real quote failures. A `SwapCurrencyError` while the receive side is guaranteed flips the guarantee to the send side, seeds the send amount from display exchange rates so the send stays actionable, and raises a toast. The amount rows carry the rest: "Recipient gets" reads as estimated, with a `~` before its amount. One while stealth is on for a **same-asset** pair turns the toggle off (toast, persistent info line) and degrades the swap into the plain direct send the toggle had upgraded. A **cross-asset** pair with no route keeps the plain error card: the request is Houdini-only with or without the toggle, so flipping it changes nothing and there is no other provider to degrade into. Learned capabilities are cached per pair in session state (`routeCaps`), so a later attempt to re-arm the toggle or re-fix the receive amount answers with a pre-emptive toast instead of another doomed quote. Once the pair is known to have no receive-priced route, the "Recipient gets" edit icon draws in the deactivated color (`EdgeRow`'s `rightButtonDeactivated`). The row stays tappable: a tap is what raises that toast. The full branch structure is the flowchart in [Section 8](#8-the-send-scene-ux-end-to-end).

Two effects write the scene's single `error` state, the quote effect and the plain-send `makeSpend` effect, and each retracts only its own message when the other takes over. Entering swap-send mode clears a plain-send failure so an insufficient-funds message cannot sit over a valid quote; leaving it clears the swap's failure so a minimum-amount message cannot sit over the plain send the user switched to. Provenance is tracked rather than guessed, because clearing unconditionally in either direction wipes the other effect's answer.

The toggle is a dependency of the quote effect, so flipping it always invalidates the held quote and re-fetches. It has to be: the request now carries `privacy: 'required'` only when stealth is on, and the floor that applies changes with it, so the two states genuinely ask the provider different questions. An earlier revision left `stealth` out on the grounds that the request did not vary with it, which was true then and is not now; a cross-asset pair would have shown standard-route pricing under a Stealth label.

### Minimum order sizes

Houdini enforces its own minimum per route type, in USD. The figures live as named constants (`HOUDINI_MIN_USD` in `src/util/houdiniChains.ts`) with the provider's guidance quoted beside them, rather than as literals at the call sites:

| Route | Minimum | Used by |
|---|---|---|
| private | 25 USD | every Stealth flow, including same-asset |
| standard | 10 USD | plain Swap & Send |
| [dex](#dex) | 5 USD | assets carrying `hasDex` |

These were confirmed against the live v2 API before being written down, not taken on the provider's word. Cross-asset TRX to LTC answered `422 Amount is too low, minimum is 10 USD` at 8 USD, returned standard routes only from 12 through 24 USD, and added private routes from 25 up. Same-asset TRX to TRX answered `422 Amount is too low, minimum is 25 USD` below 25 and returned private routes only above it. Both match the stated floors.

The scene enforces them before any request goes out. Under the private floor the Stealth toggle refuses to arm and explains why; under the applicable floor the quote effect returns an under-minimum error instead of calling the API. Pre-empting matters for more than tidiness: a user thumbing through small amounts would otherwise spend the provider's rate limit on requests whose refusal is already known, and those 429s come back looking like unavailable routes.

Floors are not the whole story. Individual tokens carry higher server-side minimums that cannot be known upfront (Polygon private is effectively 60 USD against a 25 USD floor). Those arrive as quote errors carrying the real figure, and the error card shows the provider's own message, per [Phase 9](#phase-9-real-failures-in-the-error-ui). Clearing the floor is necessary, never sufficient.

### Destination assets are route-derived

One source answers whether an asset can be a send-to-address destination: Houdini's own asset list, served by the info server keyed by Edge `pluginId` and `tokenId`. Every surface reads it through the helpers in `src/util/houdiniChains.ts`.

An hourly engine in edge-info-server pages through Houdini's `GET /tokens?hasCex=true`, coins and tokens together, and maps each row to an Edge asset: Houdini's chain name to a `pluginId` through the server's own table, and a token's contract address to a `tokenId` with the same helper the rates server uses. Per chain it stores the memo flag, the address pattern, the coin's `hasSelfPrivate` when Houdini serves the coin, and `hasSelfPrivate` for each token. It writes the `houdiniAssets` document only when every page arrived and the pages hold as many distinct ids as Houdini's reported total. A failed, partial or empty fetch leaves the last complete list in place. The rollup serves the list as `houdiniAssets`, and has no such field before the first complete fetch or without the partner key.

The gui reads the field from the raw rollup with its own cleaner and keeps the result in `state.ui.houdiniChains`:

[`src/util/houdiniChains.ts`](https://github.com/EdgeApp/edge-react-gui/blob/708912cd96884e443086063a6f21492e193db575/src/util/houdiniChains.ts)
```ts
export const asHoudiniChains: Cleaner<HoudiniChains> = raw => {
  const served = asObject(asMaybe(asServedChain))(raw)
```

A chain entry of the wrong shape is left out on its own. So is one whose served address pattern does not compile or matches text that is no address (`''`, `' '`, `'not an address'`): Houdini serves `^.*$` for the [IBC](#ibc) chains, and a catch-all would claim every pasted address for its chain. A token is a lookup by `tokenId` in the chain's `tokens`, so a custom token the user added matches when its `tokenId` is one Houdini serves, and no contract address is compared in the app.

`getHoudiniChain(houdiniChains, pluginId)` returns a chain's entry for a coin and a token alike. `getHoudiniAssetSupport` answers for one asset, and `getHoudiniAssets` lists them all in picker order: each chain's coin, when served, followed by that chain's tokens sorted by name. The "Recipient receives" picker, the "Myself" picker, the same-asset private check and the Exchange scene's Stealth Swap pickers read one of the two; address detection and quote gating read the chain entry.

`Services` runs `updateHoudiniChains` from its 10-minute info-server refresher and again each time a rollup lands. The refresher's first run happens at mount, which on a warm launch comes before the signed rollup the keys fetch applies in the background; `onInfoRollup` in `network.ts` tells listeners whenever `fetchPublicRollup` or the signed path in `keysStore` sets `infoServerData`, so the list loads as soon as the rollup arrives rather than on the refresher's next tick.

Before the rollup loads, or while the server has no Houdini list to serve, `houdiniChains` is empty. Once a list has loaded, a later rollup without one keeps it: `updateHoudiniChains` never replaces a loaded list with an empty one, because the empty list would end a swap-send the user has already armed and leave its address on a plain send of the source asset. While the list is empty, the send scene's swap UI and the Exchange scene's Stealth toggle then stay hidden, rather than offering destinations from a copy built into the app that would drift from what Houdini serves. The production info server needs `houdiniApiKey` and `houdiniApiSecret` in its `serverConfig` secrets before an app release that carries this reads the field.

### What the recipient receives

The "Recipient receives" row and the picker that edits it name one asset, computed once:

[`src/util/houdiniChains.ts`](https://github.com/EdgeApp/edge-react-gui/blob/708912cd96884e443086063a6f21492e193db575/src/util/houdiniChains.ts)
```ts
  const { destination, source, swapSendActive } = opts
  return swapSendActive ? destination : source
```

A swap-send pays out the destination asset, coin or token, and the quote asks for it by its real `toTokenId`; a plain send delivers the source asset verbatim. Deciding that separately in the row and in the picker is what let them disagree: the picker offered a USDT wallet "Tether (USDT)" and the row underneath then read "Ethereum (ETH)".

The picker's first row is the source asset with no destination adopted: a plain send, or a same-asset private send with Stealth on. It is never filtered, since sending the source asset needs no swap destination. The rest are `getHoudiniAssets` with the info server's banned destinations removed: each chain's coin followed by the tokens Houdini serves on it. Rows are deduplicated by key, first row winning, which lists the source asset once.

Every row, coin or token, has two lines: the asset's own name over the network it is paid out on, with the currency code on the right. "Ethereum" over "Optimism Network" reads apart from "Ethereum" over "Ethereum Network", and "Tether" over "Tron Network" from "Tether" over "Ethereum Network". The search box is one substring match over the name, the network line and the code, so typing "tron" finds TRX and every token on Tron; a search that spans two of them ("ethereum usdt") matches nothing. No row is marked as the current pick, since the scene's own row already shows it, with the same three pieces: "Tether (USDT)" over "Tron Network".

A token source does not pay out its chain's coin unless that coin is picked. With Stealth on and nothing picked, a USDT sender makes a private USDT to USDT send, and the chain's coin is a row like any other destination.

Picking a row on the chain already selected keeps the entered address and destination tag, because one address serves every asset on a chain. It drops the held quote, the receive amount, the receive-side guarantee and the PIN, which all belonged to the previous asset. Picking a row on another chain clears the address. A pasted address still detects its chain and adopts that chain's coin.

The picker's rows are keyed on the asset rather than on its label. A display name is not an identity: several chains share a currency code (ETH on Ethereum, Base and Arbitrum), and the POL ERC-20 on Ethereum shares its display name AND its currency code with the Polygon chain, so a name-keyed list marked both rows selected and resolved either tap to the same destination, leaving Polygon unreachable from a POL wallet. `RecipientAssetListModal`, the picker's own modal, therefore resolves with each row's `value`, an asset key, which is also what the row's `testID` follows. It is built on `ListModal` and reuses the filtering that already provides. The two-line row has its own modal because `RadioListModal` is shared with Settings, Swap Settings and the fiat plugin, whose rows are one line with a radio mark. `RadioListModal` rows carry an optional `value` for the same reason, defaulting to the name so those callers are unchanged. The detected-network picker passes it.

The "Myself" picker follows the same rule. It offers the source asset plus the destination list the "Recipient receives" picker reads, so a token appears in one exactly when it appears in the other, bans included (a USDT on Tron sender is offered TRX wallets and USDT wallets on other chains). `WalletListModal` lists a token only under wallets that have it enabled. Same-asset wallets pin to the top of the modal through an opt-in grouping prop on `WalletListModal` (`pinnedAssets`, `pinnedTitle`, `otherTitle`); callers that omit it keep the default recent/all ordering. The source wallet stays excluded, since sending an asset to itself is not a transfer. The control's own visibility follows the same rule: it appears when the account holds ANY wallet among those routable assets. The plain-send test it used to share, another wallet of the same type, is right for a plain send and wrong here, because it hides the picker from exactly the account it exists for: one wallet on the source chain and the rest elsewhere. A cross-asset pick hands the picked asset, token id included, to `adoptDestination`, the same path address detection uses, so the recipient asset, the destination tag, and the held quote all reset identically. A pick of the source asset clears any adopted destination; when one was adopted, the scene enters the address itself, parsed by the sending wallet, because the tile's handlers still belong to the render that showed the old destination. The amount already entered stays, since it is in the source asset's units on both sides of the switch. A cross-asset pick keeps it too: adopting resets the guaranteed side to send, and the picked wallet's address carries no amount, so the entered amount stays as the send amount (`keepEnteredAmount`). An address that adopts another chain without an amount of its own keeps it the same way. In the scene as built, no tap reaches either adopt, or the own-network switch, with an amount held: the amount tile renders only once an address is set, and every way back to an empty address tile (the clear icon, a tap on the filled tile, a "Recipient receives" pick on another chain) runs `handleResetSendTransaction`, which zeroes the amount. The keep covers the handler contract for a caller that arrives with an amount, and the unit cases pin it. A token pick reads that token's receive address.

Private-route availability does not filter this list. A pair whose private route is missing is still a legal destination; the Stealth toggle is what turns itself off, per [Availability fallbacks](#availability-fallbacks), evaluated per selection rather than cached per asset.

A chain whose coin Houdini does not serve keeps its tokens. Celo and Fantom are served for tokens alone, so their entries have no `coin`: the pickers list their tokens, and address detection skips them, since a pasted address adopts the chain's coin. Polkadot has no coin row and no token Edge can key, so the server leaves it out. The empty-string defect described in [Retrospective item 6](#where-this-document-was-wrong-or-silent) came from listing chains with no served coin. `EDGE_CHAIN_DATA` names Monad (chain id 143) and Robinhood Chain (chain id 4663) by their [EIP-681](#eip-681) ids, and TON is served as a memo chain with the provider's `EQ`/`UQ` pattern.

### Same-asset private capability

Sending an asset to itself privately is a per-asset capability, not a per-pair one, and Houdini publishes it directly: `hasSelfPrivate` on each row of its asset list. The served data carries it for a chain's coin and for each token, so `getHoudiniAssetSupport` answers for either without a quote and without a request. An asset the list does not hold has no private route to itself, so the toggle refuses to arm for it. Of the 36 served coins, one (`rsk`, RBTC) is false; the rest are true.

This is Houdini's dominant flow, around 60% of their traffic, which is why it gets a table lookup instead of a learned failure. Cross-asset private capability is the opposite case and stays quote-reactive: it fluctuates per pair, so it is learned from a real attempt and never cached beyond the session, per [Availability fallbacks](#availability-fallbacks).

### Provider availability versus exchange settings

Every request built by `makeStealthSwapRequestOptions` **ignores** the global exchange-settings enable flag for Houdini. That covers Stealth Send and swap-send on the send scene, and Stealth Swap on the Exchange scene. A swap with Stealth off keeps honoring the flag.

The setting governs which providers the swap aggregator may pick among. A stealth request has nothing for it to govern: turning Stealth on names the one provider, and a private send is a send feature that happens to be powered by Houdini. Switching off a swap provider should not silently remove either.

Mechanically the core skips any plugin whose `swapSettings[pluginId].enabled` is false, so the helper opts out of that check for one request through `EdgeSwapRequestOptions.forceEnabled`, which it sets for Houdini on every request it builds. An explicit `disabled` entry still wins, so the same helper's provider restriction cannot be defeated by it.

Ignoring the enable flag does not extend to the info server's swap kill switches. On the Exchange scene, its `disablePlugins` list and its `disableAssetsByPlugin` matches reach the request as `disabled` entries, which beat `forceEnabled`. The send scene passes `disablePlugins` the same way. The Exchange scene refuses a pair whose source or destination asset is listed in `disableAssets` before it requests a quote, Stealth on or off, and the send scene applies the same check before it requests a swap-send quote: `disableAssetsCover` matches an entry naming the chain's own coin, one token, `allTokens`, or `allCoins`, and a covered pair shows the Exchange scene's own "no enabled exchanges support" error instead of a quote. The enable flag is the user's preference about swapping; the kill switch is Edge withdrawing an asset from every swap, which binds a send powered by a swap too.

Banned destinations are also taken out of both recipient pickers, before the user can choose one. `getStealthDisableAssets` joins the global `disableAssets` with the entries under `disableAssetsByPlugin.houdini`, since a ban on the one provider these flows use withdraws the asset as surely as a global one, and `getHoudiniAssets` drops every asset the list it is given covers, tokens included. The recipient pickers give it the destination list; the Exchange scene's Stealth pickers give it the list for the side being picked. The quote-time check stays, is passed the destination's real token id, and catches a ban that arrives while a destination is already selected. Its message names the banned asset by code and by the chain it lives on, for a token as for a coin.

### Transaction identity

Three send shapes and one swap shape reach the transaction list, and each carries its own title:

| Flow | Title |
|---|---|
| Cross-asset send, stealth off | Swap & Send |
| Same-asset send, stealth on | Stealth Send |
| Cross-asset send, stealth on | Stealth Swap & Send |
| Swap between the user's own wallets, stealth on | Stealth Swap |

The flow is named on the saved action, not inferred in the GUI. A send is a `swapSend` action (see [The send action](#the-send-action)) written by the plugin, and `getTxActionDisplayInfo` titles it from two facts the action carries: `privacy`, and whether `fromAsset` and `toAsset` name the same asset. A transparent send is a Swap & Send whatever its assets, a private same-asset send is a Stealth Send, and a private cross-asset send is a Stealth Swap & Send.

A Stealth Swap is a `swap` action, not a `swapSend`. When Houdini routes a swap into the user's own wallet privately, the plugin writes `privacy: true` on `EdgeTxActionSwap`, and `getTxActionDisplayInfo` titles that action Stealth Swap. Unlike a Stealth Send, a stored metadata name still wins here: both ends are the user's own wallets, so a name the user gave the transaction reveals nothing the flow conceals. Swaps saved before the flag existed carry nothing that says they were private, so they keep the Swap Funds title.

Privacy changes what a send is called, and nothing about who it paid. The broadcast path skips the `payeeName` write into `metadata.name` for a stealth send, and a private send's title outranks any stored metadata name, so the list reads "Stealth Send" where another send would read a payee. The transaction list's own fallback needs no change, because a swap-send's spend target is the provider's deposit address, never the recipient's.

The details scene names both parties. The recipient the user pasted never reaches `spendTargets`; it lives on the action's `payoutAddress` alone. Every `swapSend` action therefore gets a "Recipient Address" row of its own, private or not, with a copy button. Directly under it sits the spend-target row, which every other transaction titles "Recipient Addresses". On a send-shaped swap that title would name the wrong party, since the row holds the provider's deposit address, so a `swapSend` action titles it "Exchange Deposit Address". That row stays because the deposit address is the one address that makes a stuck order traceable from the app. Ordinary Exchange-scene swaps carry the same mislabel and are deliberately left alone here, since they are not this branch's flows. Why a private send shows its recipient at all is argued in [Show the recipient on the device](#show-the-recipient-on-the-device).

The privacy rules bind on **every** row a flow produced, not just the one the send scene holds. A token send pays its fee in the chain's own coin, and the plugin files that fee row with the same `swapSend` action (see [Naming the send](#naming-the-send)), so every rule keyed on `privacy` reads the same on both rows. The fee row is the fee and not the send, so it keeps the network-fee title while still obeying the name-suppression rule: `getTxActionDisplayInfo` applies the send titles only when the asset action is not a `*NetworkFee`, and the stored-name override stays bound to `privacy` regardless of row. For the same reason the fee row gets no "Recipient Address" row. It paid a network, not a person, and its Exchange Details text still carries the payout address for anyone tracing the order from that row.

The exchange order details render in full for a stealth transaction: order id, provider, both sides' assets and amounts, and the payout address, in the Exchange Details text and in the support email body alike. Support traces a stuck order by its order id and payout address, so both have to be readable by the person asking for help. Getting there required a fix: `SwapDetailsCard` resolved the payout denomination through the destination wallet and returned `null` without one, and a swap-send has no payout wallet to resolve. Every swap-send therefore rendered no card at all. The payout asset's currency config now comes off the saved action's `toAsset.pluginId`, which exists for exactly the case that has no wallet.

### Multi-recipient gating

Gated in both directions. Stealth on or a mismatched recipient hides "Add Another Address"; with multiple recipients present the Stealth Send card and the "Recipient receives" row are both hidden. The toggle state is untouched while the card is hidden, so it comes back unchanged once the send is down to one recipient. Multi-recipient sends also gained a Total Amount row, which the task had left open.

### Stealth Swap

`SwapCreateScene` gets the same treatment at a smaller scale: a toggle that adds `privacy: 'required'` to the quote request and `makeStealthSwapRequestOptions` to its options. The confirmation scene receives that request and those options as route params and re-quotes an expired quote with them verbatim, so the restriction survives re-quotes without the scene rebuilding it from a flag. `quote.request` is not reused for this, because it is the plugin's copy, with a `'max'` quote already resolved to a fixed amount. `PoweredByCard.onPress` became optional so the provider renders as fixed (no chevron, no "tap to change provider") whenever the request carries `privacy: 'required'`.

The request reaches Houdini whatever the provider's switch in Exchange Settings says, per [Provider availability versus exchange settings](#provider-availability-versus-exchange-settings). The create scene also hands the confirmation scene an `onStealthTermsDeclined` callback as a route param, and the confirmation scene carries it through its own re-quote. Declining the provider's terms on a Stealth Swap calls it, which turns the create scene's Stealth toggle off, and then returns to the create scene with no re-quote. The return passes the wallet pair back as route params, because the create scene reads its pair from them and a navigate without params would clear the selection. [Saying that a swap is running](#saying-that-a-swap-is-running) covers what a decline saves.

A Stealth Swap whose pair has no private route shows the error and leaves the toggle on. The request asked for privacy, and quietly re-quoting a transparent swap is the substitution the plugin is told never to make; the user turns the toggle off if a transparent swap is acceptable.

The toggle card shows only once Houdini's list has loaded (`stealthAvailable`). The scene's Stealth state is the param override or the saved choice, and false while the list is missing or the selected pair is blocked, so a saved choice never restricts a swap the user cannot see the toggle for. A pair is blocked when either side is an asset Houdini does not serve, or one the info server bans for Houdini on that side (`disableAssetsByPlugin.houdini`); the reason names the failing side, the sending side first, with `stealth_asset_unsupported_1s`. A blocked pair shows the toggle dimmed and off with the reason under it, a tap toasts the reason and saves nothing, and the saved choice comes back once the user picks a pair Stealth can route. Nothing is probed before the quote, so a provider that cannot quote a served pair still fails at Next. With the toggle on, both wallet pickers list only what Houdini serves: `WalletListModal` takes `allowedAssets` from `getHoudiniAssets`, computed when the picker opens, and each picker leaves out what the info server bans for Houdini on its side: the "from" picker banned sources, the "to" picker banned destinations. With the toggle off the pickers are unfiltered.

### Remembered toggle settings

Each toggle remembers the user's last choice per account, Send and Swap separately, in the synced account settings (`stealthSendEnabled` and `stealthSwapEnabled`), so the choice follows the account to other devices. A tap the scene accepts writes it, and closing the swap-send sheet without agreeing saves Stealth Send off (see [Saying that a swap is running](#saying-that-a-swap-is-running)). A refused tap, the toggle turning itself off on a missing private route, and the `stealth` navigation param (including the `edge://send` link) write nothing, so a marketing link cannot change what the user picked.

The Send scene seeds its toggle on entry, again after every wallet, token, or recipient asset switch, and once more when Houdini's served list lands after the scene opened, through the same eligibility test a tap uses. Before the list loads no send can be swap-routed, so a seed taken then reads the saved choice as unavailable; the extra seed arms it once the list arrives, and a tap made in between still wins. A send that cannot go private, a plain send included, shows the toggle dimmed and off with its reason under it: a source or recipient asset the info server bans for Houdini (`disableAssetsByPlugin.houdini`, named with `stealth_asset_unsupported_1s`), an asset with no route, no private route to itself, an amount below the 25 USD private minimum, or a route the provider refused. A tap on it toasts the reason and saves nothing, and the saved choice waits for the next eligible wallet, token, or recipient asset, or for the reason to clear with nothing else changing, as an amount raised past the private minimum does. Picking the source asset back as the recipient on an asset with no private route to itself turns an armed toggle off the same way. Once Stealth is on, the private minimum is left to the quote's error card, so the line under the toggle shows only while it is off. Address-prefilled entries never offer the toggle, so a saved choice arms nothing there. Within one visit the entry's `stealth` param, then the user's own taps, take precedence over the saved value. The swap tab stays mounted, so its param override lasts until the user switches to another tab.

### Saying that a swap is running

A send routed through Houdini looks like a send and behaves like a swap: the wallet pays the provider's deposit address, and the recipient is paid later by a second transaction the provider broadcasts. The table below lists what tells the user so, and each row answers a different question.

| Surface | Where | Fires when | Persistence |
|---|---|---|---|
| Terms modal | `SwapConfirmationScene`, through `swapVerifyTerms` | the dedicated swap scene confirms a quote Houdini won | the provider's own `agreedToTerms` user setting |
| Swap-send modal | `SendScene2`, through `showSwapSendWarningModal` | the send scene becomes a swap, until agreed to | `swapSendWarning.json` in the account disklet, written on agree only |
| Warning card | `SendScene2`, in the warning cluster | `swapSendActive`, while no error card is shown | none, it is scene state |
| Send reminders note | `SendScene2`, last in the scroll area | a plain send whose recipient is not hidden, while no error card is shown | none, it is scene state |

The terms modal is the pre-existing centralized-provider acknowledgement, keyed by pluginId in `SwapVerifyTermsModal`'s `pluginData` table. Houdini's entry gives it the same three links every other centralized provider gets. Accepting saves `agreedToTerms: true`, and `swapVerifyTerms` returns early on that value without reading the provider's enable flag, so a user who accepted is never asked again, switch on or off.

What a decline does depends on the request. On a swap with Stealth off it saves `agreedToTerms: false`, calls `changeEnabled(false)` on the provider, and the scene re-quotes. Switching the provider off is what lets that re-quote settle on another one. A Stealth Swap cannot take that path: its request force-enables Houdini, so the re-quote would return the same quote and reopen the modal without end. The confirmation scene therefore passes `declineIsCancelOnly` for a request carrying `privacy: 'required'`. The decline then saves nothing, the Stealth toggle goes off, and the user is back on the create scene. The provider's switch in Exchange Settings is not written. Turning Stealth back on and swapping again shows the same modal, on every attempt until it is accepted. The send scene never reaches this modal.

The swap-send modal is the send scene's own, because the send scene never reaches `SwapConfirmationScene` and so never runs `swapVerifyTerms`. It is a skippable `ConfirmContinueModal`, so it has a close button and Back and a tap behind it close it. A logout closes it the same way: `logoutRequest` calls `Airship.clear()`, which settles every open modal through its cancel path. Agreeing writes a disklet key and the modal never shows again on that account. Closing it writes no key, and `showSwapSendWarningModal` resolves `true` (declined), which backs the send out of its swap: the send scene turns Stealth off and saves it off, as a tap would, and drops a picked cross-asset recipient, since Houdini is the only route to it. On the source's own chain the address and tag stay, as picking the source asset back in the picker does; on another chain the whole recipient is cleared, since the address belongs to that chain. The rest of the visit does not arm Stealth again from the saved choice, which would raise the same sheet. The modal shows again on the next swap-send until it is agreed to. A module-level in-flight promise keeps a second call from stacking a second modal; that call resolves `false`, so the decline runs once. It does not use `runOnce`, which would cache a decline for the rest of the app run and let the next swap-send through unacknowledged. The provider names itself off `account.swapConfig[STEALTH_SWAP_PLUGIN_ID].swapInfo.displayName`, so the copy survives a provider change. Its four bullets cover the routing, the wait, a rare AML/KYC hold, and that a held or failed swap is resolved with the provider. The quote does not wait on it, but only agreeing keeps the swap; the card below is the persistent notice and carries no KYC wording.

[`src/actions/SwapSendWarningActions.tsx`](https://github.com/EdgeApp/edge-react-gui/blob/d69c01015d60e24f5e138f9d2fcbe9fc0054d6b3/src/actions/SwapSendWarningActions.tsx)
```ts
export const showSwapSendWarningModal = async (
  disklet: Disklet,
  providerName: string
): Promise<boolean> => {
```

The card is the recurring half. A modal shown once cannot warn the user on their fortieth stealth send, and the wait is a property of every one of them, so `renderSwapSendWarning` sits with the Nym card and reads off `swapSendActive`. An error card (`showErrorCard`, the same test `renderError` uses) hides it. The fixed-to fallback does not: it says what changed in a toast and leaves the card in place, which keeps the swap-and-delay notice on screen while the user can still send. A user who hits the kill switch's "no enabled exchanges" error sees that error alone, not a warning about a swap that cannot run. Private routing gets its own copy, since the sentence a user needs is about the Stealth swap when Stealth is on. That copy does not use the word "private": the card is titled "Stealth swap before send" and its first bullet says the funds are swapped over an obfuscated route.

The note never shows with a swap card or an error card. Every send has two reminders, in this order: the recipient has to be on the network the funds are paid out on, and a transaction cannot be reversed. `sendReminders` holds both, and the first names the wallet's network on a plain send and the recipient's network on a swap-send.

| Send | Address | Send reminders note | Swap card |
|---|---|---|---|
| Plain | none | shown | hidden |
| Plain | entered | shown | hidden |
| Swap | none | hidden | shown, bulleted |
| Swap | entered | hidden | shown, bulleted |

On a plain send `renderSendReminders` draws the two lines as small text under the last card, with no title and no card. On a swap-send the same two lines are the last bullets of the swap card, after the swap sentence and the wait, and the note is not drawn. An error card hides the note as it hides the swap cards. A partner send that fixes and hides the recipient (`hiddenFeaturesMap.address` or `hiddenFeaturesMap.scamWarning`, as ramp sells, gift card purchases and the fiat plugin pass, the last including the payment-protocol invoices it opens) draws no note either: the user never typed that address, and the scam card the note replaces never showed there. The note replaces the "Scam Warning" card the scene showed while the address was empty. The first-send and scan scam modals keep their text.

### Shared price impact

The prototype recreated the price-delta UI. It is instead extracted from the swap confirmation scene into `src/components/themed/PriceImpactText.tsx` and reused by both:

[`src/components/themed/PriceImpactText.tsx`](https://github.com/EdgeApp/edge-react-gui/blob/708912cd96884e443086063a6f21492e193db575/src/components/themed/PriceImpactText.tsx)
```ts
export const PRICE_IMPACT_WARNING_THRESHOLD = 0.05
export function calculateQuotePriceImpact(…)
export const PriceImpactText: React.FC<Props> = props => {
```

## 8. The send scene UX, end to end

Every branch a send-to-address user can hit, from address entry to an armed slider. Three rules organize it: every quote is Houdini-only (no other provider is ever consulted), the UI reflects what the provider actually offers (a capability the pair lacks turns its control off, with a toast saying why), and a degraded state is always recoverable where a degradation exists (the fixed-to fallback re-quotes the send side, the same-asset stealth fallback is the plain send, and pre-emptive refusals explain themselves on tap).

Nodes tagged `[API]` are the only ones that reach the network. Everything else is decided from local state or the served chain list, which is the point: the provider rate-limits tight traffic, so a branch that can be settled without asking is settled without asking.

```mermaid
flowchart TD
  A[Address entered by\npaste, type, or scan] --> B{Source wallet\nparses it?}
  B -- yes --> C[Same-chain send,\nunchanged behavior]
  B -- no --> D0{Another network picked,\nand the wallet's own\nparser accepts it?}
  D0 -- no --> D{A served destination\nchain's parser accepts it?\nserved chains, no request}
  D -- none --> E[Toast naming\nthe reason]
  D0 -- yes --> D3{The wallet's own\nEVM address?}
  D3 -- yes --> E
  D3 -- no --> D1{Send can pay the\nwallet's own network?\nStealth checks, no request}
  D1 -- no --> E
  D1 -- yes --> D2[Recipient set back to\nthe source asset, toast\nnames the network]
  D2 --> C
  D -- exactly one --> F0[Toast names the\nnetwork adopted]
  F0 --> F[Chain adopted as\nRecipient receives]
  D -- several --> G[Network picker modal]
  G -- picks --> F
  G -- cancels --> H[Entry cancelled,\ntoast says no network\nwas selected]
  F --> I{URI carries\nan amount?}
  I -- no --> J[User enters amount,\nsend side guaranteed]
  I -- yes --> K[Receive side guaranteed,\nfixed to]
  K --> L{"Houdini offers a\nreceive-priced route?\n[API] GET /tokens, GET /quotes"}
  L -- yes --> M["Houdini quote arms,\nreceive amount locked\n[API] POST /exchanges"]
  L -- no --> N[Falls back to fixed from:\ntoast, send amount\nseeded from rates]
  N --> O[Card clears when the\nuser edits an amount]
  O --> J
  J --> T{Clears the floor\nfor this route?\n25 USD private, 10 standard\nlocal, no request}
  T -- no --> T2[Under-minimum error card,\nno request sent]
  T2 -. user raises amount .-> J
  T -- yes --> P{Cross-asset\ndestination?}
  P -- yes --> P3{Stealth on?}
  P3 -- yes --> U["Houdini-only forward quote,\nprivacy required\n[API] GET /quotes"]
  P3 -- no --> U2["Houdini-only forward quote,\nstandard routes allowed\n[API] GET /quotes"]
  U -- route exists --> W["Quote arms:\nSlide to Confirm\n[API] POST /exchanges"]
  U2 -- route exists --> W
  U -- no route --> Z[Error card:\nprovider's own message]
  U2 -- no route --> Z
  U -- rate limited --> RL[Backoff behind retryAfter,\nthen rate-limit error.\nNo routeCaps entry written]
  P -- no --> P2{Stealth on?}
  P2 -- no --> V[Plain single-asset send]
  P2 -- yes --> Q0{hasSelfPrivate\nfor this asset?\ntable lookup, no request}
  Q0 -- no --> S2[Toggle refuses to arm,\ntoast names the asset]
  Q0 -- yes --> Q{"Private route\nfor this pair?\n[API] GET /quotes"}
  Q -- yes --> R["Stealth quote arms:\nSlide to send stealthily\n[API] POST /exchanges"]
  Q -- no --> S[Stealth turns itself off:\ntoast, info line under the\ntoggle, pair remembered]
  S --> V
  S -. later toggle taps .-> X[Refuses to arm,\npre-emptive toast]
  N -. later Recipient gets taps .-> Y[Edit icon dimmed; editor\nrefuses to open,\npre-emptive toast]
  J -. toggle flipped either way .-> RQ[Held quote invalidated,\nre-quote with the new\nprivacy and floor]
  RQ --> T
```

Which requests each action produces:

| User action | Requests |
|---|---|
| Address entered or chain picked | none (served chain list) |
| Amount committed, under the floor | none (pre-empted) |
| Amount committed, clears the floor | `GET /tokens` per asset (memoized per chain), then `GET /quotes` |
| Stealth toggled either way | the same pair, re-requested with the new privacy and floor |
| Slider confirmed | `POST /exchanges`, then the normal send broadcast |
| Any of the above, rate limited | the same call retried behind `retryAfter`, up to three times |
| Order status after broadcast | none in-app; the details scene links out to Houdini's order page |

None of the branches above tell the user that the send is a swap, which is the one thing the scene's own layout hides: the amounts, the address and the slider all read like a send. The modal and the card in [Saying that a swap is running](#saying-that-a-swap-is-running) sit across this flow rather than inside it. The modal fires at whichever node first sets `swapSendActive` (adopting a cross-asset recipient at `F`, or arming Stealth at `P2`), on every swap-send until the account agrees to it; closing it instead backs the flow out of swap mode. The card holds from that node until the flow leaves swap mode. Neither issues a request, and neither gates the slider.

One error slot is shared by two owners, and every bug in this area came from ignoring that. The plain-send `makeSpend` effect owns its failures, the quote effect owns the swap's, and expiry belongs to neither: it is a property of the REQUEST, so it survives whichever mode the scene is in and is retracted only by replacing the address. Each owner clears through a helper that refuses to touch what it does not own, which is what keeps an insufficient-funds message from vanishing under a live quote, keeps a minimum-amount message from sitting over a plain same-asset send, and keeps an expired request from leaving a disabled slider with nothing on screen explaining it.

The same discipline governs what may still be approved. A quote is retired the instant anything it was priced against moves: the amount, the address, the source wallet, the privacy toggle, or its own expiry timer. Retiring means dropping the quote, not merely asking for a new one, because the slider gates on a quote being present and a re-quote takes a render to start. A source-wallet or asset switch resets the whole spend rather than the first recipient alone, and retires the toggle, the learned route capabilities, and any error on screen, all of which describe the wallet the user just left. Retirement is read through a ref at the one place that resumes after an await, the PIN spending-limit check on the way to approving, because a render's closed-over quote cannot see a retirement that happened while it was suspended.

Approval is a one-way boundary, as a plain send's broadcast is. The plain path locks its slider once `signTx` returns, because past that point a failure no longer proves the transaction is absent from the network. A swap-send cannot see that point: `approve` signs and broadcasts inside the plugin. So the scene treats the whole call as at or past it. The slider locks as "Send Attempted" for the life of the scene, a failure shows the same "Transaction Status Unknown" card a failed plain broadcast does (or the engine's own text for a rejection it names outright), and the quote effect freezes, so no edit can arm a fresh order or retract the card. Address resets and wallet switches leave the card in place. The one failure that re-arms is the wallet refusing the deposit as not yet spendable, which happens before anything is submitted.

A retired quote is also closed. The core keeps a swap-to-address request's [synthetic destination wallet](#the-synthetic-wallet) alive until every quote carrying it is closed, so the scene closes each quote it will not hold: the runners-up of every request, all quotes of a request a newer one superseded (including an answer that lands after the scene unmounts), and the held quote when it is replaced, cleared, or the scene unmounts. The one exception is a quote retired while its approval is still signing, which the approval closes once it finishes rather than having it closed underneath it.

Learned capabilities are per pair and per session (`routeCaps` in `SendScene2`), because availability is a live provider property: the same pair can regain its private route an hour later, so nothing is persisted. Route limits above the floor (a token's own server-side minimum, or a maximum) never enter this flow; they keep the plain error card carrying the provider's figure, because the route exists and the amount is the problem.

## 9. Testing

### Unit tests

Twenty-four files across four repos hold 400 tests, all passing.

In the gui, 307 across seventeen files:

1. `src/__tests__/util/paymentUri.test.ts` (46): the peek passing a bare address through, trimming whitespace, reading a [BIP-21](#bip-21) scheme, keeping the [cashaddr](#cashaddr) `prefix:` candidate, stripping the [EIP-681](#eip-681) `pay-` prefix, and keeping the case of a `scheme://` address that url-parse would lowercase; the EIP-681 `@chainId` read in decimal and hex, left unset when absent, and a token-transfer code offering no address; `parseCrossChainPayment` returning the chain parser's address, native amount and [memo](#memo), asking for the chain's own coin, accepting the payout token's code with its amount (including a token invoice the parser reads only when asked for that token, which it is asked again for only when the text is a payment URI), keeping a coin code's address but not its amount on a token payout, and refusing a parser rejection, a token code on a coin payout, another token's code on a token payout, and an empty address; `findPayableChains` keeping, in order, the chains whose parser accepts the text with what each read, and finding none when every parser rejects it or there is no chain to ask; and `parseOwnNetworkPayment` keeping the wallet's whole parse, asking with the sent asset's code, accepting a parse that names the sent asset or none, and refusing a different asset in either direction, a coin payment code on a token send (kept on a coin send), a parser rejection, and a parse with no address; `withStatedAsset` naming the chain's coin for an EIP-681 `value`, and leaving an `amount`, a token-transfer code, a bare address and a parse with no amount as the wallet reported them; and `getUriAmountSide` sending a token parse's amount when that token is sent, receiving a coin parse's amount when the coin is paid out and a token parse's when that token is, reading a parse naming no asset as the coin, receiving a corrected coin payment code's amount as the coin's and another chain's amount in that chain's coin, pricing neither side for an asset neither side holds, and placing nothing for a bare address.
2. `src/__tests__/util/houdiniChains.test.ts` (117), run against a fixture of the 38 chains the info server serves, with their real patterns and flags: the cleaner keeping every served chain, keeping a chain's coin and tokens, leaving out a chain served for tokens alone from detection but not from the pickers, dropping one malformed chain without the others, dropping a pattern that does not compile or that matches text that is no address, and applying Edge's replacement patterns; address detection (EIP-681 chain ids naming Robinhood Chain and Monad, a TON address matching TON alone, single-chain detection, all-[EVM](#evm) fan-out for a bare `0x`, scheme resolution by pluginId, Houdini's `bsc`, `doge` and `xlm` names refused as schemes, source chain never offered from that chain's own coin but offered from a token on it, unsupported chains skipped, Solana and Dogecoin and legacy Bitcoin formats, a `bc1` address made only of base58 characters not offered Solana, non-address text rejected, unknown scheme falling back to format matching, a mislabeled scheme not trusted, the Cardano catch-all regression); `getHoudiniChain` and `getHoudiniAssetSupport` reading a coin's flag and a token's flag by `tokenId`, and nothing for a coin served only for its tokens, an asset the list does not hold, or before the list loads; the [memo](#memo)-required set, which a served `false` cannot shrink; and the floor constants ordered [dex](#dex) < standard < private, shaped as biggystring-comparable strings, and equal to the values the provider published. The picker cases pin that the first row is the source asset and adopts nothing, that a token source is offered its own chain's coin, that no payout is listed twice, that each chain's coin is followed by its served tokens, that an unserved token and an unserved chain are left out, that a banned destination row is removed while the source row stays, and that nothing is offered before the list loads. The recipient transitions are pinned too: a pick on the chain already selected keeps the address and a pick on another chain does not (`pickKeepsRecipient`), a source-wallet switch clears a picked token payout and, unless the asset stayed the same, the address (`getWalletSwitchReset`), a memo moves to the tag row when a swap-send starts and back to the plain memo when it ends (`getMemoCarry`), a source-wallet switch that ends a swap-send on a tag chain moves the tag into the plain memo before the reset clears it (`getWalletSwitchMemoCarry`), and the quote request carries the destination's `toTokenId` (`makeSwapSendRequest`). The "Myself" pick is pinned the same way: which of adopting the destination, a plain send, or ending the swap-send a pick means (`getSelfTransferPick`), that the entered amount survives a pick whose address carries none (`keepEnteredAmount`), and when an entered address prices the receive side (`isReceiveSideGuaranteed`). The own-network cases pin that a bare address and a URI naming the chain count as that chain's text, while a URI naming another chain by scheme or by EIP-681 chain id, another chain's address, and free text do not. The `getOwnNetworkBlock` cases pin that a plain send is never blocked, that a Stealth coin send passes where the coin routes to itself privately and is blocked where it does not, that a pair a probe found no private route for is blocked, and that a token source is judged by its own same-asset flag.
3. `src/__tests__/util/stealthSwap.test.ts` (15): every other provider disabled, a preferred provider cleared so it cannot fight the restriction, Houdini force-enabled on every stealth request, a caller's own `forceEnabled` and `disabled` entries preserved, unrelated options passed through, and an account holding Houdini alone; and the kill-switch predicate matching an entry without a token to the chain's coin alone, a named token alone, `allTokens` to every token but the coin, `allCoins` to both, and nothing on another chain; and `getStealthDisableAssets` adding the bans on Houdini to each side, ignoring the bans on other providers, and returning the same lists when nothing is banned for Houdini.
4. `src/__tests__/util/swapErrorDisplay.test.ts` (17): a missing error, minimums and maximums rendered in the units of whichever side was fixed, the limit-free fallback when the bound is zero, both assets named on an unroutable pair including the swap-to-address case where the payout code has to be supplied, insufficient funds from both the typed error and the stringified shape some plugins throw, pending transactions, a geographic restriction, an unrecognized error surfacing the provider's own text, a rate limit never rewritten into a pair error, a thrown non-error stringified, and the original error preserved for the caller to log.

5. `src/__tests__/actions/CategoriesActions.test.ts` (16): the three send titles read off the `swapSend` action's `privacy` flag and its asset pair, a private send's title outranking a stored metadata name shaped like a recipient address, a plain swap-send leaving a stored name alone, a private swap titled a Stealth Swap while a swap that was not private and a stored name on a private swap keep theirs, and the parent network-fee row, on a send and on a private swap, keeping both its own title and its own category while still refusing a stored recipient-style name. The fee-row title case fails on the pre-fix code, which is what makes it worth having. Four more cover `getPluginIdIcon`: a themed provider's logo following the theme with `fit` set, every other provider keeping its one cropped image, MoonPay Trade's themed swap logo fitted, and an unknown or missing provider having no logo.
6. `src/__tests__/scenes/TransactionDetailsScene.test.tsx` (6 of its 8): the "Recipient Address" row carrying the action's `payoutAddress` above "Exchange Deposit Address" on a private and on a transparent send, no such row on the parent network-fee row or on an ordinary send, and a private send's payout address printed in the Exchange Details text and in the support email body. The last two render the scene, press the row, and read what reached the modal and the mailer, so they cover the card through the same `convertActionToSwapData` path the app takes.
7. `src/__tests__/util/addressRejection.test.ts` (5): the wording of each reason a declined address shows, the unrecognized reason taking the app name from the app config and no network name, and every reason being distinct and non-empty.
8. `src/__tests__/scenes/SendScene2.recipientNetwork.ui.test.tsx` (48): the scene rendered on a Bitcoin wallet, and for six cases an Ethereum one, with parsers that accept one address format each (Ethereum and Avalanche share theirs). A lone matching network is adopted with the network-changed toast; a Bitcoin address entered after that sets the recipient back to Bitcoin with the same toast naming Bitcoin, and the next Ethereum address switches again; a Bitcoin payment code keeps its amount through the switch; an entered 0.0015 BTC stays, as the guaranteed send side, through a "Myself" pick of an Ethereum wallet and through an address that adopts Ethereum, and stays on the plain send when a bare Bitcoin address switches back; an Ether send with Bitcoin picked goes back to Ethereum for a bare address Avalanche also fits, with no picker and the toast naming Ethereum; the same send declines the wallet's own address in another letter case and keeps the Bitcoin recipient; a USDT send paying out ETH puts a payment code's amount on the send side as "5 USDT", guaranteed, with the payout estimated; the same send puts a coin payment code's `value` on the receive side as "0.002 ETH", guaranteed; an Ether send paying out USDT takes a USDT `transfer` code, which the wallet reads only with the token's code, sets its payee and puts "5 USDT" on the receive side, guaranteed; the same send with Tether picked declines a USDT `transfer` code to the wallet's own address, keeps a gateway `transfer` code out when its gateway warning is declined, and never asks the wallet to read bare text such as `payee@example.com` as USDT; a Bitcoin send with Tether picked reads a USDT `transfer` code through the Ethereum parser, sets its payee and puts "5 USDT" on the receive side, guaranteed; a USDT send with Bitcoin picked pays that coin code as ETH with the network-changed toast, where a plain send of the token would have read it as two billion USDT; a plain send closes with the two reminders as a note, before and after an address is entered, with no scam warning card and no swap card; a swap-send draws no note and carries the reminders once inside the swap card, naming the recipient's network, before and after an address; the Stealth card likewise ends with the reminders once and the scene draws no note; an error card on a plain send hides the note; a send whose recipient is hidden by `hiddenFeaturesMap.address` or `hiddenFeaturesMap.scamWarning` draws no note; text no network takes returns the unrecognized reason, shows no toast from the scene and leaves the earlier address in place; a mistyped Bitcoin address, bech32 or legacy, on a Bitcoin send returns the invalid-Bitcoin reason with no picker; a `0x` address whose checksum no EVM parser accepts, on an Ether send, returns the invalid-Ethereum reason with no picker; the same `0x` on a Fantom send, a network the swap provider does not serve, returns the invalid-Fantom reason; a network picked in the picker shows no toast; a plain send of an asset no Stealth route serves shows the toggle dimmed with its reason, which a tap toasts without arming, the Stealth minimum is named on a plain send and on a swap but left to the quote once Stealth is on, an armed toggle turns off on a recipient asset with no private route to itself and arms again on one that has a route, a toggle held off by the private minimum arms once the amount clears it, a source asset and a recipient asset banned for Houdini each show the toggle dimmed with its reason and a tap toasts it without arming, and the note stays after a Stealth quote fails and turns the toggle off; and a dismissed picker shows the no-network-selected toast and adopts nothing. Five cases run with Stealth on: a coin code's amount is left off a same-asset token send; a code's destination tag is kept through the switch; a token with no private route to itself is refused; a source whose private route came back unavailable is refused; and the swap card stays when the receive amount cannot be guaranteed.
9. `src/__tests__/modals/RecipientAssetListModal.test.tsx` (5): every row naming its asset, its network and its code, including one coin on two networks and one token on two networks; no row carrying a radio mark; a tap resolving with the row's key instead of its label; the search matching the name, the network line and the code; and a search split across name and code matching nothing.
10. `src/__tests__/actions/HoudiniChainsActions.test.ts` (3): the served list loaded into the store, a rollup without the field leaving a loaded list in place, and the same rollup loading no chains before any list has loaded.
11. `src/__tests__/scenes/SwapCreateScene.test.tsx` (15 of its 16): an ordinary swap asked for after the Stealth terms are declined, with no `privacy` and no `forceEnabled`; the Stealth Swap toggle offered before any wallet is picked and hidden until Houdini serves its list; the `stealth` param turning it on; the saved choice starting the toggle, overridden by the param without being saved, saved by a tap, the override dropped when the user leaves the swap tab, and a param that arrives after the tab mounted applied; a Houdini-only ban on the source asset, one on the destination asset, and an asset Houdini does not serve each dimming the toggle off with a reason naming that side, a tap toasting it without arming or saving, and a banned pair quoting as an ordinary swap; the saved choice coming back on a pair that can route; each Stealth picker leaving out what Houdini is banned for on its side, a source ban dropping that asset from the "from" picker and keeping it in the "to" picker; and with Stealth off a Houdini-only ban not blocking the swap.
12. `src/__tests__/components/AddressTile2.test.tsx` (1): a token row in the "Myself" picker reads that token's receive address (`getAddresses` with its `tokenId`) and hands the token asset to the scene.
13. `src/__tests__/util/keysStore.test.ts` (1 of its 32): on a warm launch, `initializeKeys` returns before the background keys fetch settles, with no rollup listener called yet; once the signed rollup lands, the listener is called with `rollupRaw` holding `houdiniAssets`. It times out on the code without the notify.
14. `src/__tests__/util/stealthSwapQuotes.test.ts` (6): the request options run through the core's own `fetchSwapQuotes`, in a fake account holding Houdini and one other provider, once with Houdini switched on in the exchange settings and once with it off. In both states a Stealth request is quoted by Houdini alone, and a Stealth request whose caller disabled Houdini is rejected. A request with Stealth off gets a Houdini quote only while the switch is on.
15. `src/__tests__/modals/SwapVerifyTermsModal.test.tsx` (8): a provider with no terms passing, an accepted user never asked again with the provider enabled or switched off, an accept saved under both decline modes, the default decline switching the provider off, a cancel-only decline saving nothing, and the modal shown again on the next attempt after one.
16. `src/__tests__/scenes/SwapConfirmationScene.test.tsx` (3 of its 17): a declined Stealth Swap calling the toggle-off callback and returning to the create scene with its wallet pair and no re-quote, a declined swap with Stealth off re-quoting as before, and the requoted confirmation keeping the toggle-off callback.
17. `src/__tests__/scenes/SendScene2.ui.test.tsx` (16 of its 24): the Stealth Send card and the "Recipient receives" row hidden with two recipients; the toggle armed from the `stealth` param, left off without it, and armed by nothing on an address-prefilled send; armed from the saved choice, including once the served list lands after the scene opened, but not on an address-prefilled send; the param overriding the saved choice without saving it, a tap saving it, a re-seed after a wallet change, and a tap made on this visit kept across one; and on a wallet that cannot go private, the toggle opening dimmed and off with its reason and no toast or save, a refused tap toasting and saving nothing, the saved choice and the param arming on the next wallet that can, and a re-seed on a token switch within one wallet.

In edge-core-js, 19: `test/core/synthetic-wallet.test.ts` (5) for the synthetic wallet's shape and bridge survival and its address list (every address returned verbatim, the first paid out to); `test/core/account/account.test.ts` for `parseUri` on a config with no wallet (the chain's coin, a builtin token by currency code, and a custom token the parser has to be told about) and a send request quoted end to end; `test/core/currency/wallet/currency-wallet-cleaners.test.ts` for a `swapSend` action round-tripping through the disk cleaners and one without `privacy` rejected; the plugin-selection truth table in `test/core/swap.test.ts` (8), which pins that a caller can reach a provider the user switched off and can never reach one it disabled itself in the same call, and `test/core/swap-quote-close.test.ts` (2) for the synthetic wallet's reference-counted release, including a double-close that must not free it twice.

In edge-exchange-plugins, 46 in `test/houdini.test.ts`: 5 acceptance tests replaying recorded fixtures (quote retrieval both directions, order creation, destination-tag threading, a token payout to a pasted address), and 41 offline behaviors driven from local responses. The offline half exists because a recorded fixture replays one canned answer per URL, which cannot express a specific SEQUENCE of statuses or a route mix the live API will not produce on demand. It covers native-token resolution for each shape the catalogue gives a coin's row (a `null`, empty or contract-style address, and a `chain` that differs from the queried name), the private-only filter declining when a pair offers transparent routes alone, a transparent route taken when privacy was not requested, private preferred over a better-priced standard route, a dex route taken for a plain send only in the shape the plugin can execute, a private same-asset request allowed and any other same-asset request declined, a chain with no native declined before any quote goes out, the fixed-versus-floating label on forward and reverse quotes, a rate-limited call retried behind the window the API reports, the retry budget running out with a message that names the rate limit rather than the route, an unserved chain asked about once and then remembered, a lookup the provider failed to answer deliberately left uncached and reported as a provider failure rather than an unsupported pair, both legs of a same-asset quote sharing one lookup, a reported retry window longer than our own cap honored while the cap still bounds growth when none is reported, a backoff that would outlive its quote failing fast instead, the Unix-seconds `validUntil` the API actually sends parsed correctly, a max quote creating one exchange rather than two, a `VALIDATION_ERROR` surfacing its field message instead of the generic "Validation Failed", the max probe setting `skipChecks` and clamping an above-limit balance rather than throwing, the trust boundary refusing an inflated deposit amount on a forward quote and on a reverse quote (against the route ceiling and against the route's own quoted send amount, while accepting an order that restates its quote with rounding), minimums rounding up and maximums down, a numeric and a blank deposit tag both surviving the cleaner, the 409 deposit-address-in-use fallthrough to the next route, and the saved action: a `swapSend` with the recipient and the request's `privacy` for a pasted-address destination under both privacy settings, and a `swap` naming the payout wallet for one of the user's own wallets.

In edge-info-server, 28 in `src/__tests__/houdiniAssets.test.ts`: assets keyed by Edge `pluginId` and `tokenId`, with tokenIds derived the way Edge derives them and Houdini's row chain names mapped onto pluginIds; rows on unlisted chains and tokens on chains without Edge token support skipped and counted; the coin taken from the `mainnet` row even when it carries an address; the first of two rows for one asset kept; missing flags read as false; a chain whose every row was skipped dropped; Houdini's ids kept out of the rollup; every page fetched with the partner credentials, coins included; one odd-shaped row costing nothing else; a failed page retried; and a throw on an HTTP error, a page that never arrives, an empty list, a list with no asset left after the trim, pages that change size mid-fetch, a row with no id, and pages holding fewer distinct ids than the total. The engine replaces the stored list with a complete answer, fills a document with no list yet, and writes nothing on a failed fetch, a partial fetch or a missing key.

Full-repo verification: `verify-repo.sh` PASSED on all three repos, covering install, prepare, lint, and the full jest and mocha suites.

### Maestro suite

The [maestro](#maestro) drive flows for this feature live in the agent flow
library (`~/.cursor/skills/build-and-test/maestro/`), not in this repo: one flow
per user-visible branch, built from reusable `stealth-*` subflows. The point of
the split is that a later session can drive one specific state (a live private
quote on some other pair, say) in a handful of `runFlow` steps rather than
walking the simulator by hand. The library's README documents how to run the
suite whole or one flow at a time, what each env var needs from the signed-in
account, and the two gotchas that cost the most time to find: the confirm slider is a pan gesture
that ignores coordinate swipes entirely, and notification cards float over the
bottom of every scene including the slider. The launch subflow also closes the
"Verify your password" prompt, which covers the scene on some launches and hides
the tab bar every walk waits for.

The flows drive rather than assert. Each asserts only enough to gate its next
step, because behavioral claims belong in the unit tests and in this document.
The two flows that move funds carry the `stealth-spend` tag and nothing else, so
a run of the suite by its ordinary tag can never spend.

On-device, iOS simulator, account `edge-funds`, against the live provider:

5. **Executed cross-chain send.** ETH wallet, Litecoin address pasted, destination auto-adopted, 0.25 LTC guaranteed on the receive side, live quote 1 ETH = 39.59988278 LTC, executed to the success scene. Broadcast `0xa87fd77e1a64310d565e462cbc91e5f3e0e748ff1bbb62857455aef37e4044e7`, 0.00631315 ETH ($11.93), category `Exchange:To LTC`. Source wallet moved 0.0175191 to 0.0111629 ETH.
6. **Executed cross-chain send from a scanned URI**, plain and with Stealth on: `176c833c6f0ef09ea9c2ba5eb6a39e079a13262aadd362d87d195350114a54dc` and `53f03d92da63c9b20dc29a0c296b4043cefb71e334066bf78529d6cec2b11cb6`.
7. **Executed plain cross-asset send**, on the phase 2 pre-followup code state where a stealth-off send fanned out to every provider (ChangeNOW won): `0xfd51a5c5d4ba44267d257506c977a8e88952f56987e653d2b812502fa739cf8b`. It covers the send-to-address broadcast path, not the provider restriction.
8. **A 10-case entry-path and chain matrix**: typed Ethereum address into a Bitcoin wallet (picker to Ethereum, and separately to Polygon); typed Solana address into an Ethereum wallet; scanned `bitcoin:` URI from an Ethereum wallet; scanned `ethereum:` URI from a Bitcoin wallet; pasted Bitcoin address into a Litecoin wallet; typed Ethereum address from a USDC (Algorand) and a USDT (Tron) token wallet; deep link confirming unchanged same-chain behavior. Chains exercised: BTC, LTC, ETH, POL, SOL.
9. **Regression:** plain same-asset sends, multi-recipient [UTXO](#utxo) sends, and the multi-recipient gating, all verified on device.
10. **Stealth auto-disable mechanics, live**, on the phase 5 code state: ETH wallet, pasted LTC address, stealth armed, amount entered. The quote failed on the missing private route, the toggle turned itself off with the toast, the info line pinned, and the fallback re-quote of that code state executed through ChangeNOW (`0x2f281f4ea143a775355da7876290aaa2a9a7d44160a68eeac89b1ebe92ac284c`). It covers the toast, info line and `routeCaps` mechanics, which are the same lines the same-asset branch runs; the cross-asset fan-out it re-quoted through belongs to that code state alone.
11. **Fixed-to fallback, live.** PIVX wallet ($89), stealth on, own PIVX address pasted, "Recipient gets" set to 1000 PIVX: the reverse quote failed (no receive-priced same-asset route), the toast fired, the send side became guaranteed at the rate-seeded 1000 PIVX, and the warning card appeared. Tapping "Recipient gets" afterwards refused with the pre-emptive toast; editing "You send" cleared the card. The post-fallback forward quote then surfaced the provider's PIVX deposit-address defect (retrospective item 4), which is unrelated to the fallback mechanism.
12. **Pre-emptive stealth refusal, live.** Re-tapping the stealth toggle on the known-unavailable ETH to LTC pair refused to arm and toasted, without issuing another quote.
13. **Houdini exclusivity, live (phase 6).** ETH wallet, pasted LTC address, 0.006 ETH, Stealth OFF: the quote went Houdini-only and surfaced `SwapCurrencyError: Houdini does not support ethereum:null to litecoin:null` in the error card, where the phase 5 code had produced an armed ChangeNOW quote on the same pair and amount. Repeated with Stealth ON: the toggle stayed on and the same error card appeared, with no auto-disable toast and no re-quote. Both amount entries went through the new flip-input modals (You send in ETH/USD, Recipient gets in LTC/USD via a borrowed Litecoin wallet). Amount errors were also confirmed unchanged: 0.002 ETH (below the provider minimum) produced the plain error card with the toggle still armed. The same-asset auto-disable degrade was NOT drivable this phase: the provider's route availability flapped during testing (private routes present on one probe, absent minutes later) and no funded same-asset pair lacked a private route at a fundable amount; the toast, `routeCaps`, and degrade mechanics are the same lines phase 5 drove to execution.

14. **Amount-row title states, live (phase 13).** XLM wallet, "My Sonic" adopted as the destination, 158 XLM entered on the send side: the send row read `You send (Guaranteed)` in green with a bare amount and the receive row `Recipient gets (Estimated)` in orange with the `~` prefix, on a live quote of 1 XLM = 7.67561925 S. Editing "Recipient gets" to 1200 S swapped both, `Recipient gets (Guaranteed)` green and bare against `You send (Estimated)` orange with the tilde, and the reverse quote resolved at 1 XLM = 7.56043868 S with the slider armed. Nothing was sent.

15. **Executed a private Stealth Send priced in fiat (phase 16).** Litecoin wallet, own Sonic wallet adopted through the Myself picker, `28` typed into the "You send" flip input with USD as its open field: the row committed `0.61556 LTC`, the private quote came back at `1 LTC = 1948.10181555 S` (1.63%) for `~1199.17355358 S ($27.54)` with a `0.00052969 LTC` network fee, and the slide reached the success scene. The transaction's details read `Amount in USD $28.04` against `Ł 0.61556 (+0.000529 fee)`, category `Exchange:To S`, deposit address `MG4xVKRzGkYcyHuFBdxNzvBwg2gG1GAdWy`. Both rows were also opened on a second pair (XLM to Sonic) purely to see which field they present: each opened on USD with the crypto amount above it, and `30` on the send side resolved to `185.176 XLM ($30.00)`.

16. **Pasted destinations, live (phase 22).** From a Litecoin wallet holding 0.68125 LTC: a pasted Bitcoin Cash address with Stealth on reached a private quote of `0.127768 BCH ($29.24)` at `1 LTC = 0.2281164 BCH` with the slider armed, and was not sent. A pasted TON address with the destination tag `edge-stealth-test` and Stealth on quoted `21.45672 TON` at `1 LTC = 38.28822269 TON` (2.12%) and slid to the success scene; the transaction reads "Stealth Swap & Send", `Ł 0.5604 (+0.00306 fee)`, `$30.15`, category `Exchange:To TON`, order `7UFJMkByut8apEpPGHPiiD`. A pasted Monad address from an ETH wallet, with Monad picked first, returned "No enabled exchanges support ETH to MON" at 12 USD with Stealth off and at 26 USD with Stealth on, which is the state before the plugin took dex routes (item 18).

17. **Launch prompt, forced and organic.** With the "Verify your password" prompt forced open once per bundle load by an uncommitted edit, `stealth-launch.yaml` closed it through `modal-close-button` and reached the tab bar. The same subflow closed it again on its own trigger later in the run, when a tap landing on the password card raised it over a success scene.

18. **Monad over a dex route, live (phase 22).** Funded by swapping `12.001 USDC` into `123.42 POL` inside My Polygon 2 on the Exchange scene (0x Gasless Swap, 1.16%). A pasted Monad address from that wallet, Monad picked first and Stealth off, quoted `~521.038595453371 MON ($12.04)` at `1 POL = 4.17231418 MON` and slid to the success scene. The transaction reads "Swap & Send", `POL 124.88 (+2.26194 fee)`, category `Exchange:To MON`, order `2JrCoeLG36zo7pdRRWcwYn`, whose Houdini record carries `isDex: true` and the source transaction hash the plugin reported through `dex/confirmTx`.

## 10. Phase history

### Phase 1: prototype and the bridge verdict

- **Sketched:** prove a swap-to-address flow end to end.
- **Shipped:** prototype PRs [#6054](https://github.com/EdgeApp/edge-react-gui/pull/6054) and [#6031](https://github.com/EdgeApp/edge-react-gui/pull/6031), with a parallel scene, a four-chain hardcode, and a GUI-built fake destination wallet.
- **Diverged:** the fake wallet did not survive the [yaob](#yaob) bridge, which moved the synthetic wallet into the core and set the shape of the whole design.

### Phase 2: production implementation

- **Sketched:** replace every prototype hack with real wiring.
- **Shipped:** the core `toAddressInfo` seam, the Houdini plugin, and `SendScene2` integrated in place with a 38-chain metadata table, linked amounts, expiry re-quoting, destination tags, and both Stealth toggles.
- **Diverged:** the prototype's reroute of the wallet Send button and its `HoudiniSendScene` re-skin were deleted rather than adapted, and the price-delta UI was extracted for reuse instead of recreated. The provider restriction also changed inside the phase. The first cut restricted stealth sends alone and fanned plain cross-asset sends out to every provider; send-to-any became Houdini-exclusive instead. That fix was autosquashed into the feature commit, and neither the PR body nor this document recorded it, which set up the phase 5 regression.

### Phase 3: scanned payment URIs

- **Sketched:** a scanned QR carries a URI, not a bare address, so the cross-chain branch has to read one.
- **Shipped:** `paymentUri.ts` plus URI handling in the cross-chain branch, driven to execution on funded wallets in both plain and stealth modes.
- **Diverged:** the first cut routed a URI amount to the guaranteed receive side unconditionally. Provider probing showed no receive-priced route exists for same-asset pairs at any amount, which would have made every same-asset payment URI unquotable, so the routing was gated on the destination being cross-asset.

### Phase 4: cross-chain address entry

- **Sketched:** an Ethereum address could not be pasted or typed when sending from a Bitcoin wallet, and the full URL failed too. Cover the top chains, USDC and USDT, and every entry path.
- **Shipped:** `detectHoudiniChains` and the `onUnparsedAddress` hook, the disambiguation modal, the two regex corrections, and the 10-case matrix in [Section 9](#9-testing).
- **Diverged:** the bug was assumed to be a parsing gap and turned out to be an ordering gap. The cross-chain override worked correctly but only engaged once "Recipient receives" had been changed, which nobody does before entering an address.

### Phase 5: route availability in the UI

- **Sketched:** the UI reflects what the provider actually offers. The stealth toggle turns itself off with a toast on a pair with no private route, a fixed receive amount falls back to a guaranteed send amount (toast plus a warning card that clears on edit) when no receive-priced route exists, and disabled controls explain themselves on tap.
- **Shipped:** the `routeCaps` mechanism, both fallbacks, the pre-emptive refusals, and the warning card, driven live on ETH to LTC (stealth auto-disable through to an executed swap) and PIVX to PIVX (fixed-to fallback on a funded wallet).
- **Diverged** twice, and the second divergence was a regression. The unconditional Houdini restriction had been intended behavior since phase 2, but the PR body still described the original fan-out and the autosquash had made the restriction look original, so it read as drift. This phase made the restriction conditional on the toggle and re-routed the stealth fallback through a provider fan-out. The executed swap in [Section 9](#9-testing) item 10 ran on that code state. Phase 6 reverted it.

### Phase 6: Houdini exclusivity restored

- **Sketched:** all send and swap functionality is Houdini-exclusive, the PR body is out of date, and the documentation has to make the confusion unrepeatable. The swap-send amount modals become flip inputs.
- **Shipped:** the unconditional `makeStealthSwapRequestOptions` restored at the quote call, the stealth auto-disable narrowed to same-asset pairs (cross-asset, the toggle does not change a Houdini-only request, so a missing route keeps the error card), the `stealth` quote-effect dependency dropped again, every fan-out claim purged from this document and the PR body, and both amount rows moved from plain text modals to `FlipInputModal2` ([Linked amounts](#linked-amounts)).
- **Diverged:** nothing. The retrospective gained the doc-drift item this regression earned.

### Phase 7: routable Myself picker and transaction identity

- **Sketched:** two features and a standing rule. The rule is that supported-destination logic is route-derived on every surface, with the branch audited for hardcoded assumptions. Feature A: the "Myself" picker lists every routable destination asset, same-asset pinned to the top through an opt-in grouping prop, with private availability handled by the toggle rather than by filtering the list. Feature B: swap-sends, stealth sends and stealth swap-sends are distinguishable in the transaction list and details, through a first-class action field rather than a metadata convention, with the recipient suppressed in the UI but preserved in storage.
- **Shipped:** all of it, plus the [Destination assets are route-derived](#destination-assets-are-route-derived) and [Transaction identity](#transaction-identity) sections and three decisions recording the rationale in the same turn the code landed.
- **Diverged:** `swapType` extends the existing swap action instead of becoming its own `actionType`, because these flows are swaps to every existing consumer and a new action type would drop them out of all of it.

### Phase 8: PIN gate and quote-state hardening

- **Sketched:** nothing new. A finalize-gate re-confirmation found the PR sitting in draft, which had suppressed the reviewer bots entirely; this repo runs no typecheck on pull requests, so the draft bought nothing and hid everything. Marking it ready produced seven findings across two review rounds.
- **Shipped:** the stale-quote clear on every amount commit plus a generation guard on the quote effect, the fixed-to fallback no longer stranding the scene when rates are missing, the [PIN spending limit](#pin-spending-limit) gating swap-send at all three points it was bypassed, a null check on an empty quote list, a full swap-send reset when the address is cleared, and the stealth degrade wired into the confirmation scene's re-quote.
- **Diverged:** the deferred-work table said PIN limits on stealth sends were "not doing". That decision is reversed here, and the reasoning behind it is recorded as a mistake worth keeping.

### Phase 9: real failures in the error UI

- **Sketched:** swap and send failures must show the real cause (provider message, limit floor, network error) instead of a catch-all alert.
- **Shipped:** the swap flow's error mapping moved out of `SwapProcessingScene` into `src/util/swapErrorDisplay.ts` and the send scene now uses it, so a failed send-to-address quote renders the limit that was crossed, the pair that cannot route, or the provider's own message rather than "Unexpected Error". The review rounds that followed produced six more fixes. Three are behavioral: the PIN spending-limit flag became a derived value instead of effect-written state (it could lag a render behind a live quote and leave the slider armed), a source-wallet change now clears the Stealth toggle and learned route capabilities, and a private send's title now outranks any stored metadata name. The rest are corrections: `upgradeSwapData` receives the payout wallet rather than the source wallet, so a payout currency code resolves against its own chain; `trackSwapError` reports the destination wallet type instead of repeating the source; and the Hedera `addressValidation` pattern escapes its dots, which previously made them wildcards that accepted `0X0Y12345`.
- **Diverged:** one finding was rejected rather than fixed, that the limit ignores the network fee, because `origin/develop` computes it the same way for every plain send and changing only this path would make the two disagree.

### Phase 10: the provider feedback round

- **Sketched:** a feedback round from the Houdini team plus two internal reviewers, carrying a standing rule (every supported-destination decision is route-derived) and two hard constraints (no availability probing or per-pair caching of any kind, and graceful rate-limit handling).
- **Shipped:** the Myself picker's same-asset capability reads Houdini's own `hasSelfPrivate` flag instead of assuming it, and the Stealth toggle refuses to arm for an asset that lacks it; the toggle re-quotes on every flip, which it did not before, because the request now genuinely differs by privacy and floor; the three minimums were confirmed against the live API and became named constants enforced before any request leaves the app; the plugin honors `privacy: 'required'`, so a plain Swap & Send can use the standard routes that are the only ones on offer between 10 and 25 USD, while a Stealth send declines rather than silently taking one; every call backs off behind the API's own `retryAfter` and reports a rate limit as a rate limit; the exchange order details render on a stealth transaction's detail scene, which they never did; the send scene ignores the global exchange-provider setting while the Exchange scene keeps honoring it; and the Houdini amount rows show their fiat value inline in parentheses through the shared `FiatText` component.
- **Diverged:** nothing was dropped, but the standing-rule audit found more than the asks did. Four chains were offered as destinations that Houdini serves no native for at all, and six more could never resolve a token id because the API spells "no contract address" as an empty string on those chains while the plugin tested only for null. Both are fixed; see [Retrospective item 6](#where-this-document-was-wrong-or-silent).

The review round on that work produced nine findings across five passes, and two were privacy holes of the same shape as the one the round set out to close. The Exchange scene's Stealth Swap restricted the provider but never demanded a private route, so a wallet-to-wallet stealth swap could be served a transparent standard route under a private label; it now sets `privacy: 'required'` on the initial quote and on the expiry re-quote. A held quote survived a switch to another wallet on the same asset, leaving an order created against the previous wallet's refund address armed and approvable. The rest were state hygiene: the floor guard raced an in-flight quote until every run of the effect began retiring its predecessor, the two effects were clearing each other's errors, a token send to its own chain was titled "Stealth Send" when it pays out native and so crosses assets, the fixed-to fallback read a stale rate snapshot, and forward quotes claimed to be fixed. One finding was rejected in part: adopting `checkInvalidTokenIds` wholesale would have rejected same-asset swaps outright, which is the feature.

### Phase 11: the follow-up sweep

- **Sketched:** work the previous round's own follow-up list rather than carrying it, with three of its items answered directly. Funding is not a precondition to wait on: a wallet a test needs is funded by swapping into it, and only the spread and fees count against the budget, since the principal stays in the account. The dependency-publish item was wrong to write down at all, because this feature is pinned to our own core and exchange-plugin changes. And a product question left open for two phases was to be decided, not re-deferred.
- **Shipped:** the six chains whose native coin the API reports with an empty contract address were driven for real, on a wallet funded by swapping into it, ending in an executed private Stealth Send between two of them; the spending-limit question decided against the pre-Houdini arithmetic; unit coverage roughly tripled, with the plugin's route filter, native-token matching and rate-limit backoff moved onto deterministic local responses; a composable [maestro](#maestro) suite covering every user-visible branch; and the token lookup taught to remember a miss, so a chain the provider serves no native for declines on one call per session instead of one per quote.
- **Diverged** twice. The funding swap chose its source badly first: the provider handed back a PIVX deposit address the PIVX plugin cannot spend to, which cost an attempt and is recorded as a provider defect rather than ours. And the audit's own finding was mis-fixed. Four chains the provider serves no native for were hardcoded to `null`, on the reasoning that a mapped name surfaced an error where a `null` would decline; both paths raise the same `SwapCurrencyError`, so the reasoning was wrong and the fix was a snapshot of a live fact. A follow-up round reverted it and cached the token-lookup miss instead, which costs the same single call without asserting anything the provider might change.

### Phase 12: the suite green, and a reviewer that came back

- **Sketched:** replace the hardcoded chain nulls with the dynamic decline the previous round should have written, correct the overstated claim recorded alongside that fix, and get every flow in `maestro/14-stealth/` passing end to end while swapping only for assets a flow actually needs. Mid-phase, the send scene's provider-floor card turned out to be hardcoded to dollars, and the reviewer bot had run out of quota, which the harness should handle without treating a silent reviewer as a clean one.
- **Shipped:** all ten flows pass, verified one at a time with the driver killed between, because a failing flow takes the driver down and every later flow then reports a connection error that reads as a suite-wide break. Getting there fixed seven defects in the suite rather than in the app: a search-field focus race that dropped the typed filter, rows never satisfying the default full-visibility requirement, a transaction row whose accessible label is the whole row joined, so a text match resolved to a container and tapped nothing, a PIN loop paying for six passes after the gate cleared, a picker missing the wait its shared subflows already had, a [memo](#memo)-chain default naming a display name the picker does not use, and two funded flows running the same direction so they could not run back to back. The floor message now converts through the rates the scene already holds and formats with the shared helper, verified on device by switching the account to EUR and reading back "Private routing needs at least EUR 21.80".
- **Diverged** once, and it was the harness. The reviewer-availability classifier written this phase read the check-run bucket, and Bugbot reports `skipping` on a HEAD it has in fact just reviewed. Trusting the bucket would have filed a real finding as "reviewer unavailable" and walked past it. The classifier now asks whether a review exists pinned to the head commit, which is the only proof of coverage, and the bucket merely raises the question.

That correction mattered immediately: the reviewer's quota returned mid-phase and it filed seven findings across three pushes, six of which were real provider-interaction bugs (a failed token lookup indistinguishable from an unsupported pair, both legs of a same-asset quote spending two calls on one answer, a provider retry window truncated by our own cap, a retry that then outlived the quote it would resend, a `validUntil` the parse could not read, a max quote spending two of the one-per-minute exchange slots, and a validation failure reporting "Validation Failed" instead of its real reason). One was rejected with reasoning. Each plugin fix carries a test.

A second review round followed on the gui, four more findings, all real: a quote surviving the toggle that repriced it, a quote surviving its own expiry while the terms modal deferred the navigation away, an asset change whose reset was overwritten by a stale spread of the pre-reset value, a superseded `makeSpend` landing after the scene had moved to quoting and clearing an error it did not own, and the expiry message being retracted as though the plain send owned it. They are one theme, and [Section 8](#8-the-send-scene-ux-end-to-end) now states it: one error slot has two owners plus a request-scoped case, and a quote is retired the instant anything it was priced against moves.

### Phase 13: the state word moves into the row title

- **Sketched:** the state word sat on its own line under the amount, so each of the two linked rows read as three stacked lines and the number was not the last thing on it. Put the word in the row's title instead, parenthesised, green for the guaranteed side and warning orange for the estimated one, on both rows.
- **Shipped:** `EdgeRow` grew a `titleState` node it renders after the title, and `EdgeText` grew `PositiveText` to sit beside the existing `WarningText`. Both colour components set colour only, so a span nested in a 0.75rem header keeps the header's size rather than jumping to the 1rem body size an `EdgeText` would have forced. The scene passes the word and drops the third line; the estimated side keeps its `~` prefix, which marks the approximation next to the number rather than away from it.
- **Diverged** once, and the linter found it. The first cut widened `EdgeRow.title` to a node so the scene could compose the whole header itself. That put raw text in a fragment outside any `<Text>`, which `react-native/no-raw-text` rejects, and it would have made every caller wanting a tinted word rebuild the shared header style. Moving the parentheses into `EdgeRow` fixed both, and phase 15 then moved them back out to the caller for a different reason.

The suite needed two changes for the new titles, both of which say something about the old ones. The shared amount-row subflow matched the row by its exact title, which the state word now breaks, so it matches a prefix; and it now erases the flip input before typing, because the input opens pre-filled and `inputText` appends, which silently commits a concatenated amount on any re-edit. The payment-URI walk asserted a bare `Guaranteed` that no longer stands alone as its own element, and now asserts the whole title, which also binds the guarantee to the row that should hold it.

### Phase 14: the row that named the wrong party

- **Sketched:** a tester reported the recipient visible in a private send, with a screenshot of the transaction details scene and no further detail.
- **Shipped:** the row is titled from the action, "Exchange Deposit Address" whenever the saved action carries a `swapType`. The audit that went with it found a real leak the report had not: a token send's parent network-fee row carries the plugin's unstamped action, so `swapType` is absent there and its Exchange Details renders the payout address the token row hides. Both are covered in [Transaction identity](#transaction-identity).
- **Diverged** twice, both inside the fix. Stamping the fee row makes it a send-shaped swap to every consumer, and `getTxActionDisplayInfo` titles those from `SWAP_SEND_LABEL_MAP` before it looks at the asset action, so the first cut retitled the fee row "Private Send" and put what looked like a second private send in the list. The title map now applies only when the asset action is not a network fee, while name suppression stays bound to the flow. The second divergence came from review: the fee-row stamp is a second `saveTxAction` inside a `try` the send deliberately does not fail on, so a stamp that fails leaves the row unstamped and the send still reports success, which is a privacy rule failing OPEN on a best-effort write. Rather than harden the write, the rule moved off it. The payout address is now suppressed on any network-fee row whether or not it carries a `swapType`, which costs nothing (the fee row is not the payment) and holds for pre-stamp transactions too.

The report was half right, and the half that was wrong is the interesting one. The screenshot pointed at the "Recipient Addresses" row, which holds `spendTargets[0].publicAddress`. On a send-shaped swap that is the provider's deposit address; the payee rides on `savedAction.payoutAddress` alone and was already suppressed everywhere it renders. The transaction settled it without argument: the row's address received 38,693 sats, the gross send side the scene showed as "Exchange 0.00038693", while the payee was owed the 37,580 net shown as "To 0.0003758 BTC". The address has two transactions and forwarded the full amount, which is what a single-use deposit address looks like. So the data was right and the label was wrong, and a label that says "recipient" over an address the user did not choose is not a cosmetic complaint on a flow whose whole promise is that no such address exists.

### Phase 15: the credentials came back, and the label stopped needing a hack

- **Sketched:** redo phase 14's testing against working provider credentials, plus anything redoing it turns up.
- **Shipped:** the first genuinely stamped transaction on the test host, made deliberately from a **token** source since that is the only shape that files a second action under `tokenId: null`: 30 USDT on Ethereum to the account's own Litecoin wallet, private route, through to the success scene. It confirms three things the previous phase could only argue: the stamp lands, the details title reads "Stealth Swap & Send", and the spend-target row reads "Exchange Deposit Address" over Houdini's real deposit address. The parentheses around the amount-row state words also moved to the caller, having taken the title's colour rather than the word's, so `Recipient gets (Estimated)` had rendered in three colours. `EdgeRow` had been writing the brackets itself around whatever node it was handed, which necessarily put them outside the caller's colour component; the row now contributes only the separating space.
- **Diverged:** phase 14 shipped its label fix with a hack-forced screenshot, on the reading that no transaction in the test account carried a `swapType` because the provider was unavailable. That reading was wrong. `HOUDINI_INIT` was present in `env.json` and set to `false`, so `corePlugins` never registered the plugin and `fetchSwapQuotes` queried zero of them, which surfaced as `reduce of empty array with no initial value` from `pickBestError`. A missing credential and a disabled plugin are the same symptom through that code path. What is still not covered on device is the parent fee row's suppression, whose unit tests and unconditional code path are the standing evidence.

### Phase 16: the amount entry opens on fiat

- **Sketched:** the amount entry defaults to fiat instead of crypto.
- **Shipped:** `forceField="fiat"` on both rows, and the maestro suite's defaults restated in fiat.
- **Diverged:** nothing. The one-word change in two places is the whole of it, and the interesting part is that the scene had been the app's only dissenter. The Exchange scene forces fiat on both of its inputs and the plain send seeds its remembered side to fiat, so opening on crypto was this branch's own invention rather than a house convention it had inherited. The reason to prefer fiat here is stronger than consistency: the provider's floors are quoted in USD, and the two sides of a cross-asset send have no crypto unit in common, so fiat is the only denomination in which both rows and both floors can be read against each other. The suite's stealth flows had used source-asset default amounts picked to straddle the 10 and 25 USD floors, with a README caveat warning that a price move would quietly push them onto the wrong side; the defaults are now 30 and 15 USD, which sit where they are meant to sit at any price.

### Phase 17: the branch made reviewable

- **Sketched:** the commit history reads as a straight-line progression rather than the path development took, and this document matches the current standards and the current code.
- **Shipped:** 63 gui commits rebuilt as 15, 7 exchange-plugin commits as 2, and the core's CHANGELOG moved out of all three of its commits into the last. Each commit is independently lint-clean, each string lands in the commit that uses it, and each file leaves the legacy lint exclusions in the commit that brings it onto the strict ruleset. The tree matches the pre-rewrite branch exactly apart from this document, the CHANGELOG, and three blank lines in the lint config. This document lost the commissioning narration from its phase entries, gained [Section 12](#12-glossary), and had every count and code block re-checked against the branch.
- **Also shipped:** a deep review pass over all three PRs plus the reviewer bots that ran on each push, whose confirmed findings are fixed here. Grouped by what they were:

  | Defect | Fix |
  |---|---|
  | Three published address patterns matched addresses of other chains: eCash spelled its prefix-less form as `[0-9A-Za-z]{42}`, exactly an `0x` [EVM](#evm) address, and Solana's floor of 32 base58 characters reached into the 33-34 band the Bitcoin-family legacy forms occupy | Both narrowed to the encodings those chains actually use, joining the Cardano and PIVX corrections |
  | A scanned code's chain was read from its scheme alone, so `ethereum:…@137` paid Ethereum: every EVM network writes `ethereum:` and only the [EIP-681](#eip-681) chain id names the network | The parser reports the chain id, the detector reads it before the scheme, and a chain id nothing serves resolves to nothing rather than falling back |
  | An EIP-681 token-transfer code (`ethereum:<token>@1/transfer?address=<payee>`) put the token CONTRACT where the payout address is read | Function-call codes yield no address candidate, so they are refused rather than paying a contract |
  | A scanned destination memo was dropped on both entry paths, so a tag-required exchange deposit was paid with nothing to credit it by | The parser reads `dt`/`memo`/`tag`/`message`, both paths carry it to the Destination Tag row, and only on chains that need one |
  | The quote outlived terms it was priced against: a replaced recipient address, and an edited destination tag | Both retire it, through one `changeDestinationTag` writer for the tag |
  | A slide arriving after the quote was retired mid-check left the slider latched on its spinner | That path hands the slider back |
  | "Recipient receives" named the source token while the quote asked for `toTokenId: null`, so a token sender was told the recipient receives the token while the order paid out native | The row names the chain's native asset whenever no recipient asset is picked |
  | Switching the source wallet cleared a still-valid same-asset recipient | The reset is scoped to what the new wallet cannot pay |
  | In the core, a fresh `CurrencyConfig` was bridged into every swap-to-address quote and never closed | The account's own long-lived config is used |
  | In the plugin, the token query sent Edge's checksummed contract while matching lowercased, and `floatToDecimalString` still returned exponential notation at or above 1e21 | The query sends the form it matches on, and the expansion is done by hand above that threshold |

- **Diverged:** the counts were the divergence. The chain table had shrunk from 38 chains to 34 and from 6 memo-required chains to 5 when the four unserved chains were dropped, the test suite had grown past what the testing section claimed, and two code blocks (the activation predicate and `makeStealthSwapRequestOptions`) were quoting superseded code that the surrounding prose already described correctly. The rebase onto the current core master also carried the old branch's CHANGELOG wholesale, deleting two already-released sections; the tree comparison that checked the rewrite could not see it, because it compared against the pre-rewrite branch rather than against master.

### Upstream, on Houdini's side

Not our work, tracked so it is not rediscovered:

- [ ] **Exact-out fixed-rate min-max bug.** Houdini acknowledged it and has developers on it. Re-verify exact-out min-max behavior after they ship. Do **not** build a workaround in this scope: the [fixed-to fallback](#availability-fallbacks) already degrades gracefully, and a workaround would have to be unpicked.
- [ ] **Private routes on fixed-rate quotes.** Until these exist, a privacy request priced by the receive side cannot be served, which is why the fallback re-prices from the send side. Worth re-checking whenever their routing changes.
- [ ] **Rate-limit headers, and which tier these credentials are on.** Free tier is ruled out behaviorally (six quote calls in 27 seconds drew no 429 against a 5/min free limit), but the API returns no `x-ratelimit-*` or `retry-after` header on success, so "pro" cannot be read off a response. At 500 quote requests a minute the app's per-user traffic is irrelevant; at 5 it is not. Worth both confirming the tier and asking them to expose the headers so a client can self-pace instead of guessing.
- [ ] **Deposit addresses that the source chain rejects.** A PIVX order returns a deposit address starting `EXMD…`, which Edge's PIVX plugin refuses with "unable to convert address to script pubkey", so the send fails at spend time with an opaque wallet error. Reproduced twice, on separate rounds. Until they fix it, the plugin could validate `order.depositAddress` against the source chain's own rules and throw a provider-named error instead; see the deferred-work table.

### Deferred work

| Item | Disposition | Reason |
|---|---|---|
| Token destinations | Reversed, now shipped | Houdini's token catalogue is served by the info server and matched by contract address. See [Destination assets are route-derived](#destination-assets-are-route-derived). |
| Token detection from a pasted address | Deferred | An address has one format for every asset on its chain, so it cannot name a token. A token payout is picked by hand. |
| Max button in swap-send mode | Deferred | A max carried in from the plain send is quoted as one. See [Linked amounts](#linked-amounts). |
| Dynamic chain metadata from the API | Deferred | Requires chain metadata through the swap plugin surface; the snapshot is dated in the module. Constrained further by the no-probing rule: a refresh would have to be a single cold fetch, never a loop. |
| `SwapDetailsCard` on a stealth send's tx detail | Reversed, now shipped | The card did not need a payout wallet, only the payout asset's currency config, which the saved action already carries. See [Transaction identity](#transaction-identity). |
| PIN spending limits on stealth sends | Reversed, now shipped | The original reasoning compared this to a swap. It is a send. See [Gate swap-send behind the PIN spending limit](#gate-swap-send-behind-the-pin-spending-limit). |
| [EIP-681](#eip-681) `value=` (wei) amounts | Deferred | Address is accepted, amount ignored; no reported user impact yet. |
| Validate provider deposit addresses against the source chain | Deferred | A PIVX order returns an address the PIVX plugin cannot spend to, and it surfaces as an opaque wallet error rather than a provider problem. A check after `asHoudiniOrder` would name the real cause; any chain the provider gets wrong fails the same way. |
| First-party Stealth Send article behind "Learn more" | Shipped | Both toggles open Edge's support article (`STEALTH_LEARN_MORE_URI`, `https://support.edge.app/articles/17606891`), replacing the gist that stood in for it. |
| Price impact when the destination asset has no fiat rate | Deferred | `calculateQuotePriceImpact` treats a to-side fiat value of zero as a total loss, so a send to an asset the account holds no rate for would show "(100.00%)" beside the exchange rate. Found by reading the code; two live quotes to unheld chains (Avalanche, HyperEVM) both had rates and showed about 2%. To fix separately if it turns up. |
| Whether the PIN spending limit should count fees | Decided: it does not | Settled against the pre-Houdini behavior rather than carried as a question. See [Match the pre-existing spending-limit arithmetic](#match-the-pre-existing-spending-limit-arithmetic). |

### Phase 18: one answer to what the recipient receives

- **Sketched:** the "Recipient receives" row and its picker disagree for a token source, and the picker has no search across 34 chains.
- **Shipped:** both surfaces read one `getRecipientAsset`, so the row can no longer name an asset the picker does not offer, and it follows the Stealth toggle rather than only the picked chain, so a plain USDT send stops claiming the recipient receives ETH. The source chain is listed once instead of twice. `RadioListModal` rows carry an optional value, which fixes selection for labels that are not unique and gives the row a stable `testID`; the picker's maestro subflow now names its chain by pluginId. The search box reuses the filtering `ListModal` already had.
- **Also shipped:** the slider reads the live quote through a ref rather than the value its render closed over. The PIN spending-limit check awaits, and a quote retired during that await left the closed-over binding pointing at an order the scene had already dropped, so the hand-back added in [Phase 17](#phase-17-the-branch-made-reviewable) could not see it.
- **Diverged:** the row fix from [Phase 17](#phase-17-the-branch-made-reviewable) was half a fix. Branching on whether a chain had been picked was right while a swap was active and wrong otherwise, so correcting the stealth case moved the same mislabel onto the plain send. The predicate was never "did the user pick something", it was "is this a swap".
- **Also diverged:** two rows for the source chain looked like a filter bug and were a modelling one. They encoded a real distinction, an implicit destination versus an adopted one, that no user could see and that only changed how a missing private route recovered. Removing the row removed the distinction rather than hiding it.

### Phase 19: the branch rebased, and read against the repo's own checklist

- **Sketched:** rebase all three branches onto their bases and review them, checking the Houdini plugin against `AGENTS.md`, `.cursor/BUGBOT.md`, `docs/API_REQUIREMENTS.md` and `docs/CREATING_AN_EXCHANGE_PLUGIN.md`, which upstream had filled out in the meantime.
- **Shipped:** six checklist items the plugin was missing. The max probe sets `skipChecks: true`, without which an EVM engine rejects a probe aimed at the user's own address and fails every max swap from an EVM wallet. The probe clamps instead of throwing `SwapAboveLimitError`, so an above-limit balance still makes a max swap once the fee is out. A `from` quote refuses a deposit amount above what the user requested. Rounding acquired a direction: minimums up, maximums and receive and deposit amounts down. The deposit memo is cleaned with `asOptionalBlank(asNumberString)`, so a numeric tag no longer takes the order down and a blank one no longer becomes an empty memo. The token-id cache expires after ten minutes. Alongside them: sorting and limit selection moved off JS floats onto `biggystring`, a cleaner failure logs the payload, and the 409 deposit-address-in-use fallthrough matches the envelope's `code` rather than searching the response text.
- **Also shipped:** the [synthetic destination wallet](#synthetic-destination-wallet) is released. It is bridgified per `fetchSwapQuotes` call and reached through `quote.request.toWallet`, so it now closes by reference count once the last quote carrying it is closed; before, every quote refresh left one in yaob's object table for the life of the account. The same reasoning was already written down one line away, for `currencyConfig`.
- **Also shipped:** the swap-send path delays its success navigation through `InteractionManager.runAfterInteractions`, matching the plain-send path beside it and the repo rule about navigating out of a completed gesture.
- **Diverged:** the rebase auto-merged a duplicate `testID` onto `SafeSlider`'s thumb. This branch had turned the hardcoded id into a prop that defaults to the same value, and upstream had independently added the hardcoded one; git merged both attributes onto the element and only `tsc` caught it. Rebasing 18 commits over 155 is where a semantic conflict hides behind a textual non-conflict.
- **Also shipped:** the maestro suite, which the rebase had broken. `walletListRow` ids were identical across a wallet's seven token rows, so a walk asking for "My Sonic" could land on any of them; token rows now carry their currency code. The picker modal reused those same ids over a scene whose rows repeat the names, so a tap resolved to the COVERED row and dismissed the sheet; picker rows are now `walletPickerRow.<name>`. And the Send scene is reached through Home -> Send -> "To Another Wallet/Exchange" rather than the Assets tab, whose wallet row no longer lands on the wallet's transaction list.
- **Held:** three findings from the core review were rejected with evidence rather than fixed. `payoutWalletId` becoming optional in the disk cleaners is correct, because the public type is genuinely optional now. `forceEnabled` reaching a provider the user switched off is the documented intent, and is set on the send scene alone. The synthetic wallet's id is deliberately stable rather than unique per request: nothing keys on it, and the GUI already treats a `synthetic://` id as naming no wallet.

### Phase 20: the swap under the send is stated out loud

- **Sketched:** a one-time warning modal on the send scene when Houdini is detected, a one-time modal on the dedicated swap scene in the pattern the other centralized providers already use, and a warning card at the bottom of the send scene for stealth, swap-and-send, or both.
- **Shipped:** all three, per [Saying that a swap is running](#saying-that-a-swap-is-running). The swap scene needed one table entry, since `SwapConfirmationScene` was already calling `swapVerifyTerms` and Houdini was the only routed provider with no `pluginData` row. The send scene got its own modal and its own disklet key. The card reads off `swapSendActive`, the same predicate the rest of the swap-send UI keys on.
- **Diverged:** the send scene cannot reuse the terms modal. `swapVerifyTerms` runs on `SwapConfirmationScene` alone, and a send-to-address quote never visits that scene, so a single acknowledgement would have covered the dedicated swap and silently skipped every stealth send. That is why the operator's two asks stayed two implementations rather than collapsing into one.
- **Also shipped:** the three PRs went back to draft. gui CI cannot pass against published `edge-core-js` 2.48.0, whose `SwapCurrencyError` dereferences `request.toWallet` unconditionally, which is the change core#730 carries.

### Phase 21: the lookup takes its query's answer

- **Sketched:** four plugin defects from a live probe of Houdini's catalogue: the native lookup failing on 15 of 38 mapped chains, seven mapped chains with no native, seven served chains missing from the table, and no private route for 11 chains when the receive side is priced.
- **Shipped:** the native lookup takes the row its `mainnet=true` query returns and contract tokens match on the address alone, so Bitcoin Cash and TON resolve. `monad` (`MON`) and `robinhood` (`Robinhood`) joined the chain table; the latter's plugin id needed the plugins branch rebased onto current master. Two offline tests pin the new row shapes, and the scripted catalogue answers `mainnet=true` the way the live one does. Robinhood Chain, Monad and TON also joined the gui's destination table (37 chains): the two EVM rows keyed by chain ids 4663 and 143, TON as a memo row, each with a detection test. Both Stealth toggles' "Learn more" opens the gist the task names as the placeholder, replacing Edge's support home. All three branches were rebased onto their bases' current heads; the gui rebase took develop's wallet-row test ids (`<prefix>.<name>.<code>`), so every stealth maestro flow now names a wallet together with its currency code.
- **Diverged:** the probe measured the June prototype branch, which predates this one's fixes for the empty-string address and the symbol filter. Replayed against this branch's own predicate, 33 of 38 mapped chains resolved and two of the five failures were defects. `celo`, `fantom` and `polkadot` stay mapped per [Let the token lookup decide what is served](#let-the-token-lookup-decide-what-is-served-and-cache-its-misses); `axelar`, `bobevm`, `coreum` and `osmosis` were already `null`, and five of the seven missing chains were already mapped. The receive-side question was already answered by the [fixed-to fallback](#availability-fallbacks). The gui rebase merged develop's `testID` and this branch's onto one `SearchFooter` input with no textual conflict; `tsc` caught the duplicate, and develop's id stands, with the maestro walk selecting the input through it.

### Phase 22: pasted destinations driven on device

- **Sketched:** drive pasted Bitcoin Cash, TON and Monad destinations in the send scene (a private BCH quote, a tagged TON send to a broadcast, a Monad send), capture the recipient picker listing TON and Monad, and make the stealth launch walk survive the "Verify your password" prompt.
- **Shipped:** `AddressModal`'s input carries `testID="addressModal"`. The Enter button on `AddressTile2` opens that modal, not `TextInputModal`, and its input rendered as `undefined.textInput`, so `stealth-enter-address.yaml` could not paste an address; the walk now targets `addressModal.textInput` and taps "Next". `stealth-launch.yaml` closes the password prompt through a new `stealth-dismiss-password-prompt.yaml`, once after the mount and again after the password card is swiped, because a swipe the card reads as a press opens the same prompt. The mount wait accepts either the tab bar or the prompt.
- **Also shipped:** the plugin takes a [dex](#dex) route for a plain send when no exchange route serves the pair, which is what makes a Monad destination reachable ([Let a plain send take a dex route](#let-a-plain-send-take-a-dex-route)). A dex order names `addressFrom` and answers with the call to sign rather than a deposit address, so the spend sends its value to the router with the calldata as a hex memo, and `dex/confirmTx` reports the txid after broadcast.
- **Diverged:** Monad is served by no exchange route at all. Every Houdini route into `MON` from the eleven sources checked is a dex route, and BCH answers `NO_DEX_ROUTES`, so the first drive stopped at "No enabled exchanges support ETH to MON" with Stealth on and off. Reaching the destination meant reversing this branch's own "dex routes never taken" rule rather than fixing a defect. With Monad adopted as the recipient, turning Stealth on also leaves it on beside a route error rather than degrading: that degrade applies only when the toggle is the only thing making the send a swap ([Availability fallbacks](#availability-fallbacks)).

### Phase 23: the review pass on the gui and plugin branches

- **Sketched:** run the full review path on the gui and exchange-plugin PRs (the core PR excluded) and fix what survives.
- **Shipped:** a reverse quote's deposit is bounded by the send amount its route quoted as well as by the route ceiling. A same-asset route is quoted only for a private request. The plugin reads a failed response body once for both its code and its message. In the gui, the Dash and Monero address patterns reject a literal pipe, the detected-network picker resolves rows by pluginId, the swap confirmation renders one `PoweredByCard`, and every commit subject fits in 50 characters.
- **Rejected:** seven findings, each with evidence. Two said the privacy demand goes unenforced, because installed core predates the field and other plugins ignore it; the field arrives with this core branch, and the only caller disables every other provider for the request. One said Stealth quotes never show price impact, but core puts the synthetic destination wallet on `quote.request`. The other four: a dex order failure aborting the quote (dex routes rank last, so no exchange route follows one), the export keeping the private title (the name-suppression rule in [Transaction identity](#transaction-identity)), a render-time guard that no caller can trip, and a shared show-once warning helper that would rewrite code this branch does not touch.

### Phase 24: the picker row names the payout its pick gives

- **Sketched:** a reviewer bot finding that the picker's first row mislabels a token payout, and a medium self-review of the gui branch.
- **Shipped:** the first row is labelled from Stealth alone, since picking it clears the adopted chain. A token source without Stealth is offered its own chain's native coin as a separate row, rows are deduplicated by key so a native source still lists its chain once, and re-picking the asset already shown changes nothing. From the self-review, the doc comment for `handleUnparsedAddress` moved onto that function from `adoptCrossChainDestination`, where it described the wrong contract.
- **Diverged:** [Phase 18](#phase-18-one-answer-to-what-the-recipient-receives) settled the row by asking "is this a swap" of the current state. That is the right question for the row under the picker and the wrong one for a picker row, which must answer it for the state its own pick produces. Removing the source-chain row there also removed a real choice for token sources, whose native payout on the same chain was reachable only by pasting an address.
- **Rejected:** one self-review finding, with evidence. It said a new address on a memo-required chain keeps a tag adopted for the previous one. The address tile offers its entry buttons only while it is empty, and emptying it runs the reset that clears the tag, so no path replaces an address with its tag still set.

### Phase 25: the kill switch reaches the send scene, and quotes are closed

- **Sketched:** five reviewer threads and two more from the bot's next pass, on the gui branch.
- **Shipped:** the send scene honors the info server's swap kill switch, so an asset withdrawn from swapping cannot be reached through a swap-send ([Provider availability versus exchange settings](#provider-availability-versus-exchange-settings)); proven on device with a local `disableAssets` entry for Tron USDT, which showed the Exchange scene's error in place of a quote, and again unmodified against the live info server, whose list names Zano as a swap source, so a Zano swap-send stops at the same error. Every swap quote the scene will not hold is now closed, so the core releases the synthetic destination wallet ([Section 8](#8-the-send-scene-ux-end-to-end)); [Phase 19](#phase-19-the-branch-rebased-and-read-against-the-repos-own-checklist) made that release reference-counted in the core, but nothing on the gui side ever closed a quote, so the count never reached zero. On device, re-quoting a MON to ETH swap-send from 12 to 11 USD replaced the held quote with a fresh expiry, and sliding the replacement reached the broadcast, so the held quote was not closed under the approval; the broadcast itself failed at Monad's broadcast endpoints, which fail a plain same-chain MON send the same way.
- **Rejected:** five findings, each with evidence. Two targeted code that arrived from develop after this branch's base. One said an unrecognized quote error loses the provider's message, but the fallback renders it verbatim and the slider re-arms. Two named the Learn-more link, which is the placeholder the task specifies and already a merge blocker until a first-party support article replaces it.


### Phase 26: a tag on a same-chain address, and the Myself coin

- **Sketched:** nine reviewer-bot threads on the gui branch.
- **Shipped:** a destination tag written into a same-chain URI reaches the Destination Tag row. The source wallet parses such an address itself, so the tag arrives as the parsed URI's `uniqueIdentifier` rather than through the cross-chain detector, and the quote builds its memo from the Destination Tag row alone; before, `ripple:<address>?dt=<tag>` pasted with Stealth on quoted a swap-send with no tag. Arming Stealth after a plain send already carries a memo on a tag-required chain seeds the row from that memo too. On device, both orders (Stealth on then the URI, and the URI then Stealth on) filled the Destination Tag row with `12345` from an XRP wallet. The "Myself" picker offers a token source its own chain's coin, and picking it adopts that payout, matching the recipient-asset picker from [Phase 24](#phase-24-the-picker-row-names-the-payout-its-pick-gives). On device, Myself from a Tron USDT wallet listed the account's TRX wallets, and picking one set the recipient row to Tron (TRX). `telos` left the chain table, per [Cross-chain address entry](#cross-chain-address-entry).
- **Diverged:** the Telos row was added by pluginId intersection, which assumed one pluginId names one network. Edge's `telos` is the EOSIO chain and the provider's is its EVM sibling; the live chain list gives chain id 40 and a `0x` address pattern for it.
- **Rejected:** six findings, each with evidence. Two targeted MAX and multi-recipient handling that arrived from develop after this branch's base. A swap-send cannot gain a second recipient: Add Another Address is hidden while `swapSendActive`, and the Stealth toggle, the recipient-asset picker and Myself all refuse while there are several targets. The PIN limit does see a receive-priced swap-send, because the quote writes its `fromNativeAmount` onto the spend target in the same update that arms the slider. The new modal `testID`s break no maestro flow; every `undefined.clearIcon` selector targets an input outside those three modals. The Learn-more gist is the placeholder the task names and already a merge blocker.

### Phase 27: the review that moved the seams

- **Sketched:** a human review across all three PRs. The send-scene UX and the plugin stayed; the requests moved three seams. The destination becomes a request type of its own, the transaction identity becomes a plugin-written action, and the chain URI parser becomes reachable without a wallet. It also found a correctness bug: a plain Swap & Send hid its recipient everywhere, against the identity table in [Transaction identity](#transaction-identity), because the details scene hid the payout address for every Houdini swap.
- **Shipped:** in the core, `EdgeSwapSendRequest` beside a wallet request whose `toWallet` is required again ([The request contract](#the-request-contract)); the synthetic wallet taking an `EdgeAddress` list; `EdgeTxActionSwapSend` with a `privacy` flag and no payout wallet ([The send action](#the-send-action)); and `EdgeCurrencyConfig.parseUri` plus `EdgeParsedUri.addressTypes` ([Chain URI parsing without a wallet](#chain-uri-parsing-without-a-wallet)). In the plugin, the `swapSend` action written for a synthetic destination, which `makeSwapPluginQuote` now accepts ([Naming the send](#naming-the-send)). In the gui, the flat send request; the post-approval stamp removed along with its fee-row stamp, its fee-row predicate, and the fail-closed fee-row rule, since the plugin's action is on both rows from the start; the transaction title read off `privacy` and the asset pair; the payout address hidden only when `privacy` is set, which fixes the plain Swap & Send finding; `requireDestinationWallet` removed with its call sites; `SwapConfirmationScene` carrying the request and options the quotes were fetched with, so the expiry re-quote reuses them verbatim; a Stealth Swap with no private route showing its error with the toggle left on, where it had turned the toggle off and re-quoted a transparent swap; the Learn-more link moved beside the plugin id; and the hand-written URI splitter reduced to a scheme and chain-id peek, with the picked chain's own `parseUri` supplying the address, the native amount and the memo ([Payment URI amounts](#payment-uri-amounts)).
- **Diverged:** the chain table's address patterns stopped deciding validity. They pick which chains to offer and nothing else, because the chain's own parser now checks the address, including checksums the patterns never could. The URI amount now arrives in the destination's native units, so the display-amount conversion the scene did is gone rather than moved.
- **Held:** two requests were kept as they were, each with a reason. The plugin keeps its synthetic-destination branch for the typed address lookup until a pasted address can carry a real label, which needs `addressTypes` written by a chain plugin first; the review asked for exactly that sequencing. The design doc stays in the branch's first commit rather than a commit of its own, because every revision of it folds into that commit by the repo convention this branch follows, so separating it once would not keep it separate.

### Phase 28: one parser result from both entry points

- **Sketched:** a review note on the core PR: `EdgeCurrencyConfig.parseUri` returned the plugin's raw result, while `EdgeCurrencyWallet.parseUri` passed the account's custom tokens to the parser and resolved `tokenId` from the deprecated `currencyCode`. A caller comparing `tokenId` saw `undefined` from one and a resolved id from the other.
- **Shipped:** `parseCurrencyUri` in the core's `custom-tokens.ts`, called by both methods ([Chain URI parsing without a wallet](#chain-uri-parsing-without-a-wallet)). The config method lost its `customTokens` parameter, since the account supplies them.
- **Diverged:** nothing in the gui changed. Its cross-chain reader already treated a non-null `tokenId` as "this URI names a token, refuse it"; that check now also catches a URI naming a token only by currency code.
- **Held:** the wallet method's behavior, which the shared helper reproduces line for line.

### Phase 29: the swap-send modal names the hold risk

- **Sketched:** a one-time notice on the send side covering KYC holds and stuck funds, a persistent notice on the scene, and a swap-side message with an option to disable the provider.
- **Shipped:** two more bullets on the swap-send modal ([Saying that a swap is running](#saying-that-a-swap-is-running)): a rare AML/KYC hold, and that a held or failed swap is resolved with the provider. The modal stays informative and never gates the quote.
- **Diverged:** the swap side needed no change. Houdini already has its row in the shared terms modal, whose Reject disables the provider like every other centralized exchange.
- **Held:** the warning card's text, which carries the swap and the wait and no KYC wording, and the send scene's independence from the swap-side setting.

### Phase 30: errors take the warning card's place

- **Sketched:** on the kill-switch frame (Zano disabled, send to an ETH address), the "Swap before send" card stacked above the "Exchange Error" card. Review note: show one card at a time, errors superseding the warning.
- **Shipped:** `showErrorCard` gates both swap warnings, and the fixed-to fallback card gates the generic one ([Saying that a swap is running](#saying-that-a-swap-is-running)).
- **Review:** the low self-review found that hiding the generic card behind the fallback card dropped the swap-and-delay notice while the send stayed armed. The fallback card's body now carries that text, keeping one card on screen.
- **Diverged:** nothing.
- **Held:** the pre-existing pending-transaction, Nym and scam cards, which keep their own conditions; they are not swap-send cards and behave as on `develop`.

### Phase 31: a failed approval locks the slider

- **Sketched:** a rejected `liveQuote.approve()` showed a swap error and re-armed the slider. `approve` may have broadcast the deposit before it threw, so a second slide could pay the order twice. Review note: apply the same lock as a plain send.
- **Shipped:** the swap-send branch of `handleSliderComplete` sets the broadcast lock before calling `approve`; failures show the "status unknown" card and keep the slider locked, and the quote effect and the wallet-switch reset leave that state alone ([The send scene UX, end to end](#8-the-send-scene-ux-end-to-end)).
- **Diverged:** the boundary sits before `approve` rather than after signing, because the plugin hides its sign and broadcast steps from the scene.
- **Held:** a pending-funds refusal still re-arms, matching the plain path.

### Phase 32: the provider icon follows the theme

- **Sketched:** the Houdini mark is one light color on a transparent background, so it vanished on a light theme. Review note: use the light-theme icon now on the CDN.
- **Shipped:** `getSwapPluginIconUri` sends providers on a one-entry allowlist through `getThemedIconUri`, which asks the CDN for `icon-light.png` on a light theme.
- **Diverged:** nothing.
- **Held:** every other provider keeps the plain `icon.png` path, because the CDN has no light variant for them and the request would fail. Transaction rows were left without a logo until phase 34.

### Phase 33: the Learn-more placeholder ships

- **Sketched:** the spec has "Learn more" open a gist as a placeholder, final URL to be decided. Earlier phases called replacing it a merge blocker, and a security review of the rebased branch raised the gist again.
- **Shipped:** the comment on `STEALTH_LEARN_MORE_URI` now says what the spec says: a placeholder to replace once the first-party article is published. No behavior changed.
- **Diverged:** the merge-blocker wording from phase 25 is withdrawn. It was this branch's own caution, stricter than the spec, and the feature lands with the placeholder.
- **Held:** the link still opens in the system browser, outside the app, and the constant stays the single place to change it ([Deferred work](#deferred-work)).

### Phase 34: the provider logo reaches transaction rows

- **Sketched:** a Houdini swap or send showed no logo in the transaction list or on its details scene, where every other provider has one. Review note: this is not deferred work, fix it before the feature lands.
- **Shipped:** `getPluginIdIcon` answers both scenes with the image and a `fit` flag. A provider on the themed allowlist resolves through `getSwapPluginIconUri`, so it gets the same `icon.png` or `icon-light.png` the swap scenes load, with `fit` set: the row and the details tile draw it whole, with no circular mask. Every other provider keeps its one static image from `pluginIdIcons`, drawn for the circle and cropped to it as before. That map is now private to its module so no caller can read it without a theme.
- **Diverged:** the first cut returned only the image and let both scenes crop it to the thumbnail circle like every other provider. The Houdini logo is the mark above a wordmark that runs edge to edge, so the circle cut the wordmark down to a fragment. Seen on the simulator, then changed to fit the logo, which is how the swap scenes already draw it.
- **Held:** a contact or merchant-name match still outranks the provider logo, as it does for every provider. No `MERCHANT_CONTACTS` entry was added: that map holds one static image per name, which cannot follow the theme. On a transaction row the direction arrow still overlaps the logo's lower right corner, as it does on every thumbnail. A mark-only image drawn for the circle would remove both the flag and the overlap; it needs a new asset on the content server, which is outside this change.

### Phase 35: the recipient comes back to the details scene

- **Sketched:** stop masking the payout address on a private send, and give every swap-send a row that names who was paid.
- **Shipped:** a "Recipient Address" row above "Exchange Deposit Address" on every `swapSend` action, holding the action's `payoutAddress`. `SwapDetailsCard` lost its `hidePayoutAddress` prop and the "Hidden for privacy" string went with it, so the Exchange Details text and the support email print the address for a private send as they do for any other swap. [Transaction identity](#transaction-identity) describes the result and [Show the recipient on the device](#show-the-recipient-on-the-device) argues it.
- **Diverged:** nothing in the mechanism. The decision it replaces had already written down the evidence against itself: the boundary is the on-chain link, and reading the device implies holding the keys. It then hid the address from the one reader that evidence says is the owner.
- **Held:** the list title and the name rules. A private send still titles as "Stealth Send" or "Stealth Swap & Send", a stored name still does not override that, and the broadcast path still skips the `payeeName` write. The parent network-fee row gets no recipient row. No log or analytics call carries the address; the row's copy button writes to the clipboard and nothing else.

### Phase 36: a declined address says why, and an own-network address switches back

- **Sketched:** an address the send scene could not use got one generic invalid-address toast whatever the cause, and with another network picked under "Recipient receives" an address on the wallet's own network was refused the same way.
- **Shipped:** `onUnparsedAddress` resolves `boolean | string`. `describeAddressRejection` writes the reason and the tile shows it in a toast. An own-network address sets the recipient back to the source asset through `adoptOwnNetworkDestination`, and the scene shows "Recipient network changed to Bitcoin." The same toast follows the adoption of a lone matching network.
- **Diverged:** the first cut showed the reason in an error dropdown that stayed up until dismissed, and declined an own-network address with a fourth reason telling the user to change the recipient asset. The dropdown lives in the Airship layer above navigation, so it needed code to retract it when the recipient changed by a path that skipped the tile and when the scene lost focus. The fourth reason asked the user to do by hand a step the scene can do. The toast removed the lifetime code, the switch removed the fourth reason, and the unrecognized reason kept only the clause that names the app.
- **Diverged, in review:** the switch first ran only when no other network matched the text, or the wallet's own chain was the only match. An address format shared with other networks then never switched back: it opened the picker or adopted the lone other match. The wallet's own parser now reads first whenever another network is picked. The switch also skipped the tile's self-send check, which moved into `isOwnEvmAddress` for both callers. And a payment code read by the sending wallet in the token being sent was priced as the coin payout, on the switch and on any token send paying out its chain's coin; `isTokenAmount` keeps that amount on the send side. That rule then misread one code: an EIP-681 coin payment names no asset, so the wallet reported its wei `value` as the token being sent, and the switch adopted it as a plain token send for that integer. `withStatedAsset` corrects the parse to the chain's coin, the switch leaves the code to detection, and the payout is the coin for the amount asked. A mistyped address on the wallet's own network also got the wrong reason on a send that can become a swap: the own-format check ran only for a send that cannot, and detection leaves a coin source's own network out, so a bad Bitcoin address read as matching no network and a bad-checksum `0x` address on an Ether send opened the picker. Each detected network's parser now has to accept the text before the scene offers or adopts it, and text none accepts is invalid on the network whose format it fits. On an EVM network the swap provider does not serve, such as Celo or Fantom, detection offers only other EVM networks, so a bad-checksum `0x` still matched no network; when every detected network is EVM, the reason now names the wallet's own.
- **Held:** a network the user chose by name, in the network picker or through "Myself", is not announced. With Stealth on, the switch runs the toggle's own checks first and declines with the toggle's message when the send cannot pay the wallet's network privately, even when another network shares the address format. The toast keeps the default duration.

### Phase 37: the scam warning stops stacking, and Stealth copy drops "private"

- **Sketched:** with a network picked under "Recipient receives" and no address yet, the "Scam Warning" card stacked above the "Swap before send" card. Review note: no two warning cards at once. A second note: the Stealth card and the Stealth routing messages cannot say "private".
- **Shipped:** `renderScamWarning` returns nothing on a swap-send or under an error card ([Saying that a swap is running](#saying-that-a-swap-is-running)). The Stealth card is titled "Stealth swap before send" and says "an obfuscated route". The four routing messages the Stealth toggle shows say "Stealth routing", and the minimum-amount message ends at "Enter a larger amount."
- **Diverged:** a first cut in this round also cut the scam card down to a two-line note and bulleted the swap cards. That work moved to its own change.
- **Held:** the scam card keeps its text and its card style, and still goes once an address is entered. The pending-transaction and Nym cards keep their own conditions.

### Phase 38: Stealth Swap stops honoring the provider switch

- **Sketched:** the Exchange scene honored the Houdini switch in Exchange Settings while the send scene ignored it, so a Stealth Swap with the provider switched off got no quote. The Exchange scene should ignore the switch for a Stealth Swap as the send scene does, the kill switches should keep binding, and a declined terms modal should cancel that swap without prompting in a loop.
- **Shipped:** `makeStealthSwapRequestOptions` force-enables Houdini for every caller, and the `ignoreProviderSetting` flag that only the send scene passed is gone ([Provider availability versus exchange settings](#provider-availability-versus-exchange-settings)). A terms decline on a Stealth Swap saves nothing, turns the Stealth toggle off, and returns to the create scene ([Saying that a swap is running](#saying-that-a-swap-is-running)). New tests run both switch states through the core's own quote selection.
- **Diverged:** the first cut of the decline backed out and left the Stealth toggle on, one tap from the same modal. The shipped decline turns the toggle off and still writes nothing to the provider's switch, and the modal returns on each later Stealth attempt until it is accepted. On the simulator that decline also came back to an empty create scene, because the navigate carried no params; it now passes the pair.
- **Held:** a swap with Stealth off honors the switch as before, and its decline still switches the provider off and re-quotes. The "no exchanges available" notice the create scene shows on focus when every provider is off is unchanged.
### Phase 39: token destinations

- **Sketched:** a swap-send or Stealth Send pays out a token (TRX to USDT on Tron, SOL to USDC on Solana, USDT to USDT), and the pickers show only the tokens Houdini serves. The list comes from the info server; the core and the Houdini plugin stay as they are.
- **Shipped:** edge-info-server fetches Houdini's token catalogue hourly and serves it in the rollup as `houdiniTokens`. The gui matches it to `allTokens` by contract address, tracks the destination as an asset (`pickedRecipientAsset`) instead of a chain, and sends the real `toTokenId`. Both recipient pickers and the Exchange scene's Stealth Swap pickers list each chain's coin followed by its served tokens, with the info server's banned destinations removed ([Destination assets are route-derived](#destination-assets-are-route-derived), [What the recipient receives](#what-the-recipient-receives)). The "Recipient receives" picker moved to its own modal with a two-line row, asset name over network, for coins and tokens alike. The plugin needed no change: a recorded TRX to USDT on Tron order to a pasted address joined its acceptance tests.
- **Diverged:** the picker was sketched with a token's network as subtext on the shared radio list. It shipped as its own two-line row on every line, so "Optimism" with code ETH became "Ethereum" over "Optimism Network", and the shared list is untouched. A token source with Stealth on and no destination picked used to pay out the chain's coin, because no token could be a destination. It is now a same-asset private send of the token, and the chain's coin is an explicit row. Review note: the send scene's exchange rate row listed the provider's name under the rate. The name is gone from that row, which shows the rate and the price impact; the swap-send modal still names the provider. `getHoudiniChain` lost its `tokenId` parameter, which had been the single gate on token destinations; it describes the chain, and `getHoudiniAssetSupport` answers for one asset. A payment URI amount the sending wallet parsed is not reused as the receive amount for a different destination asset, since it is in the source asset's units. A source-wallet switch used to keep the recipient address whenever the destination was on the source chain, which was the same asset while only coins could be destinations. It now clears the address for any picked payout that differs from the source asset, a same-chain token included: the switch drops the pick, and a kept address would be paid the source asset.
- **Rejected:** two review findings on the gui, each with evidence. One said a same-chain swap-send should keep a payment URI's amount. The sending wallet parses a same-chain address with the source asset's currency code, so that amount is in the source asset's units and cannot be the receive amount of a different asset; the user types the amount instead. The other said a rollup without `houdiniTokens` should keep the previous list. The server leaves the field out only before its first complete fetch, when an empty list is the correct reading.
- **Held:** a pasted address still picks a chain and defaults to its coin; nothing detects a token from an address. `HOUDINI_CHAINS` stays the source for address patterns, memo flags and EVM chain ids. The quote-time ban check stays behind the picker filter. Before the rollup loads, the pickers offer chain coins alone.

### Phase 40: the provider's own data, keyed by Edge ids

- **Sketched:** a review asked the server to serve Houdini's chain and asset data keyed by Edge `pluginId` and `tokenId`, so the app reads it as is instead of matching contract addresses, and to settle four open points: where the EVM chain ids and URI schemes live, what the app does before the data arrives, how an unusable address pattern is handled, and tests for the recipient transitions.
- **Shipped:** edge-info-server serves `houdiniAssets` in place of `houdiniTokens`: per chain, the memo flag, the address pattern, the coin's `hasSelfPrivate` and each token's, keyed by Edge ids. The gui's `HOUDINI_CHAINS` table and its contract-address matching are gone; `asHoudiniChains` builds `state.ui.houdiniChains` from the field, and `EDGE_CHAIN_DATA` keeps only the EVM chain ids, seven replacement address patterns and the six memo chains. A URI scheme names a chain by its pluginId alone. The pick-keeps-recipient, wallet-switch and quote-request decisions moved into `pickKeepsRecipient`, `getWalletSwitchReset` and `makeSwapSendRequest`, each with unit tests. A "Myself" pick of the source asset now clears a picked token payout.
- **Diverged:** the app ships no fallback copy. With no served chains the send scene's swap UI and the Exchange scene's Stealth toggle stay hidden, so a token source can no longer fall back to its chain's coin while the server has no Houdini key.
- **Held:** a pasted address still adopts the chain's coin, so a chain served only for tokens (Celo, Fantom) is never detected from an address. The quote-time ban check stays behind the picker filter, and the Exchange scene now applies the Houdini bans to the source side too.
- **Reversed:** the [Phase 39](#phase-39-token-destinations) rejection of keeping the previous list. A rollup without the field is not only the server's state before its first fetch: an app that loaded the list and then reads a rollup without it (a server deploy that lost the partner key, or an older server) dropped every chain mid-session, which ended an armed swap-send and left the entered address on a plain send of the source asset. A loaded list now stays until a non-empty one replaces it.
- **Rejected:** one review finding, with evidence. It said Houdini's Telos is offered as Edge's `telos` wallet, which is a different chain. The served keys are Edge pluginIds, and the info server's chain table leaves `telos` out because Houdini's Telos is the EVM chain, so the app never receives that key.
- **Also shipped:** a security review found that trusting the served memo flag removed the floor the old table gave the six tag chains: a served `false` for XRP would hide the Destination Tag row, drop a tag the payment URI carried, and quote with no memo. `EDGE_CHAIN_DATA` now pins those six on, with a test that a served `false` keeps the row.
- **Also shipped:** a destination ban no longer lapses for an asset the account cannot describe (a plugin it lacks, or a token missing from `allTokens`). The ban message used the asset's description as its value, so an undefined description read as "not banned" and the quote went ahead; the message now names such an asset by its ids.
- **Also shipped:** a "Myself" token pick reads the token's own receive address rather than the chain coin's. Picking the source asset after a cross-asset destination enters the address from the scene as a plain send: the tile's handlers still belonged to the render that showed the old destination, so they parsed the address on that chain and routed it as a swap. That re-entry also kept the address's own empty amount, which cleared the amount the user had entered; the entered amount now stays.
- **Also shipped:** a memo moves with the send's mode both ways (`getMemoCarry`). Arming a swap-send on a tag chain already moved a plain memo into the Destination Tag row; leaving one now moves the tag back into the plain memo. Before, picking the source asset back on the same chain with Stealth off kept the address, hid the tag row, and sent with no memo.
- **Also shipped:** a source-wallet switch that ends a swap-send on a tag chain keeps the tag. The switch reset cleared the Destination Tag row before the mode change could move it into the plain memo, so the next plain send went out with no memo; the tag now moves first (`getWalletSwitchMemoCarry`). The "Myself" pick decisions moved out of the scene into `getSelfTransferPick`, `keepEnteredAmount` and `isReceiveSideGuaranteed` so each is unit-tested, and the Exchange scene's Stealth bans gained scene tests.
- **Also shipped:** the Solana pattern requires both letter cases. A 42-character `bc1` or prefix-less [cashaddr](#cashaddr) is single-case bech32, and about one in twelve uses only base58 characters, so the length-only pattern offered Solana beside Bitcoin for those pastes. A real Solana key lacks both cases about once in four billion.

### Phase 41: rebased onto the own-network switch

- **Sketched:** review asked this change to be reconciled with the own-network switch ([Phase 36](#phase-36-a-declined-address-says-why-and-an-own-network-address-switches-back)), which landed first, on three points: the recipient handler, the detection path that rejected an unserved chain through the old table, and the Stealth check that assumed a token source pays out its chain's coin.
- **Shipped:** the recipient handler keeps the switch and tracks the destination as an asset: an own-network address clears the picked payout (`pickedRecipientAsset`) and applies the whole parse. Detection and the own-format check read `state.ui.houdiniChains` through `getHoudiniChain`, so a chain the list does not serve is skipped there as it is everywhere else. `getOwnNetworkBlock` takes the source asset alone and reads that asset's own `hasSelfPrivate` flag, token or coin, and the session's probe for the pair is keyed by the source asset on both sides.
- **Diverged:** the switch's `isTokenAmount` became `getUriAmountSide`, which places a same-chain amount by the asset the parse states rather than by whether it names a token. The token-to-coin case keeps its send side. A coin sent to a token on its own chain, which the switch never saw because its payouts were coins alone, now keeps the amount on the send side too; under the old rule it would have guaranteed the token payout with an amount in wei.

### Phase 42: a coin amount stays off a token send

- **Sketched:** `withStatedAsset` restates a coin `value` code as the chain's coin, but the plain and same-asset branch of `handleChangeAddress` in `SendScene2.tsx` still copied the parse's amount into the spend target. On a token send, a wei amount then sized the token spend.
- **Shipped:** that branch keeps the amount only when the parse names no asset or names the asset being sent, and leaves it empty otherwise. A Stealth-on scene test in `SendScene2.recipientNetwork.ui.test.tsx` scans a coin code on a same-asset USDT send and expects 0 USDT, not 2000000000 USDT.
- **Diverged:** a plain token send no longer copies such an amount as written, which is what `develop` does.

### Phase 43: the Houdini list reloads when a rollup lands

- **Sketched:** review found that on a warm launch the refresher's mount run reads the rollup before the background keys fetch applies it, writes an empty list, and waits 10 minutes for the next run, so Stealth stays hidden that long.
- **Shipped:** `onInfoRollup` and `notifyInfoRollup` in `network.ts`, called by both paths that set the rollup, and a `Services` effect that runs `updateHoudiniChains` on each notification. A `keysStore` test covers the signed warm path.
- **Diverged:** nothing; the refresher still runs on its own schedule, and the existing rule that an empty rollup never replaces a loaded list covers a notification that carries no list.

### Phase 44: payout-token codes and a kept amount on adopt

- **Sketched:** review found two gaps. A token payout refused a payment code naming that same token, so a USDT invoice scanned for a USDT payout was rejected. And adopting a destination that carries no amount (a "Myself" pick on another network, or an address that adopts another network) cleared the amount already entered.
- **Shipped:** `parseCrossChainPayment` takes the payout's `tokenId`; a code naming it keeps its amount, any other token is refused, and a coin code keeps its address without its amount. `adoptDestination` in `SendScene2.tsx` re-enters the entered amount through `keepEnteredAmount` when the destination brings none, so it stays as the guaranteed send side. Covered by four `paymentUri.test.ts` cases and two scene cases in `SendScene2.recipientNetwork.ui.test.tsx`, both of which fail with the adopt change reverted.
- **Diverged:** detection still passes no payout token, so it adopts only a chain's coin; a token payout is picked first and the code read against it. The kept amount is not reachable by tapping: a sim drive on 2026-10-16 (a 0.0005 BTC code, then the clear icon, then "Myself" and an ETH wallet) adopted the ETH address and showed 0 BTC, because clearing the address had already zeroed the amount through `handleResetSendTransaction`. The adopt change stays as a guard on the handler, covered by the scene cases.
- **Diverged, in review:** the own-network switch (`adoptOwnNetworkDestination`) still applied a bare address's parse as is, so the plain branch wrote its empty amount over the entered one. It now goes through `keepEnteredAmount` like the other two paths, and a scene case (a 0.0015 BTC code, an Ethereum address, then a bare Bitcoin address) fails without it. No tap reaches it with an amount held, for the same reason as the adopt.

### Phase 45: a token invoice read on a real chain

- **Sketched:** drive phase 44's two fixes on the simulator.
- **Shipped:** the drive found that phase 44's payout-token fix never worked on a real chain. Asked for ETH, the Ethereum parser throws on a USDT `transfer` code instead of reporting USDT, and the unit fake had not modeled that. `parseAsPayout` asks with the payout token's code when the coin ask throws on a payment URI; a USDT invoice on a USDT payout now fills the address and the amount on the simulator. Four `paymentUri.test.ts` cases use a fake that throws the way the EVM parser does.
- **Diverged:** the kept amount was driven only with the send scene's address gate removed by hand, since no tap holds an amount before an address (phase 44). With it removed, 0.0002 BTC entered and then a "Myself" pick of an ETH wallet kept 0.0002 BTC and quoted about 0.0065 ETH.

### Phase 46: a token invoice on the wallet's own chain

- **Sketched:** review found phase 45's fix one case short. `parseAsPayout` sits behind `parseCrossChainAddress`, which the tile uses only for a payout on another chain. A token payout on the sending chain is read by the sending wallet with the source asset's code. An ETH-to-USDT send therefore still refused a USDT invoice, while a bare address worked.
- **Shipped:** `handleUnparsedAddress` asks the wallet again with the payout token's code when the payout is a token on the wallet's own chain and the text is a payment URI. An accepted code sets the payee and its amount as the guaranteed receive side, after the same own-address and address-warning checks the other entry paths run. A scene case with a fake that refuses a `transfer` code asked with the coin's code fails without the change.
- **Rejected:** installing `parseCrossChainAddress` for a same-chain token payout too. The tile then skips its name-service lookups and the wallet's own parse for every entry on that send, which a plain address on the sending chain still needs.

### Phase 47: rebased onto the remembered toggles

- **Sketched:** review asked for this change to be rebased onto `develop`, which had added the remembered Stealth toggles and dropped `makeStealthSwapRequestOptions`'s `ignoreProviderSetting` argument ([Phase 38](#phase-38-stealth-swap-stops-honoring-the-provider-switch)), plus scene tests for the payout entry paths phases 44 to 46 added.
- **Shipped:** the Send scene reseeds its toggle when the served list lands, so a saved choice read before the list loaded is not lost ([Remembered toggle settings](#remembered-toggle-settings)), and `flipStealth` carries the memo across modes through `carryMemoAcrossModes`, the helper the other mode changes use. The Exchange scene computes its Stealth state as the override or saved choice gated on the served list, and shows the toggle on the list alone. Four scene cases in `SendScene2.recipientNetwork.ui.test.tsx` cover the payout entry paths: a token code to the wallet's own address declined, a gateway token code kept out when its warning is declined, bare text never read as the payout token, and a token code on another chain read through that chain's parser. Each fails when its guard is removed. The type links now point at edge-core-js.
- **Held:** every behavior from phases 39 to 46; the only snapshot change is the "Bitcoin Network" subtitle row this change already added.

### Phase 39: one Stealth info line, and the support article

- **Sketched:** a copy audit by the provider found the Stealth Send and Stealth Swap info lines saying different things, two fixed-to strings reading awkwardly, and the AML/KYC bullet not saying what happens when the user declines to verify. "Learn more" should open the published support article.
- **Shipped:** both toggles show one line, "%1$s routing helps obfuscate the on-chain link between sender and receiver wallets.", with the provider's display name filled from `getStealthProviderName`, the same `swapConfig` lookup the swap-send modal uses. The fixed-to toast and fallback card now say "Your send amount is guaranteed instead", and the AML/KYC bullet ends "If you do not, the funds are returned to you." `STEALTH_LEARN_MORE_URI` points at the support article.
- **Held:** the claim stays at "helps obfuscate". The "Powered by" card placement and the estimated-quote strings are unchanged.

### Phase 48: the fixed-to fallback says it in a toast

- **Sketched:** review of the phase 39 copy found the fallback card saying what its toast had just said, and ending "Edit either amount to continue". Neither half of that line held. The pair is marked as having no receive-priced route before the card shows, and from then on "Recipient gets" only answers with the toast. Nothing kept the user from sending without an edit.
- **Shipped:** the fallback raises its toast and nothing else ([Availability fallbacks](#availability-fallbacks)). The `fixedToFallback` state, the card and its two strings are gone, and "Stealth swap before send" stays on screen through the fallback. "Recipient gets" reads as estimated, with a `~` before its amount. A scene case in `SendScene2.recipientNetwork.ui.test.tsx` refuses only the receive-priced quote and checks the toast, the steady swap card, and that no fallback card shows.
- **Shipped (operator review):** the "Recipient gets" edit icon dims once the pair has no receive-priced route. `EdgeRow` gained `rightButtonDeactivated`, which changes the icon color only: presses still reach `onPress`. The scene case also checks the dimmed icon and that a later tap raises the toast again without opening the editor.
- **Held:** the pre-emptive toast on a later "Recipient gets" tap, `markRouteCap('fixedTo')`, and the rate-seeded send amount.

### Phase 49: the scam card becomes a note

- **Sketched:** review note on Phase 37: cut the scam card down to a few lines of small text that name the recipient's network and say a transaction is irreversible, with no mention of a scam warning. Bullet the swap cards and give them the same two points.
- **Shipped:** `sendReminders` and `renderSendReminders` ([Saying that a swap is running](#saying-that-a-swap-is-running)). A plain send ends with the two-line note whether or not an address is entered. A swap-send shows one bulleted card that ends with the same two lines, in its plain and Stealth copies.
- **Diverged:** the note stays up after an address is entered. The card it replaces was hidden at that point, which left a plain send with an address and no reminder at all. A first cut put the irreversibility line first; review moved the network line ahead of it.
- **Diverged (review):** the note skips partner sends that fix and hide the recipient, the case where the old scam card never showed. The network line reads `destCurrencyInfo`, the scene's guarded lookup, instead of a second unguarded one. Tests cover the Stealth card's reminders, the error-card rule and the hidden recipient.
- **Held:** an error card stands alone. The pending-transaction and Nym cards keep their own conditions. The first-send and scan scam modals keep their "Scam Warning" title and text.

## 11. Decisions

### Let a plain send take a dex route

Houdini serves Monad through [dex](#dex) routes alone. A probe of every source the operator named (ETH, Base ETH, Sonic, TRX, Solana, Polygon as both its coin and its USDC, Avalanche, BSC, Arbitrum and Robinhood Chain, plus BCH, which answers `NO_DEX_ROUTES`) found no private or standard route at around 12 USD on 2026-09-11. The plugin dropped dex routes outright, so a Monad destination could be picked, addressed and priced, and then failed with the provider's own "no enabled exchanges" error.

A request that did not ask for privacy now takes one when no exchange route fits, ranked below private and standard, and only in the shape Edge can execute: a native coin on an [EVM](#evm) chain, priced on the send side, with no token approval to sign, and an on-chain call rather than one Houdini broadcasts itself. A Stealth send never takes one, because a dex route is a contract call the user's own wallet signs, which links both sides in public. That is the same reason a privacy request declines a standard route.

Rejected: leaving dex routes out. It keeps one rule for every route type, and it leaves Monad unreachable while the destination picker still offers it.

Reopen if the provider starts serving Monad over an exchange route, or if a token source has to reach one of these destinations, which needs the approval and signature flow this scope leaves out.

### Two acknowledgements rather than one

The send scene and the dedicated swap scene each get their own one-time modal, with their own persistence.

The alternative was to call `swapVerifyTerms` from the send scene too, so one `agreedToTerms` covered both. It loses on what the two modals are for. The terms modal is a provider consent gate: it names the provider, links its terms, privacy and know-your-customer pages, and disables the provider when a swap with Stealth off declines it. The send-scene modal answers a different question, which is why this send now takes two transactions and longer than the user expects, and it must not disable anything, because a user who dismisses it still wants to send. Folding them would have meant one of the two texts always being wrong for the scene it appeared on.

A second alternative was to show only the card and drop the send modal. The card is passive and lives beneath the amounts, so it can be scrolled past on the one send where the shape is genuinely new to the user. Reopen either if the two-modal sequence turns out to fire back to back for a user who reaches the swap scene and the send scene in the same session.

### Build the synthetic destination wallet in the core

Chosen: the core builds and bridgifies the destination wallet from an `EdgeSwapSendRequest`, a request type of its own beside `EdgeSwapRequest`.

Evidence: a GUI-built fake was implemented first in the prototype. Its function properties do not survive the [yaob](#yaob) wire format, so plugin method calls on it fail once the object crosses into the core.

Rejected: **GUI-built fake wallet** lost on the bridge finding above. **A new plugin-facing API** (`fetchSwapQuoteToAddress` or similar) lost because it forks every swap plugin's entry point to serve one provider; the synthetic wallet lets unmodified plugins participate. **Passing the address as a loose parameter alongside `toWallet`** lost because every plugin would need to know which of the two to trust. **An optional descriptor field on `EdgeSwapRequest`, with `toWallet` made optional**, shipped first and was replaced in [Phase 27](#phase-27-the-review-that-moved-the-seams): it made `toWallet` optional for every existing caller and left the exactly-one rule to a runtime check the type could state.

Reopen if: the bridge gains structured-object support that preserves methods, which would make a caller-built destination viable and remove the core dependency.

### Integrate into SendScene2 rather than a parallel scene

Chosen: the feature renders inside the existing send scene, gated by `swapSendAllowed`.

Evidence: the task's UI proposal A reads "SendScene2 becomes a send-to-address swap". The send scene has many entry points beyond the wallet Send button.

Rejected: **a feature-flagged parallel scene** (the prototype's approach, rerouting `TransactionListTop`) lost because it forks the send flow and leaves every other send entry point without the feature, and because two send scenes diverge in maintenance.

Reopen if: the gate predicate grows past what one boolean can express clearly, which would signal the two flows really are different scenes.

### Ask the user when the address format is ambiguous

Chosen: when several served chains match a bare address, show a modal listing them and let the user choose. Each row resolves to its chain's pluginId rather than its display name, so two chains sharing a name cannot collapse into one row.

Evidence: a bare `0x` address matches roughly 14 [EVM](#evm) chains in the shipped table; a 42-character bech32 Bitcoin address also matches eCash. There is no information in the address itself that resolves this.

Rejected: **pick the highest-priority match** lost because a wrong guess sends real funds to a chain the recipient does not control, which is unrecoverable. **Reject ambiguous addresses** lost because it would refuse the single most common case, an Ethereum address, which is the exact bug being fixed. **Infer from the source chain** lost because there is no correlation.

Reopen if: the provider exposes a chain-resolution endpoint, or Edge gains an address-book that already knows the recipient's chain.

### Correct the provider's address regexes rather than route around them

Chosen: replace the served Cardano, Dash, eCash, Hedera, Monero, PIVX and Solana patterns with Edge's own, kept in `EDGE_CHAIN_DATA` in `src/util/houdiniChains.ts`, and drop any other served pattern that does not compile or matches text that is no address.

Evidence: the published Cardano pattern ends in `|^[a-zA-z0-9]*|[0-9A-Za-z]{45,65}$`. The first alternative is unanchored and zero-length, so it matches every string including empty. An audit script over every entry found this was the only catch-all, and that PIVX writes `A-z`, a character class that also spans the six punctuation characters between the alphabet halves. Dash writes `[X|7]` and Monero `[a-zA-Z|\d]`; inside a character class `|` is a literal, so both accepted a pipe as an address character.

Rejected: **exclude Cardano from detection only** lost because it leaves the bug live on the shipped feature. Since [Phase 27](#phase-27-the-review-that-moved-the-seams) the pattern no longer decides validity (the picked chain's `parseUri` does), but a prefilter that matches every string still offers Cardano for every paste. **Wait for the provider to fix it** lost because detection is unusable in the meantime and the corrections are strictly narrowing.

Reopen if: the provider publishes corrected patterns, at which point the overrides go and the served patterns apply.

### Learn route availability from live failures, not probes or tables

Chosen: the scene marks a pair's missing capability when a real quote fails with `SwapCurrencyError`, keeps it in session state, and reflects it pre-emptively from then on.

Evidence: a 24-pair sweep on 2026-07-28 showed private-route availability differing by pair and changing between sessions (Litecoin lost its cross-asset private routes in two days while keeping same-asset ones), so no static table can be right for long. Probe quotes on pair selection were tried by hand against the API: a below-minimum probe amount returns HTTP 422 rather than the route list, so a nominal-amount probe misreports unsupported pairs, and a realistic-amount probe doubles quote traffic for every destination change.

Rejected: **a static availability table** goes stale the same way the chain table's regexes did. **Probe quotes on pair selection** per the 422 behavior above. **Persisting learned caps** was rejected because availability recovers, and a stale negative would hide a working route indefinitely.

Reopen if: the provider exposes a route-availability endpoint, which would make pre-emptive knowledge cheap and exact.

### Restrict stealth to the privacy provider per request, not per account

Chosen: `makeStealthSwapRequestOptions` disables every other provider for that one request and clears any saved preference.

Evidence: users have provider preferences that would otherwise win; the toggle is per-send, not a setting.

Rejected: **flipping account-level swap config** lost because it leaks a per-transaction choice into persistent state and would need reverting on every exit path. **Filtering the returned quotes** lost because it wastes every other provider's quote round-trip and can leave the user with nothing after a slow fan-out.

Reopen if: more than one privacy provider exists, at which point the helper takes a set rather than a hardcoded id.

### Send-to-any is Houdini-exclusive, toggle or no toggle

Chosen: every send-to-address quote applies `makeStealthSwapRequestOptions`, whether the Stealth toggle is on or off.

Evidence: operator direction, given as a phase 2 followup and reaffirmed after the phase 5 regression. Send-to-any exists as a privacy feature; fanning a destination address out to every enabled swap provider defeats that, whatever the toggle says.

Accepted cost: a pair Houdini cannot route hard-errors instead of finding another provider. That is the intended trade ("Houdini-only, period"), and the phase 5 availability UI exists to make the refusal legible rather than to escape it.

Rejected: **restricting only stealth sends** (the phase 1 shape, accidentally restored in phase 5) because it silently shops the user's destination to every provider the moment the toggle is off.

Reopen if: product decides plain cross-asset sends should be a general aggregator feature rather than part of the privacy surface. That is an operator call, not a code-archaeology call.

### Derive supported destinations from route metadata, never an asset list

Chosen: every surface that answers "can this asset be a destination" reads the provider's own data through `getHoudiniChain`, `getHoudiniAssetSupport` and `getHoudiniAssets`, all reading the info server's `houdiniAssets` list, keyed by Edge `pluginId` and `tokenId`.

Evidence: the same question is asked in five places (address detection, the recipient picker, quote gating, the "Myself" picker, the Exchange scene's Stealth Swap pickers). Houdini's catalogue held 2,171 tokens across three pages on 2026-10-09, so a token list compiled into the app is out of date whenever the provider adds or drops one, and nothing shows it until a user reports it.

Rejected: **a native-only check at each call site**, which is what the "Myself" picker effectively had. It reads as correct when written and silently diverges later. **Fetching the catalogue from each app** repeats three pages on every device against one partner key; one hourly fetch on the info server serves everyone.

Reopen if: a surface needs a destination rule the route metadata cannot express, at which point the metadata gains the field rather than the call site gaining a special case.

### Name the send flow on the swap action, not in metadata

Chosen: `EdgeTxActionSwapSend`, a `swapSend` action type in the core carrying `privacy`, written by the swap plugin with the transaction.

Evidence: the three flows are indistinguishable from the swap fields alone. They all carry `swapInfo`, `orderId`, `payoutAddress` and a from/to asset pair. Two facts separate them: the destination was a pasted address, and the route was private. The plugin holds both, since it sees the synthetic destination and the request's `privacy`, and it writes the action before broadcast, so the transaction and its parent fee row are saved with it.

Rejected: **a metadata-name or category convention**, which is a magic string a user edit can destroy and no type can enforce. **An optional `swapType` on `EdgeTxActionSwap`, stamped by the send scene after approval**, which shipped first and was replaced in [Phase 27](#phase-27-the-review-that-moved-the-seams). The stamp was a second write after a send that had already succeeded, so it could fail silently, and the parent fee row needed its own stamp and its own fail-closed display rule to cover that. It also left `payoutWalletId` naming a synthetic wallet no consumer could resolve. The dedicated action type has no payout wallet field, and every existing swap consumer that should read a send (the details card, the exchange category, the transaction title) was taught the new type once.

Reopen if: a second provider starts serving sends to addresses, which would test whether every plugin can be trusted to write the send shape.

### Show the recipient on the device

Chosen: a stealth send keeps `payoutAddress` on its saved action and shows it wherever the transaction's details render: a "Recipient Address" row, the Exchange Details text, and the support email body.

Evidence: the privacy boundary this feature defends is the on-chain link between source and destination. Neither storing the address locally nor drawing it on the owner's screen weakens that link, because device-level access to the transaction file already implies access to the keys. Against that, the address is the user's only record of who a send paid: the spend target is the provider's deposit address, so nothing else in the app names the payee of a private send. Support traces stuck orders by payout address too, and a support email that reads "Hidden for privacy" where the address belongs withholds the field they trace by.

Rejected: **hiding the address in every rendered surface while keeping it in storage**, which shipped first and was reversed in [Phase 35](#phase-35-the-recipient-comes-back-to-the-details-scene). It protected the address from the one person certain to know it already, and it rested on the same evidence as this entry. **Not storing the address**, which buys no privacy against any attacker who is not already inside the device, and costs every future support ticket. **Masking it behind a tap-to-reveal**, which treats a glance at an unlocked screen as the threat; the app's login and auto-logout already cover an unlocked device, and the transaction's amount and txid sit unmasked on the same scene.

Reopen if: the threat model grows to include an attacker with read access to wallet files but not keys, or screens shared with someone other than the wallet's owner.

### Gate swap-send behind the PIN spending limit

Chosen: the [PIN spending limit](#pin-spending-limit) applies to a swap-send exactly as it applies to a plain send. The limit is computed in one handler that both the makeSpend path and the swap-send path call, the check runs before either submit path, and the swap-send slider carries the same gate and the same prompt.

Evidence: this reverses the earlier "not doing" entry, which reasoned that swap-send should match the existing swap flow because it is built on a swap quote. That comparison was wrong at the level that matters. A wallet-to-wallet swap moves funds between two wallets the user already controls, so a PIN prompt buys nothing; a swap-send moves funds to an arbitrary external address and is the exact operation the limit exists to gate. Reasoning from the implementation (it uses a swap quote) instead of from the user-visible operation (it is a send) is what produced the hole. Three separate gates were missing as a result: the submit-path check, the flag computation, and the slider's prompt, each bypassed by a different early return.

Rejected: **matching the swap flow for consistency**, which is consistency with the wrong sibling. The plain-send path next to it in the same scene is the correct reference.

Reopen if: the swap flow itself gains send-to-address destinations, at which point it needs this gate too rather than the reverse.

### Share the swap error mapping instead of a catch-all card

Chosen: the send scene maps a failed quote through the same `processSwapQuoteError` the wallet-to-wallet swap flow uses, extracted to `src/util/swapErrorDisplay.ts`, and wraps the result in an `I18nError` so `ErrorCard` renders the specific title and body.

Evidence: `ErrorCard` renders anything that is not an `I18nError` as "Unexpected Error" with a canned "an unexpected error occurred, check your network connection" body and a Report Error button. Every swap-send failure took that path, so a user 0.1 TRX under the floor, a user on an unroutable pair, and a user with a genuine bug all saw the same card. The swap flow already had the mapping; the send scene simply was not using it. Verified on device: a 10 TRX send-to-address against a 10 USD provider floor now reads "Exchange Error / Houdini: Amount is too low, minimum is 10 USD".

Rejected: **a bespoke error map for the send scene**, which would drift from the swap flow's within a release, and **passing the raw error through**, which loses the localized limit formatting the swap flow already does.

Reopen if: the provider starts returning structured limit data on the error responses, which would let the plugin raise a typed `SwapBelowLimitError` for the 422 band instead of a plain message.

### Ask the request for privacy, do not infer it from the route

Chosen: `EdgeSwapRequest` carries an optional `privacy: 'required'`, and the Houdini plugin filters to private routes when it is set. A plain Swap & Send omits it and may take a standard route.

Evidence: Houdini returns both route types above 25 USD and standard only between 10 and 25. With a single filter there is no correct setting: private-only breaks every plain swap-send in the 10-to-25 band, and accepting standard hands a Stealth send a single-leg route it cannot detect. A quote carries no route type back to the caller, so the downgrade would be invisible. Making the caller state its requirement puts the decision where the intent lives, and the plugin's obligation becomes explicit: decline rather than substitute.

Rejected: **inferring privacy from whether the destination is same-asset**, which is wrong in both directions (a cross-asset stealth send needs privacy; a same-asset plain send does not exist). **A Houdini-specific `userSettings` flag**, which is account-wide where the requirement is per-request. **Reading the route type off the returned quote and re-requesting**, which spends two calls against a rate limit to answer what one flag settles.

Reopen if: a second privacy provider appears, which would probably promote `'required'` into a small enum (`'required' | 'preferred'`) so an aggregator could rank rather than filter.

### Validate the provider's stated minimums before hardcoding them

Chosen: the three floors were probed against the live v2 API, then written down as named constants with the provider's own guidance quoted beside them, and enforced client-side before any request.

Evidence: the numbers came from a feedback email, and an email is not a contract. The probe confirmed all three, which is the outcome that makes the constants trustworthy rather than the outcome that makes them interesting. Enforcing before the request also protects the rate limit, which the same feedback round identified as the thing that poisoned earlier availability readings.

Rejected: **trusting the stated figures unverified**, which would have shipped an untested assumption into a gate that blocks sends. **Discovering the floor from quote errors alone**, which spends a request to learn a constant and gets throttled for it. **Scattering the numbers at the call sites**, which is how the next reader ends up with two different answers for the private floor.

Reopen if: the floors move, or the provider exposes them per pair on the token or chain metadata, at which point they should be read rather than declared.

### Show the order details on a stealth transaction

Chosen: `SwapDetailsCard` renders for every swap-send, resolving the payout asset from the saved action when there is no payout wallet. A private send's card prints the same fields as any other, the payout address included.

Evidence: the reason for keeping `payoutAddress` in storage is that support must be able to trace a stuck order. That argument requires the order id, provider, amounts, and the address itself to be readable, so hiding them defeats the thing the storage rule was protecting. The card was in fact rendering nothing at all for every swap-send, private or not, because it bailed when the destination wallet lookup failed, and a synthetic payout wallet id never resolves.

Rejected: **hiding the whole card for stealth transactions**, which is the outcome the bug produced by accident and which no one wanted. **Keeping the source wallet as the fallback config**, which resolves the payout currency code against the wrong chain and was the reason `payoutTokenId` stayed unset.

Reopen if: order ids themselves become privacy-sensitive, which would argue for masking them in screenshots rather than removing them.

### Scope the exchange-provider setting to swaps with Stealth off

Chosen: every stealth request ignores the global Houdini enable flag, on the send scene and on the Exchange scene. A swap with Stealth off keeps honoring it.

Evidence: the setting lives in Exchange settings and reads as a list of providers the swap aggregator may use. A stealth request involves no aggregation, because turning Stealth on names the one provider. A user turning off a swap provider is not asking for private sends or Stealth Swap to disappear, and would have no way to connect the two if they did.

Rejected: **honoring the flag on every path**, which makes a send feature vanish with no explanation reachable from the send scene. **Honoring it on the Exchange scene alone**, which is what shipped first: the same toggle worked on one scene and returned no quote on the other. **A second, stealth-specific toggle**, which is a settings row asking users to understand our provider topology.

Reopen if: Houdini becomes one of several privacy providers, at which point the send path needs its own notion of which to use and the question changes shape.

### Turn Stealth off on a declined terms modal, not the provider

Chosen: declining the terms modal on a Stealth Swap saves nothing, turns the create scene's Stealth toggle off, and returns there.

Evidence: a stealth request force-enables Houdini, so the decline path every other swap takes (switch the provider off, re-quote) returns the same Houdini quote and reopens the modal in a loop. The provider switch is also the wrong thing to write, because it is the user's answer about swaps with Stealth off and the decline was about one Stealth Swap.

Rejected: **switching the provider off anyway**, which writes a setting the stealth request ignores and so stops nothing. **Saving the decline as `agreedToTerms: false`**, which the modal already reads as "ask", so it adds a write and changes no behavior. **Leaving Stealth on after backing out**, which puts the user one tap from the same modal with nothing on screen saying what to change.

Reopen if: a second privacy provider exists, at which point a decline could fall through to it instead of ending the swap.

### Match the pre-existing spending-limit arithmetic

Chosen: the PIN spending limit compares the sum of the spend targets against the limit and ignores the network fee, on the swap-send path exactly as on every plain send.

Evidence: `origin/develop` computes it this way for every send in the app. The limit is a setting about how much a user may move without re-authenticating, and users read the amount they typed as the amount they are moving. Making one path add a fee the user never entered would give the same setting two meanings depending on which screen they were on, and the disagreement would surface as an unexplained PIN prompt just under a round number.

Rejected: **adding the fee on the swap-send path only**, which is the version that creates the inconsistency. **Changing every path to include the fee**, which is a real product change to a security setting, affects flows this work does not touch, and would want its own task rather than riding in on a private-send feature.

Reopen if: the limit is deliberately redefined as total wallet outflow, in which case both paths change together.

### Let the token lookup decide what is served, and cache its misses

Chosen: the chain table stays a pure name map, and whether a chain is actually served is answered at runtime by `resolveTokenId`, which memoizes misses as well as hits.

Evidence: both routes already end in the same place. `checkWhitelistedMainnetCodes` throws `SwapCurrencyError` for an unmapped chain, and `resolveTokenId` finding no match throws the same error, so the provider declines correctly either way and the aggregator moves on. The only real difference was cost: the miss was never cached, so a chain the provider serves no native for spent a `GET /tokens` call on every quote against a rate-limited API. Caching the miss removes that, and it removes the reason to encode servedness in the table at all.

Rejected: **hardcoding `null` for `celo`, `fantom`, `polkadot` and `ton`**, which is what shipped first. It reads as a fix but it is a snapshot of a live fact, so it rots the day Houdini adds a native and nothing tells us. The claim recorded for it was also wrong: it said a mapped-but-unserved chain surfaced an error where a `null` would have declined, and both paths raise the same error. **Caching failed lookups too**, which is cheaper still and wrong: a 429 would mark a perfectly good chain dead for the session.

Reopen if: the provider exposes chain metadata through the swap plugin surface, which would let the name map itself stop being a snapshot.

### Retry only as long as the thing you are retrying survives

Chosen: a rate-limited call waits the window the provider asked for, unless the wait would land past the expiry of what it is sending, in which case it fails as a rate limit right away.

Evidence: the two halves only look contradictory. Our own exponential cap must never truncate the provider's `retryAfter`, because retrying inside the window just draws another 429 and burns the budget, which is what a 30s ceiling did to Houdini's roughly 60s exchange window. But a quote id lives about 60 seconds, so honoring that same window and then re-POSTing the same quote id hangs the user for a minute and fails as an expired quote, which blames the wrong thing. Passing the quote's own expiry into the fetch resolves both: a short window with time left still retries, a long one fails immediately with the accurate reason. `validUntil` arrives as Unix seconds inside a string, which `new Date` reads as an invalid date, so the parse reads the number first or the guard can never fire.

Rejected: **never retrying create-exchange**, which throws away the cases where the window is short and the quote has time left. **Capping the wait and retrying anyway**, which is the shipped-then-fixed version: it produces a wrong error message after a wasted wait.

Reopen if: the provider issues quote ids that outlive their pricing, or exposes a re-quote endpoint cheap enough to re-price inside the retry.

## 12. Glossary

### BIP-21

Bitcoin Improvement Proposal 21, the `bitcoin:<address>?amount=<x>` payment URI scheme that every Bitcoin-family QR encodes. Its `amount=` parameter is one of the two the URI splitter reads, and its `<scheme>:` prefix is what lets a scanned code name its own chain instead of leaving the app to guess from the address format. [Specification](https://github.com/bitcoin/bips/blob/master/bip-0021.mediawiki).

### cashaddr

Bitcoin Cash and eCash address encoding, whose canonical on-chain form keeps its `bitcoincash:` or `ecash:` prefix rather than dropping it the way a BIP-21 URI does. The prefix therefore cannot be stripped blindly, which is why the URI splitter returns the raw text as its first address candidate before it returns the stripped path. [Specification](https://reference.cash/protocol/blockchain/encoding/cashaddr).

### CORS

Cross-Origin Resource Sharing, the browser rule that attaches `Origin` and `Sec-Fetch-*` headers to a request and lets the server refuse it on that basis. Swap plugins run inside the core's WebView, so `io.fetch` looks like a browser to Houdini's server-to-server partner API, which answers 403; every call passes `corsBypass: 'always'` to route through the native fetch instead. [MDN](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CORS).

### DEX

Decentralized exchange, a swap venue that settles on chain through a contract rather than through a custodial order book. Houdini offers dex routes as a third route type below `private` and `standard`, with its own 5 USD floor; this feature never takes one, since a dex route cannot break the on-chain link the feature exists to break. See [Route selection](#route-selection) and [ethereum.org](https://ethereum.org/en/decentralized-exchanges/).

### EIP-681

Ethereum Improvement Proposal 681, the `ethereum:<address>@<chainId>?value=<wei>` payment URI scheme. Its `pay-` prefix and `@chainId` suffix are stripped to recover the bare address, and its `value=` parameter is deliberately ignored because it is denominated in wei rather than in display units. [Specification](https://eips.ethereum.org/EIPS/eip-681).

### EVM

Ethereum Virtual Machine, the execution environment Ethereum and the chains compatible with it share. Compatibility includes the 20-byte `0x` address format, so roughly fourteen chains in the chain table accept an identical-looking address and a bare `0x` string cannot name its own chain. That is the ambiguity the network picker exists for; see [Decision: ask the user when the address format is ambiguous](#ask-the-user-when-the-address-format-is-ambiguous). [Specification](https://ethereum.org/en/developers/docs/evm/).

### FIO

Foundation for Interwallet Operability, a protocol whose payment requests Edge can fulfil from the send scene. A FIO request pre-fills the send and takes over parts of its completion, so `swapSendAllowed` excludes it and those sends keep their existing behavior untouched. [Protocol documentation](https://dev.fio.net/).

### IBC

Inter-Blockchain Communication, the Cosmos-ecosystem transfer protocol. Houdini reports no `memoNeeded` flag and a permissive `^.*$` address validation for its IBC-family chains, so their payout semantics are not trustworthy enough to offer and the plugin maps them to `null`. See [Chain mapping](#chain-mapping) and the [protocol documentation](https://ibcprotocol.dev/).

### Maestro

The YAML-driven UI test runner that drives the simulator. This feature's flows, one per user-visible branch and composed from `stealth-*` subflows, live in the agent flow library (`~/.cursor/skills/build-and-test/maestro/`), not in this repo. [Documentation](https://docs.maestro.dev/).

### Memo

A short payload some chains require alongside a payment so the receiving exchange can credit the right account, called a destination tag on XRP. Five chains in the table need one, the send scene shows a tag row for them, and the value rides the send request's `toMemos` to the core and reaches the provider as `destinationTag` on order creation. See [The request contract](#the-request-contract) and the XRP Ledger's [destination tag documentation](https://xrpl.org/docs/concepts/transactions/source-and-destination-tags).

### PIN spending limit

An Edge account setting that re-prompts for the PIN once a single send exceeds a configured fiat amount. A swap-send moves funds to an arbitrary external address, so it is gated exactly like a plain send; see [Decision: gate swap-send behind the PIN spending limit](#gate-swap-send-behind-the-pin-spending-limit). The setting itself is [`src/reducers/SpendingLimitsReducer.ts`](https://github.com/EdgeApp/edge-react-gui/blob/develop/src/reducers/SpendingLimitsReducer.ts).

### Synthetic destination wallet

The core-built object that stands in for a destination the user does not own. It is backed by the real `EdgeCurrencyConfig`, so `currencyInfo` and `allTokens` are authentic, while its address accessors return the pasted addresses and its `getMemos` returns the request's memos. Swap plugins receive it as an ordinary `EdgeCurrencyWallet` and need no knowledge of addresses-instead-of-wallets. Defined in [The synthetic wallet](#the-synthetic-wallet), from [`src/core/swap/synthetic-wallet.ts`](https://github.com/EdgeApp/edge-core-js/blob/master/src/core/swap/synthetic-wallet.ts).

### UTXO

Unspent transaction output, the accounting model Bitcoin-family chains use, in which a transaction spends whole prior outputs and may pay several recipients at once. Multi-recipient sends therefore exist only on these chains, and they are gated against swap-send in both directions; see [Multi-recipient gating](#multi-recipient-gating) and the [Bitcoin developer guide](https://developer.bitcoin.org/devguide/transactions.html).

### yaob

Yet Another Object Bridge, the RPC layer that carries objects between the app's JavaScript context and the core's WebView. It transports data, not behavior: a plain object's function properties do not survive the wire format. That is why a GUI-built destination wallet fails once it crosses into the core, and why the synthetic wallet is built on the core side instead. [Package](https://github.com/swansontec/yaob).

## 13. References

- [Asana task 1216251688512498](https://app.asana.com/0/1215088146871429/1216251688512498)
- [edge-react-gui#6066](https://github.com/EdgeApp/edge-react-gui/pull/6066), [edge-core-js#730](https://github.com/EdgeApp/edge-core-js/pull/730), [edge-exchange-plugins#469](https://github.com/EdgeApp/edge-exchange-plugins/pull/469)
- Prototypes: [edge-react-gui#6054](https://github.com/EdgeApp/edge-react-gui/pull/6054), [edge-react-gui#6031](https://github.com/EdgeApp/edge-react-gui/pull/6031)
- Houdini v2 partner API, mainnet native-token snapshot dated 2026-07-30 in `src/util/houdiniChains.ts`

## 14. Post-implementation retrospective

### Estimate vs. actuals

| Phase | Sketched as | Actual |
|---|---|---|
| Core seam | One optional request field | One field plus a synthetic wallet module, a request resolver, and an error-path fix (435 lines, 7 files) |
| Plugin | A standard central-exchange plugin | Standard shape plus two non-obvious transport constraints (no-`Bearer` auth, forced [CORS](#cors) bypass) and a route-type filter |
| Send scene | A selector and a toggle | 847 lines changed in one file: linked amounts, expiry re-quoting, destination tags, gating, and two address-entry hooks |
| Address entry | Reuse `AddressTile2` unchanged | Two new hooks and a chain-detection module, after a user report |
| Chain metadata | Four chains | 36 chains, two corrected regexes |

### Where this document was wrong or silent

1. **Address entry was treated as a solved sub-problem.** [Section 7](#7-detailed-design-edge-react-gui) originally described only a cross-chain address validator (now `parseCrossChainAddress`), which validates an address once the destination is known. It said nothing about how the destination becomes known, and the implicit answer, that the user sets "Recipient receives" first, is not what users do. The bug was reported from the field, not caught in design. The corrective is the `onUnparsedAddress` hook now documented in the same section.
2. **Route availability is a live dependency, not a static one.** Nothing in the design treated "the provider offers a private route for this pair" as a variable. It is: a sweep of 24 pairs on 2026-07-28 found private routes offered only from Bitcoin and Monero sources, where Litecoin had worked two days earlier. Forward swap-to-address sends from other chains therefore fail with `SwapCurrencyError` and a generic error card. The [route selection](#route-selection) filter is correct; the gap was that there was no user-facing distinction between "the provider has no route for this pair" and "something went wrong". Phase 5 closed the UI half of this: a missing route now turns its control off with an explanation ([Availability fallbacks](#availability-fallbacks)). Raising the availability change itself with the provider remains open.
3. **The provider's published metadata was assumed correct.** The chain table was written as a faithful snapshot. Two of its regexes are defective, one of them so permissive it matches every string. Snapshotting external validation data needs an audit pass, not just a transcription.
4. **PIVX payouts are unusable and the design cannot tell.** A PIVX order returns a deposit address that is not a PIVX address (`EXMD…` rather than base58 `D…`), so the send fails at spend time with an opaque wallet error. Reproduced directly against the API with the plugin's own payload shape. The design has no validation of provider-returned deposit addresses against the from-chain.
5. **Undocumented intent regressed in code.** The phase 2 followup made send-to-any Houdini-exclusive, but the change was autosquashed into the feature commit and neither the PR body nor this document was updated. Phase 5 then read the unconditional restriction as drift against the documented fan-out and "fixed" it, shipping a live regression that phase 6 had to revert on operator correction. The lesson: an operator-directed behavior change must update the PR body and this document in the same turn it lands, because both are treated as behavior contracts by later work, and a squashed history cannot testify to intent.
6. **The chain table was never checked against the routes it claims.** Item 3 caught bad regexes by reading them. Nobody asked the prior question: does the provider serve each of these chains at all? Phase 10 asked it and got two answers, both bad. Four chains (`celo`, `fantom`, `polkadot`, `ton`) have no mainnet native in the API, so every quote naming one spent a token lookup to be told nothing, on a rate-limited API, with the miss uncached. Six more (`algorand`, `ecash`, `hyperevm`, `sonic`, `stellar`, `zcash`) had natives the plugin could never find, because the API returns `address: ""` for those chains rather than `null` and the native lookup tested `address == null`, which is false for an empty string. Ten of 38 advertised destinations were dead, and nothing in the type system, the tests, or a code review could have seen it: the defect lives in the agreement between a snapshot and a live API. A table transcribed from an external source needs a periodic reconciliation against that source, and every field the code branches on needs one live case exercising each branch.

7. **Missing funds were treated as a precondition instead of a task.** Phase 10 found the six empty-string chains, fixed them, confirmed the fix was present in the installed bundle, and then wrote "drive them once one is funded" as a follow-up, because none of those assets held a balance. That was the wrong shape of answer. Funding a wallet is a swap away, the principal stays inside the account, and only the spread and network fee are spent, so "unfunded" is a step to perform rather than a blocker to report. The cost of getting it wrong was a full extra phase before the highest-value fix of the round was exercised at all. Phase 11 funded Sonic by swapping into it and executed a private send between two of the six, which took under twenty minutes and about a dollar. The general rule this leaves behind: when a test needs an asset the account does not hold, acquire it and continue, and treat any follow-up phrased as "once X is funded" as a task that was skipped rather than one that was blocked.

8. **The lookup's own checks lost two served chains.** Phase 10 read TON as unserved and took it out of the table. It is served: its coin's row carries a contract-style address, and the lookup rejected any native with an address. The same lookup compared each row's `chain` with the queried name, and `bitcoincash` answers with rows on `bch`, so Bitcoin Cash never resolved in either direction while it sat in both tables. A live replay of the plugin's own predicate against every mapped chain (2026-09-10) showed both. The tests could not, because the scripted catalogue echoed the queried chain and ignored `mainnet=true`; it now answers the way the live catalogue does.

9. **The recipient was hidden from the reader the evidence called the owner.** [Transaction identity](#transaction-identity) masked the payout address on every rendered surface of a private send, on a decision whose own evidence said device access implies key access. A user could not see who a private send had paid, and the support email blanked the payee's address. [Phase 35](#phase-35-the-recipient-comes-back-to-the-details-scene) reversed it. A display rule justified as privacy needs its attacker named, and this one had none.

### What held

- The `toAddressInfo` seam. Three phases of GUI change and a user-reported bug fix landed without a single change to the core contract or the plugin's destination handling. Its replacement in [Phase 27](#phase-27-the-review-that-moved-the-seams), a request type of its own, changed the contract's shape and left the plugin's destination reading as it was.
- Routing memos through `getMemos` on the wallet rather than as a descriptor field the plugin reads. Plugins kept one code path for destination memos.
- The `swapSendAllowed` predicate. Every constrained caller was excluded by construction, and no regression in payment protocol, [FIO](#fio), or deep-link sends appeared across four phases of testing.
- Extracting `PriceImpactText` instead of recreating it. The swap confirmation scene and the send scene have not drifted.

### Verification highlights

- Four real on-chain executions across the phases, txids in [Section 9](#9-testing), including the reported cross-chain address-entry path end to end.
- 41 unit tests covering the URI splitter and chain detection, including a regression test that fails if the Cardano catch-all pattern returns.
- 10-case entry-path and chain matrix on device covering BTC, LTC, ETH, POL, SOL, plus USDC and USDT token sources, with screenshots attached to [#6066](https://github.com/EdgeApp/edge-react-gui/pull/6066).
- `verify-repo.sh` green on the gui: 605 tests, 95 suites, 107 snapshots.
