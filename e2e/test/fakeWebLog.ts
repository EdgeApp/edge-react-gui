/** The servers of a stack that a check of its web log looks for. */
export const LOG_HOSTS = {
  login: 'https://login.p07.example.test',
  info: 'https://info.p07.example.test',
  sync: 'https://sync.p07.example.test',
  control: 'https://control.p07.example.test'
}

/** The user agent of the app's own requests on an iPhone. */
export const IPHONE_AGENT = 'Edge/4.53 CFNetwork/1568 Darwin/24.0.0'

/** One request to a stack's server, as Caddy logs it: `GET /` unless given. */
export const logLine = (
  server: string,
  agent = IPHONE_AGENT,
  status = 200,
  {
    method = 'GET',
    uri = '/',
    headers = {}
  }: { method?: string; uri?: string; headers?: Record<string, string[]> } = {}
): string =>
  JSON.stringify({
    request: {
      host: `${server}.p07.example.test`,
      method,
      uri,
      headers: { 'User-Agent': [agent], ...headers }
    },
    status
  })
