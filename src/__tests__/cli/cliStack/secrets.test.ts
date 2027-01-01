import { beforeEach, describe, expect, it } from '@jest/globals'
import { base64 } from 'rfc4648'

import { isSecretField, Secrets } from '../../../../scripts/cliStack/secrets'

let secrets: Secrets
beforeEach(() => {
  secrets = new Secrets()
})

describe('hide', () => {
  it('hides what it made, by value', () => {
    const password = secrets.makePassword()
    const answer = secrets.makeAnswer()
    expect(secrets.hide(`say ${password}, then ${answer}.`)).toBe(
      'say <password>, then <recovery answer>.'
    )
  })

  it('hides a secret that holds another whole', () => {
    secrets.remember('key', 'abcdefgh')
    secrets.remember('seed', 'xx abcdefgh yy')
    expect(secrets.hide('xx abcdefgh yy | abcdefgh')).toBe('<seed> | <key>')
  })

  it('hides a value as JSON quotes it', () => {
    const keys = '{"dataKey":"abc"}'
    secrets.remember('keys', keys)
    expect(secrets.hide(JSON.stringify({ body: keys }))).toBe(
      '{"body":"<keys>"}'
    )
  })

  it('hides fields by name, and leaves the public ones', () => {
    const text = JSON.stringify(
      { otpKey: 'a"b', publicKey: 'xpub', pin: 1234, name: 'x', syncKey: 'k' },
      null,
      2
    )
    expect(JSON.parse(secrets.hide(text.replace('1234', '"1234"')))).toEqual({
      otpKey: '<hidden>',
      publicKey: 'xpub',
      pin: '<hidden>',
      name: 'x',
      syncKey: '<hidden>'
    })
    expect(secrets.hide('{"pin": 1234} pin=5678')).toBe(
      '{"pin": <hidden>} pin=<hidden>'
    )
    expect(secrets.hide('{\\"loginKey\\":\\"abc\\",\\"id\\":\\"1\\"}')).toBe(
      '{\\"loginKey\\":\\"<hidden>\\",\\"id\\":\\"1\\"}'
    )
  })

  it('hides session ids', () => {
    expect(secrets.hide('GET /account/sess_Ab12/sync')).toBe(
      'GET /account/sess_<hidden>/sync'
    )
  })
})

describe('isSecretField', () => {
  it('knows keys and credentials from other names', () => {
    const names = ['password', 'ethereumMnemonic', 'bitcoinKey', 'voucherAuth']
    expect(names.filter(isSecretField)).toEqual(names)
    const others = ['tokenId', 'walletId', 'publicKey', 'username', 'keys']
    expect(others.filter(isSecretField)).toEqual([])
  })
})

describe('rememberFields', () => {
  it('remembers the secret fields of an answer, at any depth', () => {
    secrets.rememberFields({
      keys: [{ bitcoinKey: 'some seed words', format: 'bip49 format' }],
      pin: '4821',
      otpKey: null,
      token: 'short'
    })
    expect(secrets.find('some seed words, bip49 format, short')).toEqual([
      'bitcoinKey'
    ])
    expect(secrets.find('{"pin":"4821"}')).toEqual(['PIN'])
  })

  it('remembers a session id, but not one cut short', () => {
    secrets.rememberFields([{ sessionId: 'sess_abcde…' }])
    expect(secrets.find('GET /account/sess_abcde… refused')).toEqual([])
    secrets.rememberFields({ sessionId: 'sess_abcdefghijklm' })
    expect(secrets.find('GET /account/sess_abcdefghijklm')).toEqual([
      'sessionId'
    ])
  })
})

describe('rememberFields, for storage keys', () => {
  it('knows them in base16 too', () => {
    const syncKey = base64.stringify(new Uint8Array(32).fill(171))
    secrets.rememberFields({ syncKey, dataKey: 'not base64 at all' })
    expect(secrets.find(`x${'ab'.repeat(32)}x`)).toEqual(['syncKey'])
    expect(secrets.hide('ab'.repeat(32))).toBe('<syncKey>')
    expect(secrets.find('not base64 at all')).toEqual(['dataKey'])
  })
})

describe('inArgument', () => {
  it('finds a secret anywhere, and a PIN only as a whole value', () => {
    secrets.remember('seed', 'some seed words')
    secrets.rememberPin('4821')
    expect(secrets.inArgument('--text=x some seed words')).toBe('seed')
    expect(secrets.inArgument('--pin=4821')).toBe('PIN')
    expect(secrets.inArgument('4821')).toBe('PIN')
    expect(secrets.inArgument('--native-amount=48210')).toBeUndefined()
  })

  it('will not remember what is too short to find', () => {
    expect(() => {
      secrets.remember('password', 'abc')
    }).toThrow('too short')
  })
})

describe('find', () => {
  it('finds a planted password, seed and PIN, and names no value', () => {
    const password = secrets.makePassword()
    const pin = secrets.makePin()
    secrets.remember('seed', 'some seed words')
    expect(secrets.find(`x${password}x`)).toEqual(['password'])
    expect(secrets.find('a some seed words b')).toEqual(['seed'])
    expect(secrets.find(`{\\"newPin\\": \\"${pin}\\"}`)).toEqual(['PIN'])
    expect(secrets.find(`?pin=${pin}&x`)).toEqual(['PIN'])
    // Four digits on their own are no PIN:
    expect(
      secrets.find(`took ${pin} ms, {"port": ${pin}}, pin=${pin}0`)
    ).toEqual([])
  })
})
