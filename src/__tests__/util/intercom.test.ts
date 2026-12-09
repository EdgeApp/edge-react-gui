import { describe, expect, it } from '@jest/globals'

import {
  makeIntercomHtml,
  parseMessengerMessage,
  shouldLoadInMessenger,
  shouldOpenWindowOnDevice
} from '../../util/intercom'

const baseUrl = 'https://support.edge.app/'

describe('makeIntercomHtml', () => {
  it('boots the widget for the app id with the launcher hidden', () => {
    const html = makeIntercomHtml('abc123')
    expect(html).toContain(
      'window.intercomSettings = {"app_id":"abc123","hide_default_launcher":true}'
    )
    expect(html).toContain('"https://widget.intercom.io/widget/abc123"')
    expect(html).toContain("window.Intercom('show')")
  })

  it('reports show, hide and script errors to React Native', () => {
    const html = makeIntercomHtml('abc123')
    expect(html).toContain(
      "window.Intercom('onShow', function () { post('show'); })"
    )
    expect(html).toContain(
      "window.Intercom('onHide', function () { post('hide'); })"
    )
    expect(html).toContain("script.onerror = function () { post('error'); }")
  })

  it('keeps an odd app id inside its string literals', () => {
    const html = makeIntercomHtml('a"</script>b')
    expect(html).not.toContain('</script>b')
    expect(html).toContain('"app_id":"a\\"\\u003c/script>b"')
    expect(html).toContain('widget/a%22%3C%2Fscript%3Eb')
  })
})

describe('shouldLoadInMessenger', () => {
  it('loads the base page in the top frame', () => {
    expect(
      shouldLoadInMessenger({ url: baseUrl, isTopFrame: true }, baseUrl)
    ).toBe('load')
    expect(
      shouldLoadInMessenger(
        { url: 'https://support.edge.app#chat', isTopFrame: true },
        baseUrl
      )
    ).toBe('load')
    expect(
      shouldLoadInMessenger({ url: 'https://support.edge.app///' }, baseUrl)
    ).toBe('load')
  })

  it('loads about: pages', () => {
    expect(
      shouldLoadInMessenger({ url: 'about:blank', isTopFrame: true }, baseUrl)
    ).toBe('load')
    expect(shouldLoadInMessenger({ url: 'about:srcdoc' }, baseUrl)).toBe('load')
  })

  it('loads iOS sub-frames', () => {
    expect(
      shouldLoadInMessenger(
        {
          url: 'https://ourx4xix.messenger.intercom-chat.com/',
          isTopFrame: false,
          navigationType: 'other'
        },
        baseUrl
      )
    ).toBe('load')
    expect(
      shouldLoadInMessenger(
        { url: 'about:blank', isTopFrame: false, navigationType: 'other' },
        baseUrl
      )
    ).toBe('load')
  })

  it('opens a tapped link in an iOS sub-frame on the device', () => {
    expect(
      shouldLoadInMessenger(
        {
          url: 'https://edge.app/blog',
          isTopFrame: false,
          navigationType: 'click'
        },
        baseUrl
      )
    ).toBe('device')
    expect(
      shouldLoadInMessenger(
        {
          url: 'https://downloads.intercomcdn.com/file.png',
          isTopFrame: false,
          navigationType: 'click'
        },
        baseUrl
      )
    ).toBe('load')
  })

  it('loads Android sub-frames, which never report a click', () => {
    for (const url of [
      'https://ourx4xix.messenger.intercom-chat.com/',
      'https://edge.app/blog'
    ]) {
      expect(
        shouldLoadInMessenger(
          { url, isTopFrame: false, navigationType: 'other' },
          baseUrl
        )
      ).toBe('load')
    }
  })

  it('opens mail and phone links in a sub-frame on the device', () => {
    for (const url of ['mailto:support@edge.app', 'tel:+15555550100']) {
      for (const navigationType of ['click', 'other']) {
        expect(
          shouldLoadInMessenger(
            { url, isTopFrame: false, navigationType },
            baseUrl
          )
        ).toBe('device')
      }
    }
  })

  it('opens a tapped link to the help site on the device', () => {
    expect(
      shouldLoadInMessenger(
        { url: 'https://support.edge.app//', navigationType: 'click' },
        baseUrl
      )
    ).toBe('device')
    expect(
      shouldLoadInMessenger(
        { url: 'https://support.edge.app/#top', navigationType: 'click' },
        baseUrl
      )
    ).toBe('load')
  })

  it('does not trust look-alike Intercom hosts', () => {
    expect(
      shouldLoadInMessenger({ url: 'https://evilintercom.io/' }, baseUrl)
    ).toBe('device')
    expect(
      shouldLoadInMessenger({ url: 'https://intercom.io.evil.com/' }, baseUrl)
    ).toBe('device')
  })

  it('opens other top-frame pages on the device', () => {
    expect(
      shouldLoadInMessenger(
        {
          url: 'https://support.edge.app/en/articles/1-help',
          isTopFrame: true
        },
        baseUrl
      )
    ).toBe('device')
    expect(
      shouldLoadInMessenger(
        { url: 'https://www.intercom.com/', isTopFrame: true },
        baseUrl
      )
    ).toBe('device')
    expect(shouldLoadInMessenger({ url: 'http://example.com/' }, baseUrl)).toBe(
      'device'
    )
  })

  it('opens mail and phone links on the device', () => {
    expect(
      shouldLoadInMessenger({ url: 'mailto:support@edge.app' }, baseUrl)
    ).toBe('device')
    expect(shouldLoadInMessenger({ url: 'tel:+15555550100' }, baseUrl)).toBe(
      'device'
    )
  })

  it('blocks blob, data and javascript URLs', () => {
    for (const url of [
      'blob:https://support.edge.app/1234',
      'data:text/html,hi',
      'javascript:alert(1)'
    ]) {
      expect(shouldLoadInMessenger({ url, isTopFrame: true }, baseUrl)).toBe(
        'block'
      )
    }
  })
})

describe('shouldOpenWindowOnDevice', () => {
  it('opens web, mail and phone windows', () => {
    expect(
      shouldOpenWindowOnDevice('https://downloads.intercomcdn.com/file.pdf')
    ).toBe(true)
    expect(shouldOpenWindowOnDevice('http://example.com/')).toBe(true)
    expect(shouldOpenWindowOnDevice('mailto:support@edge.app')).toBe(true)
    expect(shouldOpenWindowOnDevice('tel:+15555550100')).toBe(true)
  })

  it('ignores empty, about: and other windows', () => {
    expect(shouldOpenWindowOnDevice('')).toBe(false)
    expect(shouldOpenWindowOnDevice('about:blank')).toBe(false)
    expect(shouldOpenWindowOnDevice('javascript:alert(1)')).toBe(false)
  })
})

describe('parseMessengerMessage', () => {
  it('reads known messages', () => {
    expect(parseMessengerMessage('{"type":"show"}')).toEqual({ type: 'show' })
    expect(parseMessengerMessage('{"type":"hide"}')).toEqual({ type: 'hide' })
    expect(parseMessengerMessage('{"type":"error"}')).toEqual({
      type: 'error'
    })
  })

  it('ignores anything else', () => {
    expect(parseMessengerMessage('{"type":"boot"}')).toBeUndefined()
    expect(parseMessengerMessage('not json')).toBeUndefined()
    expect(parseMessengerMessage('')).toBeUndefined()
  })
})
