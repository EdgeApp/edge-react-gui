import { asObject, asValue } from 'cleaners'

/** Give up waiting for the Messenger to open after this long. */
const LOAD_TIMEOUT_MS = 15000

/** Events the Messenger page posts back to React Native. */
export const asIntercomEvent = asObject({
  type: asValue('show', 'hide', 'error')
})
export type IntercomEvent = ReturnType<typeof asIntercomEvent>

/**
 * Builds a page that loads the Intercom Messenger for the given workspace and
 * opens it straight away, with no floating launcher. The page reports
 * `show`, `hide`, and `error` events through `window.ReactNativeWebView`.
 */
export function makeIntercomHtml(appId: string): string {
  const settings = toScriptJson({
    app_id: appId,
    hide_default_launcher: true
  })

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
<style>html, body { margin: 0; height: 100%; background-color: transparent; }</style>
</head>
<body>
<script>
(function () {
  var settings = ${settings};
  var isShown = false;
  function post(type) {
    if (window.ReactNativeWebView != null) {
      window.ReactNativeWebView.postMessage(JSON.stringify({ type: type }));
    }
  }

  var timeout = setTimeout(function () {
    if (!isShown) post('error');
  }, ${LOAD_TIMEOUT_MS});

  window.intercomSettings = settings;
  var queue = function () { queue.c(arguments); };
  queue.q = [];
  queue.c = function (args) { queue.q.push(args); };
  window.Intercom = queue;

  window.Intercom('onShow', function () {
    isShown = true;
    clearTimeout(timeout);
    post('show');
  });
  window.Intercom('onHide', function () { post('hide'); });
  window.Intercom('show');

  var script = document.createElement('script');
  script.async = true;
  script.src = 'https://widget.intercom.io/widget/' + encodeURIComponent(settings.app_id);
  script.onerror = function () {
    clearTimeout(timeout);
    post('error');
  };
  document.body.appendChild(script);
})();
</script>
</body>
</html>`
}

/** What to do with a page load the Messenger asks for. */
export type IntercomNavigationAction = 'allow' | 'block' | 'external'

export interface IntercomNavigation {
  url: string
  /** The page the Messenger runs on. */
  baseUrl: string
  isTopFrame: boolean
  navigationType: string
  platform: string
}

/**
 * Decides whether the Messenger may load a URL inside its own page.
 * Links the user taps belong in the device browser, so they never replace
 * the chat.
 */
export function getIntercomNavigationAction(
  navigation: IntercomNavigation
): IntercomNavigationAction {
  const { url, baseUrl, isTopFrame, navigationType, platform } = navigation
  const isSamePage = url === baseUrl || url.startsWith(`${baseUrl}#`)
  if (isSamePage || /^(about|data|blob):/i.test(url)) return 'allow'

  // WebKit ignores `mailto:`, `tel:` and app links inside a page:
  if (!/^https?:/i.test(url)) return 'external'

  // Android reports no `navigationType`, and only asks about http(s) loads in
  // the main frame, which would replace the Messenger page:
  if (platform === 'android') return 'external'

  // A tapped link leaves the chat from any frame, while the Messenger's own
  // frames load in place:
  if (navigationType === 'click') return 'external'
  return isTopFrame ? 'block' : 'allow'
}

/**
 * JSON-encodes a value for use inside an inline script, escaping `<` so the
 * value cannot close the script tag, and the line separators older engines
 * reject inside string literals.
 */
function toScriptJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}
