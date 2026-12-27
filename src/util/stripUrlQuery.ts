import { ENV } from '../env'

/**
 * Shortens a URL for logging. Partner URLs carry API keys, signatures and
 * wallet addresses after the path, so only the part before `?` or `#` is kept.
 */
export const stripUrlQuery = (url: string): string => {
  const end = url.search(/[?#]/)
  return end < 0 ? url : `${url.slice(0, end)}?<redacted>`
}

/** Logs a shortened URL, in builds with verbose logging only. */
export const logUrl = (label: string, url: string): void => {
  if (ENV.DEBUG_VERBOSE_LOGGING) console.log(`${label}: ${stripUrlQuery(url)}`)
}
