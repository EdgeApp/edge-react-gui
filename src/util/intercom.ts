import { asJSON, asMaybe, asObject, asValue } from 'cleaners'
import URL from 'url-parse'

/** What the messenger WebView does with a navigation request. */
export type MessengerLoadAction = 'load' | 'device' | 'block'

/** The fields of a WebView load request the messenger routes on. */
export interface MessengerLoadRequest {
  url: string
  /** False for the widget's iframes. */
  isTopFrame?: boolean
  /** Always 'other' on Android. */
  navigationType?: string
}

/** Messages the messenger page posts back to React Native. */
export interface MessengerMessage {
  type: 'show' | 'hide' | 'error'
}

const asMessengerMessage = asObject({
  type: asValue<Array<MessengerMessage['type']>>('show', 'hide', 'error')
})

const INTERCOM_HOSTS = [
  'intercom.io',
  'intercomcdn.com',
  'intercom-messenger.com',
  'intercom-chat.com',
  'intercomassets.com',
  'intercom.com'
]

/**
 * Builds the page the messenger WebView loads. It boots the Intercom
 * widget with the default launcher hidden, opens the messenger, and
 * reports show, hide and script errors through postMessage.
 */
export function makeIntercomHtml(appId: string): string {
  const settings = scriptJson({ app_id: appId, hide_default_launcher: true })
  const widgetUrl = scriptJson(
    `https://widget.intercom.io/widget/${encodeURIComponent(appId)}`
  )
  return `<!DOCTYPE html>
<html>
<head>
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover">
<style>html, body { background: transparent; height: 100%; margin: 0; }</style>
</head>
<body>
<script>
(function () {
  function post(type) {
    if (window.ReactNativeWebView != null) {
      window.ReactNativeWebView.postMessage(JSON.stringify({ type: type }));
    }
  }
  window.intercomSettings = ${settings};
  var ic = function () { ic.c(arguments); };
  ic.q = [];
  ic.c = function (args) { ic.q.push(args); };
  window.Intercom = ic;
  window.Intercom('onShow', function () { post('show'); });
  window.Intercom('onHide', function () { post('hide'); });
  window.Intercom('show');
  var script = document.createElement('script');
  script.async = true;
  script.src = ${widgetUrl};
  script.onerror = function () { post('error'); };
  document.head.appendChild(script);
})();
</script>
</body>
</html>`
}

/**
 * Decides whether a navigation request stays inside the messenger
 * WebView, opens on the device (browser, mail, phone), or is dropped.
 */
export function shouldLoadInMessenger(
  request: MessengerLoadRequest,
  baseUrl: string
): MessengerLoadAction {
  const { url, isTopFrame, navigationType } = request
  const parsed = new URL(url)
  const protocol = parsed.protocol.toLowerCase()
  const isWeb = protocol === 'http:' || protocol === 'https:'
  const isDeviceLink = protocol === 'mailto:' || protocol === 'tel:'
  const isClick = navigationType === 'click'

  // A WebView cannot load mail and phone links, in any frame:
  if (isDeviceLink) return 'device'
  // Sub-frames are the widget's own iframes. Only iOS reports a click,
  // so a tapped link inside one that leaves Intercom belongs on the device:
  if (isTopFrame === false) {
    const leavesIntercom = isWeb && !isIntercomHost(parsed.hostname)
    return isClick && leavesIntercom ? 'device' : 'load'
  }
  if (protocol === 'about:') return 'load'
  // A tapped link to the help site itself would replace the messenger,
  // unless it only changes the hash:
  if (
    isSamePage(parsed, new URL(baseUrl)) &&
    (!isClick || parsed.hash !== '')
  ) {
    return 'load'
  }
  if (isWeb) return 'device'
  return 'block'
}

/**
 * Decides whether a window the messenger tries to open (a download or
 * a target="_blank" link) should open on the device.
 */
export function shouldOpenWindowOnDevice(url: string): boolean {
  if (url === '') return false
  const protocol = new URL(url).protocol.toLowerCase()
  return (
    protocol === 'http:' ||
    protocol === 'https:' ||
    protocol === 'mailto:' ||
    protocol === 'tel:'
  )
}

/** Reads a message posted by the messenger page, or undefined if unknown. */
export function parseMessengerMessage(
  data: string
): MessengerMessage | undefined {
  return asMaybe(asJSON(asMessengerMessage))(data)
}

/** JSON that is safe to inline in a script tag. */
function scriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c')
}

function isIntercomHost(hostname: string): boolean {
  const host = hostname.toLowerCase()
  return INTERCOM_HOSTS.some(
    domain => host === domain || host.endsWith(`.${domain}`)
  )
}

/** Compares origin and path, ignoring a trailing slash, query and hash. */
function isSamePage(a: URL<string>, b: URL<string>): boolean {
  return (
    a.origin.toLowerCase() === b.origin.toLowerCase() &&
    trimSlash(a.pathname) === trimSlash(b.pathname)
  )
}

function trimSlash(path: string): string {
  let end = path.length
  while (end > 0 && path[end - 1] === '/') --end
  return path.slice(0, end)
}
