import { describe, expect, test } from '@jest/globals'

import {
  asLiveChatMessage,
  getLiveChatNavAction,
  getLiveChatOpenWindowAction,
  initialLiveChatState,
  INTERCOM_CHAT_BASE_URL,
  isLiveChatDocument,
  liveChatReducer,
  makeIntercomChatHtml
} from '../util/intercomChat'

describe('makeIntercomChatHtml', () => {
  test('boots the Messenger with a hidden launcher and opens it', () => {
    const html = makeIntercomChatHtml({
      appId: 'ourx4xix',
      isDark: true,
      backgroundColor: '#000000'
    })
    expect(html).toContain('https://widget.intercom.io/widget/ourx4xix')
    expect(html).toContain(
      `window.Intercom('boot', {"app_id":"ourx4xix","hide_default_launcher":true,"theme_mode":"dark"})`
    )
    expect(html).toContain(`window.Intercom('show')`)
    expect(html).toContain(`window.Intercom('onShow'`)
    expect(html).toContain(`window.Intercom('onHide'`)
    expect(html).toContain('maximum-scale=1')
    expect(html).toContain('background-color: #000000')
    // No auto-boot settings object, so only the explicit boot runs:
    expect(html).not.toContain('intercomSettings')
  })

  test('uses the light theme and escapes the app id', () => {
    const html = makeIntercomChatHtml({
      appId: 'a"b',
      isDark: false,
      backgroundColor: '#ffffff'
    })
    expect(html).toContain('"theme_mode":"light"')
    expect(html).toContain('"app_id":"a\\"b"')
    expect(html).toContain('https://widget.intercom.io/widget/a%22b')
  })

  test('keeps the page from scrolling under the keyboard', () => {
    const html = makeIntercomChatHtml({
      appId: 'ourx4xix',
      isDark: false,
      backgroundColor: '#ffffff'
    })
    expect(html).toContain('overflow: hidden')
    expect(html).toContain('window.scrollTo(0, 0)')
    expect(html).toContain(`window.addEventListener('scroll', resetScroll)`)
    expect(html).toContain(`window.addEventListener('resize', resetScroll)`)
    expect(html).toContain(
      `window.visualViewport.addEventListener('scroll', resetScroll)`
    )
    expect(html).toContain(
      `window.visualViewport.addEventListener('resize', resetScroll)`
    )
  })
})

describe('asLiveChatMessage', () => {
  test('accepts known events', () => {
    expect(asLiveChatMessage('{"type":"show"}')).toEqual({ type: 'show' })
    expect(asLiveChatMessage('{"type":"hide"}')).toEqual({ type: 'hide' })
    expect(asLiveChatMessage('{"type":"error"}')).toEqual({ type: 'error' })
  })

  test('rejects junk', () => {
    expect(() => asLiveChatMessage('not json')).toThrow()
    expect(() => asLiveChatMessage('{"type":"open"}')).toThrow()
    expect(() => asLiveChatMessage('{}')).toThrow()
  })
})

describe('liveChatReducer', () => {
  test('show marks the Messenger ready', () => {
    expect(liveChatReducer(initialLiveChatState, { type: 'show' })).toEqual({
      status: 'ready',
      hasShown: true
    })
  })

  test('error while loading shows the error state', () => {
    expect(liveChatReducer(initialLiveChatState, { type: 'error' })).toEqual({
      status: 'error',
      hasShown: false
    })
  })

  test('show after an error recovers', () => {
    const errored = liveChatReducer(initialLiveChatState, { type: 'error' })
    expect(liveChatReducer(errored, { type: 'show' })).toEqual({
      status: 'ready',
      hasShown: true
    })
  })

  test('a late error does not hide a working Messenger', () => {
    const ready = liveChatReducer(initialLiveChatState, { type: 'show' })
    expect(liveChatReducer(ready, { type: 'error' })).toBe(ready)
  })

  test('hide leaves the state alone', () => {
    expect(liveChatReducer(initialLiveChatState, { type: 'hide' })).toBe(
      initialLiveChatState
    )
  })
})

describe('isLiveChatDocument', () => {
  test('matches the chat document', () => {
    expect(isLiveChatDocument(INTERCOM_CHAT_BASE_URL)).toBe(true)
    expect(isLiveChatDocument(`${INTERCOM_CHAT_BASE_URL}/`)).toBe(true)
    expect(isLiveChatDocument(`${INTERCOM_CHAT_BASE_URL}#conversation`)).toBe(
      true
    )
  })

  test('rejects other pages', () => {
    expect(isLiveChatDocument('https://support.edge.app/')).toBe(false)
    expect(isLiveChatDocument('https://support.edge.app/hc/en-us')).toBe(false)
    expect(isLiveChatDocument('http://support.edge.app/edge-live-chat')).toBe(
      false
    )
    expect(
      isLiveChatDocument('https://support.edge.app.evil.com/edge-live-chat')
    ).toBe(false)
    expect(
      isLiveChatDocument('https://support.edge.app/edge-live-chat-other')
    ).toBe(false)
  })
})

describe('getLiveChatOpenWindowAction', () => {
  test('opens web, mail and phone links on the device', () => {
    expect(getLiveChatOpenWindowAction('https://edge.app')).toBe('external')
    expect(getLiveChatOpenWindowAction('http://example.com')).toBe('external')
    expect(getLiveChatOpenWindowAction('mailto:support@edge.app')).toBe(
      'external'
    )
    expect(getLiveChatOpenWindowAction('tel:+16197775688')).toBe('external')
  })

  test('blocks app and script schemes', () => {
    expect(getLiveChatOpenWindowAction('edge://pay')).toBe('block')
    expect(getLiveChatOpenWindowAction('intent://x#Intent;end')).toBe('block')
    expect(getLiveChatOpenWindowAction('javascript:alert(1)')).toBe('block')
  })
})

describe('getLiveChatNavAction', () => {
  describe('top frame (iOS isTopFrame true, or Android with no flag)', () => {
    const topFrame = [true, undefined]

    test('allows the chat document and blank documents', () => {
      for (const isTopFrame of topFrame) {
        for (const url of [
          INTERCOM_CHAT_BASE_URL,
          `${INTERCOM_CHAT_BASE_URL}/`,
          'about:blank',
          'about:srcdoc'
        ]) {
          expect(getLiveChatNavAction({ url, isTopFrame })).toBe('allow')
        }
      }
    })

    test('sends every other web, mail and phone link to the device', () => {
      for (const isTopFrame of topFrame) {
        for (const url of [
          'https://support.edge.app/',
          'https://support.edge.app/hc/en-us?chat=open',
          'https://www.intercom.com/intercom-link',
          'https://widget.intercom.io/widget/ourx4xix',
          'https://intercom.io.evil.com/',
          'http://example.com',
          'mailto:support@edge.app',
          'tel:+16197775688'
        ]) {
          expect(getLiveChatNavAction({ url, isTopFrame })).toBe('external')
        }
      }
    })

    test('blocks app and script schemes', () => {
      for (const isTopFrame of topFrame) {
        for (const url of [
          'edge://pay',
          'intent://x#Intent;end',
          'javascript:alert(1)',
          'data:text/html,hi'
        ]) {
          expect(getLiveChatNavAction({ url, isTopFrame })).toBe('block')
        }
      }
    })
  })

  describe('sub-frame (iOS only)', () => {
    test('loads Intercom frames and media embeds', () => {
      for (const url of [
        'https://intercom-sheets.com/sheet',
        'https://js.intercomcdn.com/frame.html',
        'https://www.youtube.com/embed/abc',
        'https://player.vimeo.com/video/1',
        'about:blank',
        'about:srcdoc'
      ]) {
        expect(
          getLiveChatNavAction({
            url,
            isTopFrame: false,
            navigationType: 'other'
          })
        ).toBe('allow')
      }
    })

    test('sends tapped links to the device, Intercom hosts included', () => {
      for (const url of [
        'https://example.com',
        'https://intercom-attachments-1.com/x',
        'https://www.intercom.com/x',
        'mailto:support@edge.app'
      ]) {
        expect(
          getLiveChatNavAction({
            url,
            isTopFrame: false,
            navigationType: 'click'
          })
        ).toBe('external')
      }
    })

    test('blocks app schemes', () => {
      expect(
        getLiveChatNavAction({
          url: 'edge://pay',
          isTopFrame: false,
          navigationType: 'click'
        })
      ).toBe('block')
      expect(
        getLiveChatNavAction({
          url: 'intent://x#Intent;end',
          isTopFrame: false,
          navigationType: 'other'
        })
      ).toBe('block')
    })
  })
})
