/**
 * @jest-environment node
 */
import { codeFromStatus, MasonError } from '@edge.app/mason'
import { COMMANDS, type ErrorCode } from '@edge.app/mason-types/testing'
import { describe, expect, it } from '@jest/globals'

import { commandFailure, makeFakeDevice, stepResult } from '../test/fakeDevice'
import {
  bareStatusOf,
  engineCodeOf,
  isCommandFailure,
  masonCodeOf
} from './device'

describe('isCommandFailure', () => {
  it("is true for the library's COMMAND_FAILED, whose result has the step's data and outputs", () => {
    const data = { matchPercentage: 90 }
    const outputs = ['outputs/3f2a91c0/home.png']
    const error = new MasonError(
      { code: 'COMMAND_FAILED', message: 'screenshot mismatch' },
      { result: stepResult('assertScreenshot', { data, outputs }) }
    )
    expect(isCommandFailure(error)).toBe(true)
    expect(error.result).toMatchObject({ data, outputs })
    const answered = MasonError.fromResponse(
      422,
      JSON.stringify({ error: { code: 'COMMAND_FAILED', message: 'gone' } })
    )
    expect(isCommandFailure(answered)).toBe(true)
    expect(engineCodeOf(answered)).toBe('COMMAND_FAILED')
  })

  it('is false for an answer that names no code, whose code is made up from its status', () => {
    for (const [status, code] of [
      [422, 'COMMAND_FAILED'],
      [501, 'UNSUPPORTED']
    ] as const) {
      for (const body of ['{"error":"no such thing"}', '<html/>', '']) {
        const error = MasonError.fromResponse(status, body)
        expect(masonCodeOf(error)).toBe(code)
        expect(engineCodeOf(error)).toBeUndefined()
        expect(isCommandFailure(error)).toBe(false)
      }
    }
  })

  it('tells an answer that names no code from one that does, as the library makes codes up', () => {
    for (let status = 300; status < 600; status++) {
      const bare = MasonError.fromResponse(status, '')
      expect([status, bare.code]).toEqual([status, codeFromStatus(status)])
      expect(bareStatusOf(bare)).toBe(status)
      expect(engineCodeOf(bare)).toBeUndefined()
    }
    // A refused HEAD, whose code came in a header:
    const head = MasonError.fromResponse(409, '', undefined, 'LEASE_EXPIRED')
    expect(bareStatusOf(head)).toBeUndefined()
    expect(engineCodeOf(head)).toBe('LEASE_EXPIRED')
    for (const error of [new Error('HTTP 409: x'), 'HTTP 409: x', undefined])
      expect(bareStatusOf(error)).toBeUndefined()
  })

  it('is false for every other code', () => {
    const codes: ErrorCode[] = [
      'CAPTURE_UNAVAILABLE',
      'DAEMON_UNAVAILABLE',
      'DEVICE_ERROR',
      'LEASE_EXPIRED',
      'UNSUPPORTED',
      'USAGE'
    ]
    for (const code of codes) {
      const error = MasonError.of(code, 'no')
      expect([code, isCommandFailure(error)]).toEqual([code, false])
      expect(masonCodeOf(error)).toBe(code)
    }
  })

  it('is false for any error that is not a MasonError', () => {
    const coded = Object.assign(new Error('x'), { code: 'COMMAND_FAILED' })
    const uncoded = Object.assign(new Error('x'), { name: 'MasonError' })
    for (const error of [coded, uncoded, new TypeError('x'), 'x', undefined]) {
      expect(isCommandFailure(error)).toBe(false)
      expect(masonCodeOf(error)).toBeUndefined()
    }
  })
})

describe('the fake device', () => {
  it('answers every command name, and any other through command()', async () => {
    const device = makeFakeDevice()
    for (const name of Object.keys(COMMANDS)) {
      expect([name, typeof (device as any)[name]]).toEqual([name, 'function'])
    }
    const added = await device.addMedia({ files: ['qr.png'] })
    expect(added).toMatchObject({ ok: true, type: 'addMedia' })
    await device.removeMedia()
    await device.command('brandNew', { speed: 2 })
    expect(device.log).toEqual([
      { command: 'addMedia', params: { files: ['qr.png'] } },
      { command: 'removeMedia', params: undefined },
      { command: 'brandNew', params: { speed: 2 } }
    ])
  })

  it('takes a bare value as the field it stands for', async () => {
    const device = makeFakeDevice({ screen: ['Home'] })
    await device.tapOn('Home', { timeout: 5 })
    await device.scrollUntilVisible('Home')
    await device.addMedia('qr.png')
    expect(device.log.map(row => row.params)).toEqual([
      { text: 'Home', timeout: 5 },
      { element: { text: 'Home' } },
      { files: 'qr.png' }
    ])
    await expect(device.tapOn('Gone')).rejects.toEqual(
      commandFailure('Gone is not visible')
    )
  })

  it('refuses a value for a command that takes none, as the library does', async () => {
    const device = makeFakeDevice()
    await expect((device as any).back({})).rejects.toThrow(
      'back takes no value'
    )
    expect(device.log).toEqual([])
  })

  it('is no thenable, and has no lease or id', async () => {
    const device = makeFakeDevice({
      bounds: { x: 0, y: 0, width: 390, height: 844 }
    })
    for (const name of ['then', 'release', 'renew', 'lease', 'detach', 'id']) {
      expect((device as any)[name]).toBeUndefined()
    }
    // An async function may answer it:
    expect(await Promise.resolve(device)).toBe(device)
    expect(await device.screenSize()).toEqual({ width: 390, height: 844 })
    expect(await makeFakeDevice().screenSize()).toBeUndefined()
  })
})
