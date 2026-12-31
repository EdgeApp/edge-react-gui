/**
 * @jest-environment node
 */
import { describe, expect, it } from '@jest/globals'
import { PNG } from 'pngjs'
import qrcodeGenerator from 'qrcode-generator'

import { ELEMENT_TIMEOUT_MS } from '../core/device'
import { CheckpointFailure } from '../core/result'
import { makeDeviceContext } from '../test/deviceContext'
import { makeFakeClock } from '../test/fakeClock'
import { type FakeDevice, makeFakeDevice } from '../test/fakeDevice'
import { QR_POLL_MS, readScreenQr } from './screenQr'

const TEXT = 'request-wallets/abcdefghij?name=Alice'

/** An iPhone's screen, dark but for a white square with the code in it. */
function drawScreen(text?: string): Uint8Array {
  const width = 393
  const height = 852
  const png = new PNG({ width, height })
  const qr = qrcodeGenerator(0, 'H')
  qr.addData(text ?? '')
  qr.make()
  const cells = qr.getModuleCount() + 2
  const scale = Math.floor(300 / cells)
  const isLight = (x: number, y: number): boolean => {
    if (text == null) return false
    const column = Math.floor((x - 46) / scale)
    const row = Math.floor((y - 300) / scale)
    if (column < 0 || column >= cells || row < 0 || row >= cells) return false
    // One light cell surrounds the code, as in the app's own `QrCode`:
    const isEdge =
      column === 0 || row === 0 || column === cells - 1 || row === cells - 1
    return isEdge || !qr.isDark(row - 1, column - 1)
  }
  for (let y = 0; y < height; ++y) {
    for (let x = 0; x < width; ++x) {
      const at = (y * width + x) * 4
      png.data.fill(isLight(x, y) ? 255 : 24, at, at + 3)
      png.data[at + 3] = 255
    }
  }
  return PNG.sync.write(png)
}

const blank = drawScreen()
const code = drawScreen(TEXT)

const looksAt = (device: FakeDevice): number =>
  device.steps().filter(step => step === 'screenshot').length

describe('readScreenQr', () => {
  it('answers the code on the screen, and logs nothing', async () => {
    const device = makeFakeDevice({ screenshot: code })
    const logs: string[] = []
    const { clock, sleeps } = makeFakeClock()
    const ctx = makeDeviceContext(device, 'ios', logs)
    expect(await readScreenQr(ctx, undefined, clock)).toBe(TEXT)
    expect(looksAt(device)).toBe(1)
    expect(sleeps).toEqual([])
    expect(logs).toEqual([])
  })

  it('looks again while the modal is still sliding in', async () => {
    const device = makeFakeDevice({
      screenshots: [blank, blank],
      screenshot: code
    })
    const { clock, sleeps } = makeFakeClock()
    const ctx = makeDeviceContext(device, 'android')
    expect(await readScreenQr(ctx, undefined, clock)).toBe(TEXT)
    expect(sleeps).toEqual([QR_POLL_MS, QR_POLL_MS])
  })

  it('gives up on a screen without one', async () => {
    const { clock, sleeps } = makeFakeClock()
    const ctx = makeDeviceContext(makeFakeDevice({ screenshot: blank }))
    // Fewer looks than the real clock would take, since each one is slow here:
    const slow = {
      ...clock,
      sleep: async () => {
        await clock.sleep(ELEMENT_TIMEOUT_MS)
      }
    }
    await expect(readScreenQr(ctx, undefined, slow)).rejects.toThrow(
      new CheckpointFailure('The screen showed no QR code that can be read')
    )
    expect(sleeps.length).toBe(1)
  })
})
