import { asJSON, asObject, asValue } from 'cleaners'
import URL from 'url-parse'

/**
 * The document URL the Live Chat WebView pretends to be. Intercom checks the
 * page origin against the workspace's allowed domains, so the chat document
 * must sit on a support.edge.app path.
 */
export const INTERCOM_CHAT_BASE_URL = 'https://support.edge.app/edge-live-chat'

/** How long the Messenger has to open before the modal shows an error. */
const LOAD_TIMEOUT_MS = 15000

export interface IntercomChatHtmlOptions {
  appId: string
  isDark: boolean
  backgroundColor: string
}

/**
 * Builds the page that boots the Intercom Messenger and opens it at once.
 * The page reports `show`, `hide` and `error` events to React Native as
 * JSON messages matching `asLiveChatMessage`.
 */
export function makeIntercomChatHtml(opts: IntercomChatHtmlOptions): string {
  const { appId, isDark, backgroundColor } = opts
  const settings = JSON.stringify({
    app_id: appId,
    hide_default_launcher: true,
    theme_mode: isDark ? 'dark' : 'light'
  })
  const widgetUrl = JSON.stringify(
    `https://widget.intercom.io/widget/${encodeURIComponent(appId)}`
  )

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
<style>
html, body { margin: 0; padding: 0; height: 100%; overflow: hidden; background-color: ${backgroundColor}; }
</style>
</head>
<body>
<script>
(function () {
  // The modal shrinks to sit above the keyboard, so this page never needs to
  // scroll. iOS still scrolls it to reveal the composer, measuring against the
  // WebView's height from before the modal shrank, which pushes the Messenger
  // header off the top. Undo that scroll whenever the viewport changes:
  function resetScroll() { window.scrollTo(0, 0); }
  window.addEventListener('scroll', resetScroll);
  window.addEventListener('resize', resetScroll);
  if (window.visualViewport != null) {
    window.visualViewport.addEventListener('scroll', resetScroll);
    window.visualViewport.addEventListener('resize', resetScroll);
  }

  var shown = false;
  function post(type) {
    if (window.ReactNativeWebView != null) {
      window.ReactNativeWebView.postMessage(JSON.stringify({ type: type }));
    }
  }
  var timer = setTimeout(function () {
    if (!shown) post('error');
  }, ${LOAD_TIMEOUT_MS});

  var queue = function () { queue.c(arguments); };
  queue.q = [];
  queue.c = function (args) { queue.q.push(args); };
  window.Intercom = queue;

  var script = document.createElement('script');
  script.async = true;
  script.src = ${widgetUrl};
  script.onerror = function () {
    clearTimeout(timer);
    post('error');
  };
  document.head.appendChild(script);

  window.Intercom('boot', ${settings});
  window.Intercom('onShow', function () {
    shown = true;
    clearTimeout(timer);
    post('show');
  });
  window.Intercom('onHide', function () { post('hide'); });
  window.Intercom('show');
})();
</script>
</body>
</html>`
}

export type LiveChatMessage = ReturnType<typeof asLiveChatMessage>
export const asLiveChatMessage = asJSON(
  asObject({
    type: asValue('show', 'hide', 'error')
  })
)

export interface LiveChatState {
  status: 'loading' | 'ready' | 'error'
  /** True once the Messenger has opened, so a later hide means "close". */
  hasShown: boolean
}

export const initialLiveChatState: LiveChatState = {
  status: 'loading',
  hasShown: false
}

/**
 * Tracks the Messenger's load state. A `hide` leaves the state alone, since
 * the modal decides whether to close on it.
 */
export function liveChatReducer(
  state: LiveChatState,
  message: LiveChatMessage
): LiveChatState {
  switch (message.type) {
    case 'show':
      return { status: 'ready', hasShown: true }
    case 'error':
      return state.status === 'ready' ? state : { ...state, status: 'error' }
    case 'hide':
      return state
  }
}

const getScheme = (url: string): string | undefined =>
  /^([a-z][a-z0-9+.-]*):/i.exec(url)?.[1].toLowerCase()

const isWebUrl = (url: string): boolean => {
  const scheme = getScheme(url)
  return scheme === 'http' || scheme === 'https'
}

const isExternalScheme = (url: string): boolean => {
  const scheme = getScheme(url)
  return (
    scheme === 'http' ||
    scheme === 'https' ||
    scheme === 'mailto' ||
    scheme === 'tel'
  )
}

const isBlankDocument = (url: string): boolean =>
  url === 'about:blank' || url === 'about:srcdoc'

/** True for the chat document itself, ignoring the hash and a trailing slash. */
export function isLiveChatDocument(url: string): boolean {
  if (!isWebUrl(url)) return false
  const parsed = new URL(url, {}, false)
  const base = new URL(INTERCOM_CHAT_BASE_URL, {}, false)
  const trimSlash = (path: string): string =>
    path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path
  return (
    parsed.origin === base.origin &&
    trimSlash(parsed.pathname) === trimSlash(base.pathname)
  )
}

export type LiveChatNavAction = 'allow' | 'external' | 'block'

/**
 * Decides what to do with a `target=_blank` link or `window.open` call.
 */
export function getLiveChatOpenWindowAction(url: string): 'external' | 'block' {
  return isExternalScheme(url) ? 'external' : 'block'
}

export interface LiveChatNavRequest {
  url: string
  /** iOS only; Android leaves it out and reports top-frame loads only. */
  isTopFrame?: boolean
  /** iOS only. */
  navigationType?: string
}

/**
 * Decides what to do with a load request in the Live Chat WebView.
 *
 * The chat document must never be replaced, so the top frame may only load
 * itself. Web, mail and phone links open on the device instead. Sub-frames
 * (the Messenger iframe and media embeds inside it) load freely, except that
 * a tap on a link inside one opens on the device, since the Messenger moves
 * between its own views without a frame navigation.
 */
export function getLiveChatNavAction(
  request: LiveChatNavRequest
): LiveChatNavAction {
  const { url, isTopFrame, navigationType } = request

  if (isTopFrame !== false) {
    if (isBlankDocument(url) || isLiveChatDocument(url)) return 'allow'
    return isExternalScheme(url) ? 'external' : 'block'
  }

  if (navigationType === 'click' && isExternalScheme(url)) return 'external'
  if (isWebUrl(url) || isBlankDocument(url)) return 'allow'
  return 'block'
}
