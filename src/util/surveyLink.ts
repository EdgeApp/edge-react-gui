import type { EdgeAccount } from 'edge-core-js'
import URL from 'url-parse'

import { CONFIG } from '../config'
import type { RootState } from '../reducers/RootReducer'
import type { DeepLink } from '../types/DeepLinkTypes'
import { isAgentTestMode } from './agentTestMode'
import { isMaestro, shouldUseTestServers } from './maestro'
import { daysBetween } from './utils'

/** Where the user tapped the survey link. */
export type SurveyChannel = 'push' | 'card'

type SurveyRecency = '0-30' | '31-60' | '61-90'

/** The hidden fields the survey form records with each response. */
export interface SurveyFields {
  channel: SurveyChannel
  eligible: boolean
  /** Missing when the prior login is unknown, or over 90 days ago. */
  recency?: SurveyRecency
}

/**
 * The only hosts whose links get survey fields. The push server holds survey
 * links to the same host.
 */
const SURVEY_HOSTS = ['1zvfhgkjjfy.typeform.com']

const FIELD_NAMES = ['eligible', 'recency', 'channel']

const MIN_ACCOUNT_AGE_DAYS = 30
const MAX_LOGIN_AGE_DAYS = 90

export function isSurveyUrl(uri: string): boolean {
  const url = new URL(uri)
  return (
    url.protocol === 'https:' &&
    SURVEY_HOSTS.includes(url.hostname) &&
    url.pathname.startsWith('/to/')
  )
}

/** Groups the login before the current session by its age. */
export function getSurveyRecency(
  priorLogin: Date | undefined,
  now: Date
): SurveyRecency | undefined {
  if (priorLogin == null) return undefined
  const days = getWholeDays(priorLogin, now)
  if (days <= 30) return '0-30'
  if (days <= 60) return '31-60'
  if (days <= MAX_LOGIN_AGE_DAYS) return '61-90'
  return undefined
}

/**
 * True for a full account at least 30 days old whose prior login was in the
 * last 90 days, outside a test configuration. A date we do not know fails its
 * check.
 */
export function isSurveyEligible(params: {
  account: Pick<EdgeAccount, 'created' | 'username'>
  isTestConfig: boolean
  now: Date
  priorLogin: Date | undefined
}): boolean {
  const { account, isTestConfig, now, priorLogin } = params
  const { created, username } = account

  return (
    !isTestConfig &&
    username != null &&
    created != null &&
    getWholeDays(created, now) >= MIN_ACCOUNT_AGE_DAYS &&
    priorLogin != null &&
    getWholeDays(priorLogin, now) <= MAX_LOGIN_AGE_DAYS
  )
}

/**
 * Adds the hidden fields to a survey URL, replacing any the link already has.
 * Every other URL is returned untouched, without calling `getFields`.
 *
 * Typeform reads hidden fields from the query or the fragment, but does not
 * document mixing the two, so all of the link's parameters go in the fragment.
 */
export function addSurveyFields(
  uri: string,
  getFields: () => SurveyFields
): string {
  if (!isSurveyUrl(uri)) return uri

  const url = new URL(uri)
  const oldParams = [url.query.slice(1), url.hash.slice(1)]
    .flatMap(text => text.split('&'))
    .filter(param => param !== '' && !FIELD_NAMES.includes(param.split('=')[0]))

  const { channel, eligible, recency } = getFields()
  const newParams = [`eligible=${eligible.toString()}`]
  if (recency != null) newParams.push(`recency=${recency}`)
  newParams.push(`channel=${channel}`)

  url.set('query', '')
  url.set('hash', [...oldParams, ...newParams].join('&'))
  return url.href
}

/**
 * Adds the hidden fields to a deep link that opens a survey in the in-app
 * browser, following the wrappers that carry an inner link. Every other link
 * is returned untouched.
 */
export function withSurveyFields(
  link: DeepLink,
  getFields: () => SurveyFields
): DeepLink {
  switch (link.type) {
    case 'scene': {
      const { query } = link
      if (link.sceneName !== 'webView') return link
      if (query == null || !('uri' in query)) return link
      if (typeof query.uri !== 'string' || !isSurveyUrl(query.uri)) return link
      return {
        ...link,
        query: { ...query, uri: addSurveyFields(query.uri, getFields) }
      }
    }
    case 'affiliate':
      return { ...link, link: withSurveyFields(link.link, getFields) }
    case 'marketing':
      return link.link == null
        ? link
        : { ...link, link: withSurveyFields(link.link, getFields) }
    default:
      return link
  }
}

/** Reads the survey fields for the logged-in account. */
export function getSurveyFields(
  state: RootState,
  channel: SurveyChannel
): SurveyFields {
  const { account, loginDates } = state.core
  const { priorLogin } = loginDates
  const now = new Date()

  return {
    channel,
    eligible: isSurveyEligible({
      account,
      isTestConfig: isTestConfig(),
      now,
      priorLogin
    }),
    recency: getSurveyRecency(priorLogin, now)
  }
}

/**
 * True in builds made for development or automated tests. Release builds of
 * the staging and test branches do not count.
 */
const isTestConfig = (): boolean =>
  __DEV__ ||
  CONFIG.USE_FAKE_CORE ||
  isMaestro() ||
  isAgentTestMode() ||
  shouldUseTestServers()

/** A clock that moved backwards counts as zero days. */
const getWholeDays = (from: Date, to: Date): number =>
  Math.max(0, Math.floor(daysBetween(from.valueOf(), to.valueOf())))
