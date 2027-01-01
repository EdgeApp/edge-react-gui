import { describe, expect, it } from '@jest/globals'

import { DEVELOP_APP_ID } from '../core/appName'
import type { CliOptions, CliResult } from '../core/cliCalls'
import type { EdgeE2eContext } from '../core/context'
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
import { cliAnswer } from '../test/fakePeer'
import { SCAM_WARNING } from './links'
import {
  MISSING_QR,
  openScanner,
  payeeWallets,
  PICKER_SWIPES,
  scanPhoto,
  scanPhotoWithoutCode,
  scanText
} from './scan'

const SCANNER = 'scanModalTextInput'
const INPUT = 'textInputModal.textInput'
const AGREE = '^I understand and agree to the terms$'
const CONFIRM = 'Confirm & Finish'
const SOMEONES = 'Photo, May 4, 2024, 9:12 AM'
/** How wide and high a picture is in the picker's grid. */
const CELL = 130

type Scene = 'wallets' | 'drawer' | 'warning' | 'scanner' | 'picker' | 'input'

interface Phone {
  device: FakeDevice
  scene: () => Scene
  picked: string[]
  /** Reads of the whole screen, or a picture of it, with the picker open. */
  peeks: string[]
  /** How often the whole screen was read. */
  reads: () => number
}

interface PhoneOptions {
  platform?: Platform
  scene?: Scene
  /** The account has not scanned before. */
  warns?: boolean
  /** What Scan QR opens. */
  scanOpens?: Scene
  albumOpens?: Scene
  /**
   * Whether the app closes the picker once an image is chosen. An iPhone's
   * that stays open then shows none of the library here, for the case without
   * the image; what a real one shows then is not known.
   */
  comesBack?: boolean
  hasDone?: boolean
  /** The taps on an image that the picker loses. */
  lostTaps?: number
  /** What the scanner's field makes of the text typed in it. */
  mistype?: (text: string) => string
  /** What Mason answers that the scanner's field holds, if not what it does. */
  fieldSaid?: string
  /** The scanner says that the image chosen holds no code. */
  toasts?: boolean
  /** The openings of the picker that show none of the library. */
  blankOpenings?: number
  /** Whether `back` closes the picker. */
  hasBack?: boolean
  /** A tap on the center of an image in the picker's bottom row does nothing. */
  isFootCovered?: boolean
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
    lostTaps = 0,
    toasts = false,
    mistype = text => text,
    fieldSaid,
    blankOpenings = 0,
    hasBack = true,
    isFootCovered = false,
    library = []
  } = options
  let scene = options.scene ?? 'wallets'
  let agreed = false
  let isChosen = false
  let isTaken = false
  let lost = 0
  let scrolled = 0
  let openings = 0
  let typed = ''
  let reads = 0
  const picked: string[] = []
  const peeks: string[] = []
  const device = makeFakeDevice()
  const back = (): void => {
    if (comesBack) scene = 'scanner'
  }

  /** What each scene shows, and what a tap on it does. */
  const shown = (tapY?: number): Array<[string, () => void]> => {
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
          [
            '\uea11, Album',
            () => {
              scene = albumOpens
              scrolled = 0
              isTaken = false
              openings++
            }
          ],
          [SCANNER, () => (scene = 'input')],
          ...(toasts && picked.length > 0
            ? [[MISSING_QR, nothing] as [string, () => void]]
            : [])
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
          ...(openings > blankOpenings && !isTaken ? library : [SOMEONES])
            .slice(scrolled, scrolled + 9)
            .map((label, place): [string, () => void] => [
              label,
              () => {
                const isAtTop = tapY != null && tapY < CELL / 4
                if (isFootCovered && place >= 6 && !isAtTop) return
                if (lost++ < lostTaps) return
                picked.push(label)
                if (platform === 'ios') {
                  isTaken = true
                  back()
                } else isChosen = true
              }
            ])
        ]
    }
  }
  const find = (params: any): [string, () => void] => {
    const { text, id, element, point } = params
    // Beside a selector, a point counts from the corner of what it finds:
    const tapY = point == null ? undefined : Number(point.split(', ')[1])
    const pattern = new RegExp(text ?? element?.text ?? `^${String(id)}$`)
    const found = shown(tapY).find(([label]) => pattern.test(label))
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
      else if (name === 'assertNotVisible') {
        const isShown = shown().some(([label]) =>
          new RegExp(params.text).test(label)
        )
        if (isShown) throw commandFailure(`still there, beside ${SOMEONES}`)
      } else {
        if (scene === 'picker' && params.optional === true) {
          const place = library
            .slice(scrolled, scrolled + 9)
            .findIndex(label => new RegExp(params.text).test(label))
          if (place < 0 || openings <= blankOpenings) return stepResult(name)
          const bounds = {
            x: CELL * (place % 3),
            y: CELL * Math.floor(place / 3),
            width: CELL,
            height: CELL
          }
          const element = { text: '', bounds, visible: true, enabled: true }
          return { ...stepResult(name), element }
        }
        if (
          params.optional === true &&
          !shown().some(([label]) => label === params.id)
        )
          return stepResult(name)
        const [, tap] = find(params)
        if (name === 'tapOn') tap()
        if (params.id === INPUT) {
          const element = {
            text: fieldSaid ?? typed,
            bounds: { x: 0, y: 0, width: 100, height: 20 },
            visible: true,
            enabled: true
          }
          return { ...stepResult(name), element }
        }
      }
      return stepResult(name)
    }
  device.hierarchy = async () => {
    reads++
    if (scene === 'picker') peeks.push('hierarchy')
    const tree: HierarchyNode = {
      children: shown().map(([text]) => ({
        text: text === INPUT ? typed : text,
        id: text
      }))
    }
    return tree
  }
  device.back = async () => {
    record('back')
    if (scene !== 'picker') scene = 'wallets'
    else if (hasBack) scene = 'scanner'
    return stepResult('back')
  }
  const { inputText } = device
  device.inputText = async (params: any) => {
    const text: string = params.text
    typed = mistype(text)
    return await inputText(params)
  }
  device.screenshot = async () => {
    if (scene === 'picker') peeks.push('screenshot')
    return Uint8Array.from([])
  }
  device.foregroundApp = async () =>
    scene === 'picker' && platform === 'android' ? 'the picker' : DEVELOP_APP_ID
  return { device, scene: () => scene, picked, peeks, reads: () => reads }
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

  it("picks an image in the bottom row of an iPhone's picker, near its top", async () => {
    for (const at of [0, 8]) {
      const phone = makePhone({
        scene: 'scanner',
        library: eleven,
        isFootCovered: true
      })
      expect(await scan(phone, 'ios', at)).toBeUndefined()
      expect(phone.picked).toEqual([ours(at)])
      expect(phone.peeks).toEqual([])
    }
  })

  it("taps an image at its center once an iPhone's picker was swiped, by its mark", async () => {
    const pointOf = async (library: string[]): Promise<unknown[]> => {
      const phone = makePhone({ scene: 'scanner', library })
      expect(await scan(phone, 'ios')).toBeUndefined()
      expect(phone.picked).toEqual([ours(0)])
      return phone.device.log
        .filter(
          ({ command, params }: any) =>
            command === 'tapOn' && params.text === image(0).mark
        )
        .map(({ params }: any) => params.point)
    }
    expect(await pointOf([ours(0)])).toEqual([`${CELL / 2}, ${CELL / 10}`])
    // It is below the first nine, so one swipe up:
    expect(await pointOf([...Array(9).fill(SOMEONES), ours(0)])).toEqual([
      undefined
    ])
  })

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
        // By its mark, never by a point alone, which could be on another picture:
        expect(
          phone.device.log.filter(
            ({ params }: any) => params?.point != null && params.text == null
          )
        ).toEqual([])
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
      // Android's is opened twice:
      const openings = platform === 'android' ? 2 : 1
      expect(steps.filter(step => step === 'tapOn Album')).toHaveLength(
        openings
      )
      expect(steps.filter(step => step === 'swipe UP')).toHaveLength(
        PICKER_SWIPES[platform] * openings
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
      // One look on an iPhone, which waits by itself and ends as it goes:
      expect(
        stuck.device.steps().filter(step => step.startsWith('assertNotVisible'))
      ).toEqual(platform === 'ios' ? ['assertNotVisible ^Cancel$'] : [])
      expect(error).toBeInstanceOf(CheckpointFailure)
      expect(error.message).toBe(
        'The app did not come back from the picker with the image image0'
      )
    })
  }

  it("blames the tap when an iPhone's picker still has the image, and taps once", async () => {
    const phone = makePhone({
      scene: 'scanner',
      library: [...eleven, SOMEONES],
      lostTaps: 1
    })
    const error = await scan(phone, 'ios')
    expect(error).toBeInstanceOf(HarnessError)
    expect(error.message).toBe(
      'The picker is still open with the image image0 in it: the tap picked nothing, or the app did not close the picker'
    )
    expect(phone.picked).toEqual([])
    expect(phone.peeks).toEqual([])
    const taps = phone.device
      .steps()
      .filter(step => step === `tapOn ${image(0).mark}`)
    expect(taps).toHaveLength(1)
  })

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

  it.each([
    [2, 1],
    [3, 0]
  ])(
    "after %i taps that Android's picker lost, picks %i",
    async (lostTaps, count) => {
      const phone = makePhone({
        platform: 'android',
        scene: 'scanner',
        library: eleven,
        lostTaps
      })
      const error = await scan(phone, 'android')
      expect(phone.picked).toEqual(Array(count).fill(ours(0)))
      if (count === 1) expect(error).toBeUndefined()
      else
        expect(error).toEqual(
          new HarnessError('The picker offered no Done for the image image0')
        )
      // Nothing reads the picker's screen whole, which is somebody's:
      expect(phone.peeks).toEqual([])
    }
  )

  describe("Android's picker without the image", () => {
    const NOT_THERE = new HarnessError('The image image0 is not in the picker')
    const PICKER = 'the picker'
    /** Scans on a phone whose `foregroundApp` may answer something else. */
    const run = async (
      options: PhoneOptions,
      front?: (scene: Scene, asked: number) => string | undefined
    ): Promise<{ phone: Phone; error: any; logs: string[] }> => {
      const phone = makePhone({
        platform: 'android',
        scene: 'scanner',
        library: eleven,
        ...options
      })
      let asked = 0
      if (front != null)
        phone.device.foregroundApp = async () => front(phone.scene(), ++asked)
      const ctx = makeDeviceContext(phone.device, 'android')
      const logs: string[] = []
      ctx.log = line => {
        logs.push(line)
      }
      const error = await scanPhoto(ctx, image(0), 'phone', clock).catch(
        (error: unknown) => error
      )
      expect(phone.peeks).toEqual([])
      return { phone, error, logs }
    }
    const count = (phone: Phone, step: string): number =>
      phone.device.steps().filter(each => each.trim() === step).length

    it('is closed and opened once more, and says so', async () => {
      const { phone, error, logs } = await run({ blankOpenings: 1 })
      expect(error).toBeUndefined()
      expect(phone.picked).toEqual([ours(0)])
      expect(count(phone, 'back')).toBe(1)
      expect(count(phone, 'tapOn Album')).toBe(2)
      expect(logs).toEqual([
        'the picker: no image0, with the picker in front; opening it again',
        'the picker: image0 was there the second time'
      ])
    })

    it('is opened no third time', async () => {
      const { phone, error, logs } = await run({ blankOpenings: 2 })
      expect(error).toBeInstanceOf(HarnessError)
      expect(error).toEqual(NOT_THERE)
      expect(count(phone, 'back')).toBe(1)
      expect(count(phone, 'tapOn Album')).toBe(2)
      expect(logs).toEqual([
        'the picker: no image0, with the picker in front; opening it again',
        'the picker: no image0 the second time, with the picker in front'
      ])
    })

    it.each<[string, string | undefined, string]>([
      ['the home screen', 'the launcher', 'the launcher'],
      ['nothing the phone names', undefined, 'an unknown app']
    ])(
      'opened again, blames the app only for another app in front: %s',
      async (_, second, said) => {
        let isBack = false
        const { phone, error, logs } = await run(
          { blankOpenings: 2 },
          (scene, asked) => {
            if (scene === 'picker') return isBack ? second : PICKER
            isBack = asked > 1
            return DEVELOP_APP_ID
          }
        )
        expect(error).toBeInstanceOf(
          second == null ? HarnessError : CheckpointFailure
        )
        expect(error.message).toBe(
          second == null ? NOT_THERE.message : NOT_BACK
        )
        expect(count(phone, 'tapOn Album')).toBe(2)
        expect(logs[1]).toBe(
          `the picker: no image0 the second time, with ${said} in front`
        )
      }
    )

    it.each<[string, string | undefined]>([
      ['the picker', PICKER],
      ['the scanner', DEVELOP_APP_ID],
      ['nothing the phone names', undefined]
    ])(
      'opened again, blames no app for a system prompt that gives way to %s',
      async (_, after) => {
        const PROMPT = 'the system'
        let isBack = false
        let prompts = 0
        const { error, logs } = await run(
          { blankOpenings: 2 },
          (scene, asked) => {
            if (scene === 'picker') {
              if (!isBack) return PICKER
              return ++prompts <= 10 ? PROMPT : after
            }
            isBack = asked > 1
            return DEVELOP_APP_ID
          }
        )
        expect(error).toBeInstanceOf(HarnessError)
        expect(error).toEqual(NOT_THERE)
        expect(prompts).toBeGreaterThan(10)
        expect(logs[1]).toBe(
          `the picker: no image0 the second time, with ${PROMPT} in front`
        )
      }
    )

    it('opened again, blames no app when the scanner is in front', async () => {
      // The second picker is seen to open, and closes during the look:
      let isBack = false
      let isSeen = false
      const { phone, error, logs } = await run(
        { blankOpenings: 2 },
        (scene, asked) => {
          if (scene === 'picker') {
            if (isSeen) return DEVELOP_APP_ID
            isSeen = isBack
            return PICKER
          }
          isBack = asked > 1
          return DEVELOP_APP_ID
        }
      )
      expect(error).toBeInstanceOf(HarnessError)
      expect(error).toEqual(NOT_THERE)
      expect(count(phone, 'tapOn Album')).toBe(2)
      expect(logs[1]).toBe(
        `the picker: no image0 the second time, with ${DEVELOP_APP_ID} in front`
      )
    })

    it.each<[string, string | undefined, number]>([
      ['was unknown', undefined, 6],
      ['was the scanner', DEVELOP_APP_ID, 5]
    ])(
      'opened again, blames no app when what was in front the first time %s',
      async (_, first, lastBefore) => {
        // Asked before Album, whether the picker opened, for the log (twice
        // when unknown), once more, before Album again, and then the picker:
        const { phone, error, logs } = await run(
          { albumOpens: 'scanner' },
          (_, asked) =>
            asked === 2
              ? undefined
              : asked === 3 || (asked === 4 && first == null)
              ? first
              : asked <= lastBefore
              ? DEVELOP_APP_ID
              : PICKER
        )
        expect(error).toBeInstanceOf(HarnessError)
        expect(error).toEqual(NOT_THERE)
        expect(count(phone, 'tapOn Album')).toBe(2)
        expect(logs[1]).toBe(
          'the picker: no image0 the second time, with the picker in front'
        )
      }
    )

    it('blames no app when the back failed', async () => {
      const phone = makePhone({
        platform: 'android',
        scene: 'scanner',
        library: eleven,
        blankOpenings: 1
      })
      phone.device.back = async () => {
        throw commandFailure('no back')
      }
      const error = await scan(phone, 'android')
      expect(error).toBeInstanceOf(HarnessError)
      expect(error).toEqual(NOT_THERE)
      expect(count(phone, 'tapOn Album')).toBe(1)
    })

    const NOT_BACK =
      'The app did not come back from the picker, which did not show the image image0'

    it("is the app's failure when the app does not come back from it", async () => {
      const { phone, error } = await run({ blankOpenings: 1, hasBack: false })
      expect(error).toBeInstanceOf(CheckpointFailure)
      expect(error.message).toBe(NOT_BACK)
      expect(count(phone, 'tapOn Album')).toBe(1)
    })

    it("is the app's failure when the app died and the home screen is there", async () => {
      const { phone, error } = await run({ blankOpenings: 1 }, (_, asked) =>
        asked === 1 ? DEVELOP_APP_ID : 'the launcher'
      )
      expect(error).toBeInstanceOf(CheckpointFailure)
      expect(error.message).toBe(NOT_BACK)
      expect(count(phone, 'tapOn Album')).toBe(1)
    })

    it('blames no app when the phone stops saying what is in front', async () => {
      // It names the picker for the log, and nothing once that was closed:
      const { phone, error } = await run({ blankOpenings: 1 }, (_, asked) =>
        asked === 1 ? DEVELOP_APP_ID : asked <= 3 ? PICKER : undefined
      )
      expect(error).toBeInstanceOf(HarnessError)
      expect(error).toEqual(NOT_THERE)
      expect(count(phone, 'back')).toBe(1)
    })

    it('gets no back while the phone does not say what is in front', async () => {
      const { phone, error, logs } = await run(
        { blankOpenings: 1 },
        // The scanner is in front for the first tap only:
        (scene, asked) => (asked === 1 ? DEVELOP_APP_ID : undefined)
      )
      expect(error).toBeInstanceOf(HarnessError)
      expect(error).toEqual(NOT_THERE)
      expect(count(phone, 'back')).toBe(0)
      expect(logs).toEqual([
        'the picker: no image0, with an unknown app in front; opening it again'
      ])
    })

    it('blames no app for a picker that it did not send back', async () => {
      // The phone says what is in front only after the look for the log:
      const { phone, error } = await run({ blankOpenings: 1 }, (_, asked) =>
        asked === 1 ? DEVELOP_APP_ID : asked <= 4 ? undefined : PICKER
      )
      expect(error).toBeInstanceOf(HarnessError)
      expect(error).toEqual(NOT_THERE)
      expect(count(phone, 'back')).toBe(0)
    })

    it('gets its back when the phone says it on the second ask', async () => {
      // Asked before Album, after the first look, and then for the log:
      const { phone, error } = await run({ blankOpenings: 1 }, (scene, asked) =>
        asked === 3 ? undefined : scene === 'picker' ? PICKER : DEVELOP_APP_ID
      )
      expect(error).toBeUndefined()
      expect(count(phone, 'back')).toBe(1)
    })

    it('gets no back when the scanner is in front after all', async () => {
      // Album's tap was lost, and the phone did not say so at first:
      const { phone, error } = await run(
        { albumOpens: 'scanner' },
        (scene, asked) => (asked === 2 ? undefined : DEVELOP_APP_ID)
      )
      expect(error).toEqual(
        new CheckpointFailure("The scanner's Album opened no picker")
      )
      expect(count(phone, 'back')).toBe(0)
      expect(count(phone, 'tapOn Album')).toBe(2)
    })

    it("throws a phone's own error on while it closes", async () => {
      const gone = new Error('PEER_UNAVAILABLE')
      const { error } = await run({ blankOpenings: 1 }, (scene, asked) => {
        if (asked === 4) throw gone
        return scene === 'picker' ? PICKER : DEVELOP_APP_ID
      })
      expect(error).toBe(gone)
    })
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

describe('scanPhotoWithoutCode', () => {
  const label = 'Photo, March 14, 2041, 04:21'
  const image = { name: 'plain', mark: `^${label}$` }
  const scan = async (phone: Phone, platform: Platform): Promise<any> =>
    await scanPhotoWithoutCode(
      makeDeviceContext(phone.device, platform),
      image,
      'phone',
      clock
    ).catch((error: unknown) => error)

  for (const platform of ['ios', 'android'] as Platform[]) {
    it(`looks for the toast right after the pick on ${platform}`, async () => {
      const phone = makePhone({
        platform,
        scene: 'scanner',
        library: [label, SOMEONES],
        toasts: true
      })
      expect(await scan(phone, platform)).toBeUndefined()
      expect(phone.picked).toEqual([label])
      expect(phone.peeks).toEqual([])
      expect(phone.device.steps().slice(-2)).toEqual([
        platform === 'ios' ? `tapOn ${image.mark}` : 'tapOn ^Done$',
        `assertVisible ${MISSING_QR}`
      ])
    })

    it(`fails as the app does on ${platform} without the toast`, async () => {
      const phone = makePhone({
        platform,
        scene: 'scanner',
        library: [label, SOMEONES],
        // The picker still shows other people's pictures:
        comesBack: false
      })
      const error = await scan(phone, platform)
      expect(error).toBeInstanceOf(CheckpointFailure)
      expect(error.message).toBe(
        `The scanner did not say "${MISSING_QR}" of the image plain`
      )
    })
  }
})

describe('scanPhotoWithoutCode on an iPhone', () => {
  it('blames the tap when the picker still has the image', async () => {
    const label = 'Photo, March 14, 2041, 04:21'
    const phone = makePhone({
      scene: 'scanner',
      library: [label, SOMEONES],
      lostTaps: 1,
      toasts: true
    })
    const error: any = await scanPhotoWithoutCode(
      makeDeviceContext(phone.device, 'ios'),
      { name: 'plain', mark: `^${label}$` },
      'phone',
      clock
    ).catch((error: unknown) => error)
    expect(error).toBeInstanceOf(HarnessError)
    expect(error.message).toBe(
      'The picker is still open with the image plain in it: the tap picked nothing, or the app did not close the picker'
    )
    expect(phone.peeks).toEqual([])
  })
})

describe('payeeWallets', () => {
  const PLUGINS = 'abcdefgh'.split('')
  interface Peer {
    ctx: EdgeE2eContext
    calls: Array<{ args: string[]; opts?: CliOptions }>
  }
  const makePeer = (results: object[]): Peer => {
    const calls: Peer['calls'] = []
    const cli = async (
      args: string[],
      opts?: CliOptions
    ): Promise<CliResult> => {
      calls.push({ args, opts })
      const answer =
        args[0] === 'get-addresses'
          ? { addresses: [{ publicAddress: `address of ${args[1]}` }] }
          : args[0] === 'create-currency-wallets'
          ? { results }
          : {}
      return { ...cliAnswer(answer), json: answer }
    }
    return { ctx: { cli } as unknown as EdgeE2eContext, calls }
  }
  const made = PLUGINS.map(id => ({ ok: true, wallet: { id: `id-${id}` } }))

  it('makes eight wallets in one call, and answers the address of each', async () => {
    const { ctx, calls } = makePeer(made)
    const payees = await payeeWallets(ctx, PLUGINS)
    expect(Object.keys(payees)).toEqual(PLUGINS)
    expect(payees.c).toEqual({
      name: 'Payee c',
      address: 'address of --wallet-id=id-c'
    })
    expect(calls).toHaveLength(9)
    expect(calls[0].args).toEqual([
      'create-currency-wallets',
      '--create-wallets=@env'
    ])
    const { EDGE_CLI_CREATE_WALLETS = '' } = calls[0].opts?.env ?? {}
    expect(JSON.parse(EDGE_CLI_CREATE_WALLETS)).toEqual(
      PLUGINS.map(id => ({ walletType: `wallet:${id}`, name: `Payee ${id}` }))
    )
  })

  it('turns a token on in its wallet, and syncs that wallet', async () => {
    const { ctx, calls } = makePeer(made)
    await payeeWallets(ctx, PLUGINS, { b: 'token1' })
    expect(calls).toHaveLength(11)
    expect(calls.slice(3, 5).map(({ args }) => args)).toEqual([
      ['change-enabled-token-ids', '--wallet-id=id-b', '--token-ids=token1'],
      ['wallet-sync', '--wallet-id=id-b']
    ])
  })

  const refusal = (error: string, code: string, status: number): object => ({
    ok: false,
    error,
    code,
    status
  })
  const OFFLINE = refusal('getaddrinfo ENOTFOUND', 'NETWORK_ERROR', 503)

  it('is a harness error when the network gave the refused wallets no answer', async () => {
    const results: object[] = [...made]
    results[1] = OFFLINE
    results[4] = OFFLINE
    const { ctx, calls } = makePeer(results)
    await expect(payeeWallets(ctx, PLUGINS)).rejects.toThrow(
      new HarnessError(
        'edge-cli create-currency-wallets made no wallet of b (getaddrinfo ENOTFOUND), e (getaddrinfo ENOTFOUND): a network error'
      )
    )
    await expect(payeeWallets(ctx, PLUGINS)).rejects.toBeInstanceOf(
      HarnessError
    )
    expect(calls).toHaveLength(2)
  })

  it.each([
    ['a refusal', refusal('no such type', 'BAD_REQUEST', 400)],
    ['a fault of the plugin', refusal('broken', 'INTERNAL_ERROR', 500)],
    ['an engine that failed', refusal('closed', 'CONNECTION_CLOSED', 503)]
  ])(
    "is the product's failure for %s, also beside a network fault",
    async (_what, refused) => {
      for (const other of [made[4], OFFLINE]) {
        const results: object[] = [...made]
        results[1] = refused
        results[4] = other
        const { ctx } = makePeer(results)
        await expect(payeeWallets(ctx, PLUGINS)).rejects.toBeInstanceOf(
          CheckpointFailure
        )
      }
    }
  )

  it('fails, naming each wallet that was not made', async () => {
    const results: object[] = made.slice(0, 7)
    results[1] = refusal('no such type', 'BAD_REQUEST', 400)
    const { ctx, calls } = makePeer(results)
    await expect(payeeWallets(ctx, PLUGINS)).rejects.toThrow(
      new CheckpointFailure(
        'edge-cli create-currency-wallets made no wallet of b (no such type), h (no answer)'
      )
    )
    expect(calls).toHaveLength(1)
  })
})

describe('scanText', () => {
  it('types the text into the modal and submits it, with no read of the screen', async () => {
    const { device, scene, reads } = makePhone({ scene: 'scanner' })
    await scanText(makeDeviceContext(device), 'a scanned text', 'phone')
    expect(device.inputs.map(({ text }) => text)).toEqual(['a scanned text'])
    expect(device.steps()).toEqual([
      `tapOn ${SCANNER}`,
      `tapOn ${INPUT}`,
      'inputText a scanned text',
      `assertVisible ${INPUT}`,
      'tapOn ^Submit$',
      'waitForAnimationToEnd'
    ])
    expect(reads()).toBe(0)
    expect(scene()).toBe('wallets')
  })

  it.each(['', 'a scanned tex', 'A scanned text', 'a scanned text.'])(
    'reads the screen when the field is said to hold "%s"',
    async fieldSaid => {
      const { device, scene, reads } = makePhone({
        scene: 'scanner',
        fieldSaid
      })
      await scanText(makeDeviceContext(device), 'a scanned text', 'phone')
      expect(reads()).toBe(1)
      expect(scene()).toBe('wallets')
    }
  )

  it.each<[string, (text: string) => string, string]>([
    [
      'its last character',
      text => text.slice(0, -1),
      '1 of 14 characters missing, the first difference at character 14'
    ],
    [
      'three in the middle',
      text => text.slice(0, 4) + text.slice(7),
      '3 of 14 characters missing, the first difference at character 5'
    ],
    [
      'all of it',
      () => '',
      '14 of 14 characters missing, the first difference at character 1'
    ],
    [
      'none, but holds another',
      text => text.replace('s', 'x'),
      '0 of 14 characters missing, the first difference at character 3'
    ],
    [
      'none, and holds more',
      text => `${text}!!`,
      '2 characters more than the 14 typed, the first difference at character 15'
    ]
  ])(
    'submits nothing when the field lost %s, and says where, quoting none of it',
    async (_, mistype, where) => {
      const { device, scene } = makePhone({ scene: 'scanner', mistype })
      const error: any = await scanText(
        makeDeviceContext(device),
        'a scanned text',
        'phone',
        makeFakeClock().clock
      ).catch((error: unknown) => error)
      expect(error).toBeInstanceOf(CheckpointFailure)
      expect(error.message).toBe(
        `The scanner's text field does not hold what was typed (${where}): the phone dropped typed text or the app wrote over it, which cannot be told apart here`
      )
      expect(device.steps()).not.toContain('tapOn ^Submit$')
      expect(scene()).toBe('input')
    }
  )

  it('reads the field behind an empty element of the same id', async () => {
    const type = async (held: string): Promise<any> => {
      const { device } = makePhone({ scene: 'scanner', fieldSaid: '' })
      device.hierarchy = async () => ({
        children: [{ id: INPUT }, { id: INPUT, text: held }]
      })
      return await scanText(
        makeDeviceContext(device),
        'a scanned text',
        'phone',
        makeFakeClock().clock
      ).catch((error: unknown) => error)
    }
    expect(await type('a scanned text')).toBeUndefined()
    expect((await type('a scanned tex')).message).toContain(
      '(1 of 14 characters missing, the first difference at character 14)'
    )
  })

  it('says so when the field has gone', async () => {
    const { device } = makePhone({ scene: 'scanner', fieldSaid: '' })
    device.hierarchy = async () => ({ children: [{ text: 'Assets' }] })
    await expect(
      scanText(
        makeDeviceContext(device),
        'a scanned text',
        'phone',
        makeFakeClock().clock
      )
    ).rejects.toThrow(
      new CheckpointFailure(
        "The scanner's text field was not on the screen after the text was typed"
      )
    )
  })
})
