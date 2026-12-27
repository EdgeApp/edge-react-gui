import type { Breadcrumb } from '@sentry/react-native'

import { stripUrlQuery } from './stripUrlQuery'

/**
 * Removes URL queries from a Sentry breadcrumb. Sentry records the URL of every
 * network request, and partner URLs carry API keys and wallet addresses there.
 */
export const stripBreadcrumbUrls = (breadcrumb: Breadcrumb): Breadcrumb => {
  const { data } = breadcrumb
  if (data == null) return breadcrumb

  const strippedData: Breadcrumb['data'] = {}
  for (const key of Object.keys(data)) {
    const value: unknown = data[key]
    strippedData[key] =
      typeof value === 'string' && value.includes('://')
        ? stripUrlQuery(value)
        : value
  }
  return { ...breadcrumb, data: strippedData }
}
