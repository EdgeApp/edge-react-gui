import { describe, expect, it } from '@jest/globals'

import { DEVELOP_APP_ID } from '../core/appName'
import type { HierarchyNode } from '../core/device'
import type { Platform } from '../core/e2eSpec'
import { CheckpointFailure, HarnessError } from '../core/result'
import { makeDeviceContext } from '../test/deviceContext'
import { makeFakeClock } from '../test/fakeClock'
import {
  commandFailure,
  type FakeDevice,
  makeFakeDevice,
  stepResult
} from '../test/fakeDevice'
import { SCAM_WARNING } from './links'
import { openScanner, PICKER_SWIPES, scanPhoto, scanText } from './scan'

const SCANNER = 'scanModalTextInput'
const INPUT = 'textInputModal.textInput'
const AGREE = '^I understand and agree to the terms$'
const CONFIRM = 'Confirm & Finish'
const SOMEONES = 'Photo, May 4, 2024, 9:12 AM'

type Scene = 'wallets' | 'drawer' | 'warning' | 'scanner' | 'picker' | 'input'

interface Phone {
  device: FakeDevice
  scene: () => Scene
  picked: string[]
  /** Reads of the whole screen, or a picture of it, with the picker open. */
  peeks: string[]
}

interface PhoneOptions {
  platform?: Platform
  scene?: Scene
  /** The account has not scanned before. */
  warns?: boolean
  /** What Scan QR opens. */
  scanOpens?: Scene
  albumOpens?: Scene
  /** Whether the picker closes once an image is chosen. */
  comesBack?: boolean
  hasDone?: boolean
  /** The labels of the picker, newest first, three a row and three rows a screen. */
  library?: string[]
}

/** A phone with Edge's scanner on it, and the system's picker behind Album. */
function makePhone(options: PhoneOptions = {}): Phone {
  const {
    platform = 'ios',
    warns = false,
    scanOpens = warns ? 'warning' : 'scanner',
    albumOpens = 'picker',
    comesBack = true,
    hasDone = true,
    library = []
  } = options
  let scene = options.scene ?? 'wallets'
  let agreed = false
  let isChosen = false
  let scrolled = 0
  const picked: string[] = []
  const peeks: string[] = []
  const device = makeFakeDevice()
  const back = (): void => {
    if (comesBack) scene = 'scanner'
  }

  /** What each scene shows, and what a tap on it does. */
  const shown = (): Array<[string, () => void]> => {
    const nothing = (): void => {}
    switch (scene) {
      case 'wallets':
        return [['sideMenuButton', () => (scene = 'drawer')]]
      case 'drawer':
        return [
          ['Close drawer', nothing],
          ['Scan QR', () => (scene = scanOpens)]
        ]
      case 'warning':
        return [
          [SCAM_WARNING, nothing],
          ['I understand and agree to the terms', () => (agreed = true)],
          ...(agreed
            ? [[CONFIRM, () => (scene = 'scanner')] as [string, () => void]]
            : [])
        ]
      case 'scanner':
        return [
          ['\uea11, Album', () => (scene = albumOpens)],
          [SCANNER, () => (scene = 'input')]
        ]
      case 'input':
        return [
          [INPUT, nothing],
          ['Submit', () => (scene = 'wallets')]
        ]
      case 'picker':
        return [
          ['Cancel', nothing],
          ...(isChosen && hasDone
            ? [['Done', back] as [string, () => void]]
            : []),
          ...library
            .slice(scrolled, scrolled + 9)
            .map((label): [string, () => void] => [
              label,
              () => {
                picked.push(label)
                if (platform === 'ios') back()
                else isChosen = true
              }
            ])
        ]
    }
  }
  const find = (params: any): [string, () => void] => {
    const { text, id, element } = params
    const pattern = new RegExp(text ?? element?.text ?? `^${String(id)}$`)
    const found = shown().find(([label]) => pattern.test(label))
    if (found != null) return found
    throw commandFailure(
      `not found; closest on-screen texts: ${shown()
        .map(([label]) => label)
        .join(' | ')}`
    )
  }
  const record = (command: string, params?: unknown): void => {
    device.log.push({ command, params })
  }
  for (const name of [
    'tapOn',
    'assertVisible',
    'scrollUntilVisible',
    'swipe',
    'assertNotVisible'
  ] as const)
    device[name] = async (params: any) => {
      record(name, params)
      if (name === 'swipe') scrolled += 3
      else if (name !== 'assertNotVisible') {
        const [, tap] = find(params)
        if (name === 'tapOn') tap()
      }
      return stepResult(name)
    }
  device.hierarchy = async () => {
    if (scene === 'picker') peeks.push('hierarchy')
    const tree: HierarchyNode = {
      children: shown().map(([text]) => ({ text, id: text }))
    }
    return tree
  }
  device.screenshot = async () => {
    if (scene === 'picker') peeks.push('screenshot')
    return Uint8Array.from([])
  }
  device.foregroundApp = async () =>
    scene === 'picker' && platform === 'android' ? 'the picker' : DEVELOP_APP_ID
  return { device, scene: () => scene, picked, peeks }
}

const { clock } = makeFakeClock()

describe('openScanner', () => {
  it('opens the scanner from the side menu', async () => {
    const { device, scene } = makePhone()
    await openScanner(makeDeviceContext(device), 'phone', clock)
    expect(scene()).toBe('scanner')
  })

  it("accepts an account's first warning", async () => {
    const { device, scene } = makePhone({ warns: true })
    await openScanner(makeDeviceContext(device), 'phone', clock)
    expect(scene()).toBe('scanner')
    expect(device.steps()).toContain(`tapOn ${AGREE}`)
  })

  it('fails as the app does when neither opens', async () => {
    const { device } = makePhone({ scanOpens: 'wallets' })
    await expect(
      openScanner(makeDeviceContext(device), 'phone', clock)
    ).rejects.toThrow(
      new CheckpointFailure(
        'Scan QR opened neither the scanner nor its warning within 30 s'
      )
    )
  })
})

describe('scanPhoto', () => {
  const ours = (at: number): string => `Photo, March 14, 2041, 04:${10 + at}`
  const eleven = Array.from({ length: 11 }, (_, at) => ours(at))
  const image = (at: number): { name: string; mark: string } => ({
    name: `image${at}`,
    mark: `^${ours(at)}$`
  })
  /** What `scanPhoto` throws, if it does. */
  const scan = async (phone: Phone, platform: Platform, at = 0): Promise<any> =>
    await scanPhoto(
      makeDeviceContext(phone.device, platform),
      image(at),
      'phone',
      clock
    ).catch((error: unknown) => error)

  for (const platform of ['ios', 'android'] as Platform[]) {
    it(`picks only the image of the mark on ${platform}, the last of eleven too`, async () => {
      for (const at of [0, 10]) {
        const library = [...eleven, SOMEONES]
        const phone = makePhone({ platform, scene: 'scanner', library })
        expect(await scan(phone, platform, at)).toBeUndefined()
        expect(phone.picked).toEqual([ours(at)])
        expect(phone.scene()).toBe('scanner')
        expect(phone.peeks).toEqual([])
        const steps = phone.device.steps()
        expect(steps.includes('tapOn ^Done$')).toBe(platform === 'android')
      }
    })

    it(`stops after its swipes on ${platform}, quoting nothing of the picker`, async () => {
      const library = Array.from({ length: 40 }, () => SOMEONES)
      const phone = makePhone({ platform, scene: 'scanner', library })
      const error = await scan(phone, platform)
      expect(error).toEqual(
        new HarnessError('The image image0 is not in the picker')
      )
      expect(error).toBeInstanceOf(HarnessError)
      const steps = phone.device.steps()
      expect(steps.filter(step => step === 'swipe UP')).toHaveLength(
        PICKER_SWIPES[platform]
      )
      expect(phone.picked).toEqual([])
      expect(phone.peeks).toEqual([])
    })

    it(`fails as the app does on ${platform} when no picker opens or it stays`, async () => {
      const closed = makePhone({
        platform,
        scene: 'scanner',
        albumOpens: 'scanner'
      })
      expect(await scan(closed, platform)).toEqual(
        new CheckpointFailure("The scanner's Album opened no picker")
      )
      const stuck = makePhone({
        platform,
        scene: 'scanner',
        library: eleven,
        comesBack: false
      })
      const error = await scan(stuck, platform)
      expect(error).toBeInstanceOf(CheckpointFailure)
      expect(error.message).toBe(
        'The app did not come back from the picker with the image image0'
      )
    })
  }

  it('taps nothing when another app is in front', async () => {
    const phone = makePhone({ scene: 'scanner', library: eleven })
    phone.device.foregroundApp = async () => 'the home screen'
    expect(await scan(phone, 'ios')).toEqual(
      new CheckpointFailure(
        "No app in front within 15 s: the scan is not sent to a shared phone's other screens"
      )
    )
    expect(phone.device.steps()).toEqual([])
  })

  it('names the step when Album or Done is missing', async () => {
    const none = makePhone({ scene: 'wallets' })
    expect(await scan(none, 'ios')).toEqual(
      new CheckpointFailure("The scanner's Album could not be tapped")
    )
    const phone = makePhone({
      platform: 'android',
      scene: 'scanner',
      library: eleven,
      hasDone: false
    })
    expect(await scan(phone, 'android')).toEqual(
      new HarnessError('The picker offered no Done for the image image0')
    )
  })

  it("throws a phone's own error on at once", async () => {
    const phone = makePhone({ scene: 'scanner', library: eleven })
    const gone = new Error('PEER_UNAVAILABLE')
    phone.device.tapOn = async () => {
      throw gone
    }
    expect(await scan(phone, 'ios')).toBe(gone)
  })
})

describe('scanText', () => {
  it('types the text into the modal and submits it', async () => {
    const { device, scene } = makePhone({ scene: 'scanner' })
    await scanText(makeDeviceContext(device), 'a scanned text', 'phone')
    expect(device.inputs.map(({ text }) => text)).toEqual(['a scanned text'])
    expect(device.steps()).toEqual([
      `tapOn ${SCANNER}`,
      `tapOn ${INPUT}`,
      'inputText a scanned text',
      'tapOn ^Submit$',
      'waitForAnimationToEnd'
    ])
    expect(scene()).toBe('wallets')
  })
})
