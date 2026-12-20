import { describe, expect, it, jest } from '@jest/globals'

import type { DeepLink } from '../../types/DeepLinkTypes'
import {
  addSurveyFields,
  getSurveyRecency,
  isSurveyEligible,
  isSurveyUrl,
  type SurveyFields,
  withSurveyFields
} from '../../util/surveyLink'

const SURVEY = 'https://1zvfhgkjjfy.typeform.com/to/LehMeyre'
const FIELDS: SurveyFields = {
  channel: 'push',
  eligible: true,
  recency: '31-60'
}
const FIELD_TEXT = 'eligible=true&recency=31-60&channel=push'

const now = new Date('2027-01-31T12:00:00Z')
const daysAgo = (days: number): Date =>
  new Date(now.valueOf() - days * 24 * 60 * 60 * 1000)

describe('isSurveyUrl', () => {
  it.each([SURVEY, `${SURVEY}?lang=en`, `${SURVEY}#channel=push`])(
    'accepts %s',
    uri => {
      expect(isSurveyUrl(uri)).toBe(true)
    }
  )

  it.each([
    ['plain http', 'http://1zvfhgkjjfy.typeform.com/to/LehMeyre'],
    ['another Typeform account', 'https://other.typeform.com/to/LehMeyre'],
    ['a look-alike suffix', 'https://1zvfhgkjjfy.typeform.com.evil.com/to/L'],
    ['a look-alike user', 'https://1zvfhgkjjfy.typeform.com@evil.com/to/L'],
    ['a page that is not a form', 'https://1zvfhgkjjfy.typeform.com/login'],
    ['the survey in a query', `https://edge.app/?next=${SURVEY}`],
    ['an empty string', '']
  ])('rejects %s', (_name, uri) => {
    expect(isSurveyUrl(uri)).toBe(false)
  })
})

describe('getSurveyRecency', () => {
  it.each([
    [0, '0-30'],
    [30, '0-30'],
    [30.9, '0-30'],
    [31, '31-60'],
    [60, '31-60'],
    [61, '61-90'],
    [90, '61-90'],
    [90.9, '61-90'],
    [91, undefined]
  ])('groups a login %s days ago as %s', (days, expected) => {
    expect(getSurveyRecency(daysAgo(days), now)).toBe(expected)
  })

  it('has no group when the prior login is unknown', () => {
    expect(getSurveyRecency(undefined, now)).toBe(undefined)
  })

  it('counts a login in the future as today', () => {
    expect(getSurveyRecency(daysAgo(-5), now)).toBe('0-30')
  })
})

describe('isSurveyEligible', () => {
  const eligible: Parameters<typeof isSurveyEligible>[0] = {
    account: { created: daysAgo(400), username: 'bob' },
    isTestConfig: false,
    now,
    priorLogin: daysAgo(45)
  }

  it('accepts a full, established account that logged in recently', () => {
    expect(isSurveyEligible(eligible)).toBe(true)
  })

  it('rejects a light account', () => {
    const account = { ...eligible.account, username: undefined }
    expect(isSurveyEligible({ ...eligible, account })).toBe(false)
  })

  it('rejects a test configuration', () => {
    expect(isSurveyEligible({ ...eligible, isTestConfig: true })).toBe(false)
  })

  it.each([
    ['unknown', undefined, false],
    ['29 days', daysAgo(29.9), false],
    ['30 days', daysAgo(30), true]
  ])('handles an account age of %s', (_name, created, expected) => {
    const account = { ...eligible.account, created }
    expect(isSurveyEligible({ ...eligible, account })).toBe(expected)
  })

  it.each([
    ['unknown', undefined, false],
    ['90 days ago', daysAgo(90.9), true],
    ['91 days ago', daysAgo(91), false]
  ])('handles a prior login that is %s', (_name, priorLogin, expected) => {
    expect(isSurveyEligible({ ...eligible, priorLogin })).toBe(expected)
  })
})

describe('addSurveyFields', () => {
  it.each([
    ['a bare link', SURVEY, FIELD_TEXT],
    ['an empty fragment', `${SURVEY}#`, FIELD_TEXT],
    ['a query', `${SURVEY}?wave=jan%202027`, `wave=jan%202027&${FIELD_TEXT}`],
    ['a fragment', `${SURVEY}#lang=en`, `lang=en&${FIELD_TEXT}`],
    [
      'a query and a fragment',
      `${SURVEY}?wave=jan-2027#lang=en`,
      `wave=jan-2027&lang=en&${FIELD_TEXT}`
    ],
    ['a bare word', `${SURVEY}#start`, `start&${FIELD_TEXT}`],
    [
      'fields the link already has',
      `${SURVEY}?channel=card&wave=1#eligible=false&recency=0-30`,
      `wave=1&${FIELD_TEXT}`
    ]
  ])('handles %s', (_name, uri, fragment) => {
    expect(addSurveyFields(uri, () => FIELDS)).toBe(`${SURVEY}#${fragment}`)
  })

  it('drops a stale recency when there is none to report', () => {
    const uri = `${SURVEY}#recency=0-30`
    expect(
      addSurveyFields(uri, () => ({ channel: 'card', eligible: false }))
    ).toBe(`${SURVEY}#eligible=false&channel=card`)
  })

  it('returns any other URL as is, without reading the fields', () => {
    const getFields = jest.fn(() => FIELDS)
    const uri = 'https://Edge.app/promo?eligible=1&b=%20#top'
    expect(addSurveyFields(uri, getFields)).toBe(uri)
    expect(getFields).not.toHaveBeenCalled()
  })
})

describe('withSurveyFields', () => {
  const makeLink = (uri: string): DeepLink => ({
    type: 'scene',
    sceneName: 'webView',
    query: { title: 'Survey', uri }
  })
  const before = makeLink(SURVEY)
  const after = makeLink(`${SURVEY}#${FIELD_TEXT}`)

  it('adds the fields to a webView link', () => {
    expect(withSurveyFields(before, () => FIELDS)).toEqual(after)
  })

  it('reaches through an affiliate wrapper', () => {
    const wrapper = { type: 'affiliate', installerId: 'bob' } as const
    expect(
      withSurveyFields({ ...wrapper, link: before }, () => FIELDS)
    ).toEqual({ ...wrapper, link: after })
  })

  it('reaches through a marketing wrapper', () => {
    const wrapper = { type: 'marketing', campaignId: 'pmf' } as const
    expect(
      withSurveyFields({ ...wrapper, link: before }, () => FIELDS)
    ).toEqual({ ...wrapper, link: after })
  })

  it.each<[string, DeepLink]>([
    ['a marketing link with no target', { type: 'marketing', campaignId: 'a' }],
    ['a webView link to another site', makeLink('https://edge.app/terms')],
    [
      'a webView link with no uri',
      { type: 'scene', sceneName: 'webView', query: undefined }
    ],
    [
      'another scene',
      {
        type: 'scene',
        sceneName: 'settingsOverview',
        query: { title: 'Survey', uri: SURVEY }
      }
    ],
    ['another link type', { type: 'azteco', uri: SURVEY }]
  ])('returns %s as is, without reading the fields', (_name, link) => {
    const getFields = jest.fn(() => FIELDS)
    expect(withSurveyFields(link, getFields)).toBe(link)
    expect(getFields).not.toHaveBeenCalled()
  })
})
