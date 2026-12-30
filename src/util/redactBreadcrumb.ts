import type { Breadcrumb } from '@sentry/react-native'
import URL from 'url-parse'

/**
 * Reduce a breadcrumb's request URL to its origin before Sentry stores it.
 * Partner keys and voucher codes travel in both the path and the query of
 * the URLs this app fetches, so neither part is safe to upload.
 */
export const redactBreadcrumb = (breadcrumb: Breadcrumb): Breadcrumb => {
  const url: unknown = breadcrumb.data?.url
  if (typeof url !== 'string') return breadcrumb
  const { protocol, host } = new URL(url, {})
  return {
    ...breadcrumb,
    data: { ...breadcrumb.data, url: `${protocol}//${host}` }
  }
}
