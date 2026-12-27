import type { DeepLink } from '../types/DeepLinkTypes'

/**
 * Applies `update` to the link inside an `affiliate` or `marketing` wrapper.
 * Any other link is returned untouched.
 */
export function mapInnerDeepLink(
  link: DeepLink,
  update: (innerLink: DeepLink) => DeepLink
): DeepLink {
  switch (link.type) {
    case 'affiliate':
      return { ...link, link: update(link.link) }
    case 'marketing':
      return link.link == null ? link : { ...link, link: update(link.link) }
    default:
      return link
  }
}
