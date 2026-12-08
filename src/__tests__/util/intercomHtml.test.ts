import { describe, expect, it } from '@jest/globals'

import {
  getIntercomNavigationAction,
  type IntercomNavigation,
  makeIntercomHtml
} from '../../util/intercomHtml'

const baseUrl = 'https://support.edge.app/'

function navigate(
  url: string,
  rest: Partial<IntercomNavigation> = {}
): ReturnType<typeof getIntercomNavigationAction> {
  return getIntercomNavigationAction({
    url,
    baseUrl,
    isTopFrame: true,
    navigationType: 'other',
    platform: 'ios',
    ...rest
  })
}

describe('makeIntercomHtml', () => {
  it('opens the Messenger for the workspace without a launcher', () => {
    const html = makeIntercomHtml('abc123')
    expect(html).toContain('"app_id":"abc123"')
    expect(html).toContain('"hide_default_launcher":true')
    expect(html).toContain('https://widget.intercom.io/widget/')
    expect(html).toContain("window.Intercom('show')")
    expect(html).not.toContain('api_base')
  })

  it('reports Messenger events to React Native', () => {
    const html = makeIntercomHtml('abc123')
    expect(html).toContain('window.ReactNativeWebView.postMessage')
    expect(html).toContain("window.Intercom('onShow'")
    expect(html).toContain("window.Intercom('onHide'")
    expect(html).toContain("post('error')")
  })

  it('keeps a hostile app id inside its string', () => {
    const html = makeIntercomHtml('"</script><script>alert(1)//\u2028\u2029')
    expect(html).not.toContain('</script><script>alert')
    expect(html).toContain('\\u003c/script>')
    expect(html).toContain('\\u2028\\u2029')
    expect(html).not.toContain('\u2028')
    expect(html).not.toContain('\u2029')
  })
})

describe('getIntercomNavigationAction', () => {
  it('allows the Messenger page itself on both platforms', () => {
    for (const platform of ['ios', 'android']) {
      expect(navigate(baseUrl, { platform })).toBe('allow')
      expect(navigate(`${baseUrl}#conversation`, { platform })).toBe('allow')
      expect(navigate('about:blank', { platform })).toBe('allow')
    }
  })

  it('sends tapped iOS links to the browser and blocks the rest', () => {
    const other = 'https://support.edge.app/en/articles/1'
    expect(navigate(other, { navigationType: 'click' })).toBe('external')
    expect(navigate(other, { navigationType: 'other' })).toBe('block')
  })

  it('allows iOS frames inside the Messenger', () => {
    expect(
      navigate('https://widget.intercom.io/frame', { isTopFrame: false })
    ).toBe('allow')
  })

  it('sends links tapped inside an iOS frame to the browser', () => {
    expect(
      navigate('https://edge.app/', {
        isTopFrame: false,
        navigationType: 'click'
      })
    ).toBe('external')
  })

  it('sends app links to the device from any frame', () => {
    expect(navigate('mailto:support@edge.app', { isTopFrame: false })).toBe(
      'external'
    )
    expect(navigate('tel:5555555555', { isTopFrame: false })).toBe('external')
  })

  it('sends every other Android load to the browser', () => {
    const android = { platform: 'android' }
    expect(navigate('https://widget.intercom.io/frame', android)).toBe(
      'external'
    )
    expect(navigate('https://edge.app/', android)).toBe('external')
    expect(navigate('mailto:support@edge.app', android)).toBe('external')
    expect(navigate('tel:5555555555', android)).toBe('external')
  })
})
