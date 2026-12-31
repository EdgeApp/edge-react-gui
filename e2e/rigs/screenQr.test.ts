/**
 * @jest-environment node
 */
import { describe, expect, it } from '@jest/globals'
import { PNG } from 'pngjs'
import qrcodeGenerator from 'qrcode-generator'

import { ELEMENT_TIMEOUT_MS } from '../core/device'
import { CheckpointFailure, HarnessError } from '../core/result'
import { makeDeviceContext } from '../test/deviceContext'
import { makeFakeClock } from '../test/fakeClock'
import { type FakeDevice, makeFakeDevice } from '../test/fakeDevice'
import { QR_POLL_MS, readScreenQr } from './screenQr'

const MATCH = /^request-wallets\//
const TEXT = 'request-wallets/abcdefghij?name=Alice'
const OLD_TEXT = 'request-wallets/zyxwvutsrq?name=Alicia'

/** As long as a request's whole web link, with a long name in it. */
const LONG_TEXT = `request-wallets/${'4vJ9JU1bJJE96FWS'.repeat(
  4
)}?name=${encodeURIComponent('Zoë’s old phone & tablet')}`

/** With no filter, since choosing one for each row takes most of a minute. */
const encode = (png: PNG): Uint8Array => PNG.sync.write(png, { filterType: 0 })

/** A screen, dark but for a white square, `side` pixels wide, with the code. */
function drawScreen(
  text?: string,
  { width, height, side } = { width: 393, height: 852, side: 300 }
): Uint8Array {
  const png = new PNG({ width, height })
  png.data.fill(24)
  for (let at = 3; at < png.data.length; at += 4) png.data[at] = 255
  if (text == null) return encode(png)

  const qr = qrcodeGenerator(0, 'H')
  qr.addData(text)
  qr.make()
  // One light cell surrounds the code, as in the app's own `QrCode`:
  const cells = qr.getModuleCount() + 2
  const isLight = (column: number, row: number): boolean => {
    const isEdge =
      column === 0 || row === 0 || column === cells - 1 || row === cells - 1
    return isEdge || !qr.isDark(row - 1, column - 1)
  }
  // A cell is no whole number of pixels, as on a phone:
  const cellAt = (pixel: number): number => Math.floor((pixel * cells) / side)
  const left = Math.floor((width - side) / 2)
  const top = Math.floor((height - side) / 2)
  for (let y = 0; y < side; ++y) {
    for (let x = 0; x < side; ++x) {
      const at = ((top + y) * width + left + x) * 4
      png.data.fill(isLight(cellAt(x), cellAt(y)) ? 255 : 0, at, at + 3)
    }
  }
  return encode(png)
}

const blank = drawScreen()
const code = drawScreen(TEXT)
const oldCode = drawScreen(OLD_TEXT)

const looksAt = (device: FakeDevice): number =>
  device.steps().filter(step => step === 'screenshot').length

/** A clock on which one pause outlasts the wait, since each look is slow. */
function makeSlowClock(): ReturnType<typeof makeFakeClock> {
  const { clock, sleeps } = makeFakeClock()
  return {
    clock: {
      ...clock,
      sleep: async () => {
        await clock.sleep(ELEMENT_TIMEOUT_MS)
      }
    },
    sleeps
  }
}

describe('readScreenQr', () => {
  it('answers the code on the screen, and logs nothing', async () => {
    const device = makeFakeDevice({ screenshot: code })
    const logs: string[] = []
    const { clock, sleeps } = makeFakeClock()
    const ctx = makeDeviceContext(device, 'ios', logs)
    expect(await readScreenQr(ctx, { match: MATCH }, clock)).toBe(TEXT)
    expect(looksAt(device)).toBe(1)
    expect(sleeps).toEqual([])
    expect(logs).toEqual([])
  })

  it("reads a full link at a phone's own size", async () => {
    const screenshot = drawScreen(LONG_TEXT, {
      width: 1179,
      height: 2556,
      side: 700
    })
    const ctx = makeDeviceContext(makeFakeDevice({ screenshot }), 'ios')
    const { clock } = makeFakeClock()
    expect(await readScreenQr(ctx, { match: MATCH }, clock)).toBe(LONG_TEXT)
  })

  it('looks again while the modal is still sliding in', async () => {
    const device = makeFakeDevice({
      screenshots: [blank, blank],
      screenshot: code
    })
    const { clock, sleeps } = makeFakeClock()
    const ctx = makeDeviceContext(device, 'android')
    expect(await readScreenQr(ctx, { match: MATCH }, clock)).toBe(TEXT)
    expect(sleeps).toEqual([QR_POLL_MS, QR_POLL_MS])
  })

  it('looks again while the screen shows the code before', async () => {
    const device = makeFakeDevice({ screenshots: [oldCode], screenshot: code })
    const { clock, sleeps } = makeFakeClock()
    const ctx = makeDeviceContext(device)
    const wanted = { match: MATCH, not: OLD_TEXT }
    expect(await readScreenQr(ctx, wanted, clock)).toBe(TEXT)
    expect(sleeps).toEqual([QR_POLL_MS])
  })

  it('gives up on a screen without one', async () => {
    const { clock, sleeps } = makeSlowClock()
    const ctx = makeDeviceContext(makeFakeDevice({ screenshot: blank }))
    await expect(readScreenQr(ctx, { match: MATCH }, clock)).rejects.toThrow(
      new CheckpointFailure('The screen showed no QR code that can be read')
    )
    expect(sleeps.length).toBe(1)
  })

  it('gives up on another code, and does not quote it', async () => {
    const wrong = new CheckpointFailure(
      'The screen showed a QR code, but not the one asked for'
    )
    for (const wanted of [
      { match: /^share-wallets\// },
      { match: MATCH, not: TEXT }
    ]) {
      const { clock } = makeSlowClock()
      const ctx = makeDeviceContext(makeFakeDevice({ screenshot: code }))
      await expect(readScreenQr(ctx, wanted, clock)).rejects.toThrow(wrong)
    }
  })

  it('takes no picture for a spec without showsKeys: true', async () => {
    const device = makeFakeDevice({ screenshot: code })
    const refusal = new HarnessError('no showsKeys')
    const ctx = {
      ...makeDeviceContext(device),
      requireShowsKeys: () => {
        throw refusal
      }
    }
    await expect(readScreenQr(ctx, { match: MATCH })).rejects.toBe(refusal)
    expect(device.steps()).toEqual([])
  })
})
