// A shared phone's pictures, for the photo library's tests: Photos on an
// iPhone, and Files on Android over one folder of images. It holds other
// people's pictures beside the run's, answers only what is on the screen, and
// fails a find as Mason does, quoting the labels on screen. A date is read
// from the PNG itself, as a phone does.

import { readFileSync } from 'node:fs'
import { basename } from 'node:path'

import type { StepResult } from '@edge.app/mason-types/testing'

import type { EdgeDevice } from '../../core/device'
import type { Platform } from '../../core/e2eSpec'
import { commandFailure, stepResult } from '../../test/fakeDevice'
import type { RunDeps } from '../run'

const PHOTOS_APP = 'com.apple.mobileslideshow'
const FILES_APP = 'com.google.android.documentsui'
const MONTHS =
  'January February March April May June July August September October November December'.split(
    ' '
  )

/** One picture of the phone's: another person's has no `ours`. */
export interface FakePicture {
  name: string
  taken: Date
  ours?: true
}

export interface FakePhotosOptions {
  /** The bench's; the app that is opened decides what the fake shows. */
  platform?: Platform
  /** System prompts over the phone, each until it is accepted. */
  prompts?: number
  /** Pictures there before the run. */
  others?: FakePicture[]
  /** Photos words its count of the selection as iOS 27 does. */
  ios27?: boolean
  /** Photos shows its first-run sheet and prompt. */
  firstRun?: boolean
  /** Photos or Files counts this many more than were selected. */
  miscount?: number
  /** Only once this many are selected. */
  miscountFrom?: number
  /** The confirmation alone does, of this many more. */
  misconfirm?: number
  /** Long presses that do nothing before one works. */
  deadPresses?: number
  /** Looks at the folder that still show what was deleted. */
  staleLooks?: number
  /** Photos or Files offers no Delete for the selection. */
  noDelete?: boolean
  /** The confirmation shows, and a tap on its button fails. */
  deadConfirm?: boolean
  /** Once confirmed, it deletes nothing, and no longer shows its pictures. */
  lostScreen?: boolean
  /** How many of the selected pictures a deletion leaves. */
  keeps?: number
  /** What the phone's time zone adds to UTC, in minutes. */
  zone?: number
  /** What each command does first, by its name: a fault, or a wait. */
  before?: (command: string, params: any) => Promise<void> | void
  /** How many of an `addMedia`'s files go in before it fails; none fail when absent. */
  refuseAfter?: number
}

export interface FakePhotos {
  /** The device's methods, over `base` for what is not a picture's. */
  device: (base?: Partial<EdgeDevice>) => EdgeDevice
  pictures: FakePicture[]
  calls: Array<{ command: string; params: any }>
  /** The app in front, `edge` for the app under test. */
  front: () => string
}

/** The date in a PNG's `eXIf` chunk. */
export function takenOf(png: Buffer): Date {
  const at = png.indexOf('eXIf')
  const found = /(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/.exec(
    png.subarray(at).toString('latin1')
  )
  if (at < 0 || found == null) throw new Error('the PNG has no date')
  const [year, month, day, hour, minute, second] = found.slice(1).map(Number)
  return new Date(Date.UTC(year, month - 1, day, hour, minute, second))
}

/** The label a phone gives a picture, by default one in UTC. */
export function labelOf(
  pictured: Date,
  platform: Platform,
  zone: number = 0
): string {
  const taken = new Date(+pictured + zone * 60_000)
  const month = MONTHS[taken.getUTCMonth()]
  const day = `${taken.getUTCDate()}, ${taken.getUTCFullYear()}`
  const minute = String(taken.getUTCMinutes()).padStart(2, '0')
  const hour = taken.getUTCHours()
  return platform === 'ios'
    ? `Photo, ${month} ${day}, ${String(hour).padStart(2, '0')}:${minute}`
    : `Photo taken on ${month.slice(0, 3)} ${day} ${
        hour % 12 === 0 ? 12 : hour % 12
      }:${minute} ${hour < 12 ? 'AM' : 'PM'}`
}

interface Shown {
  text: string
  id?: string
  y?: number
  tap?: () => void
  hold?: () => void
}

const HEIGHT = 900
const ROW = 140
/** Where the first row lies in a library that scrolls: under the top bar. */
const TOP = 60
/** How much lower the rows lie until the first swipe: the last one under the bottom bar. */
const UNSETTLED = 100
/** Photos' own bars, which cover the rows above the one and below the other. */
const BAR_TOP = 140
const BAR_BOTTOM = 780
const ROWS = 5

export function makeFakePhotos(options: FakePhotosOptions = {}): FakePhotos {
  const { miscount = 0, miscountFrom = 0 } = options
  const misconfirm = options.misconfirm ?? miscount
  /** The count it shows. */
  const shownCount = (): number =>
    selected.size + (selected.size >= miscountFrom ? miscount : 0)
  const pictures: FakePicture[] = [...(options.others ?? [])]
  const calls: FakePhotos['calls'] = []
  let front = 'edge'
  let firstRun = options.firstRun === true ? 2 : 0
  let deadPresses = options.deadPresses ?? 0
  let staleLooks = options.staleLooks ?? 0
  let prompts = options.prompts ?? 0
  let selecting = false
  let selected = new Set<FakePicture>()
  let confirming = false
  /** Rows scrolled from the newest end, or down the folder. */
  let scrolled = 0
  /** The library is as it opened: its first swipe only settles it. */
  let isUnsettled = true
  let typed = ''
  let query: string | undefined
  /** The folder as Files last listed it. */
  let listed: FakePicture[] = []
  let undeleted: FakePicture[] = []
  /** What Photos has yet to delete: a stop before then keeps it. */
  let deleting: (() => void) | undefined
  /** A confirmed deletion left it on a screen of its own (`lostScreen`). */
  let isLost = false

  const reset = (): void => {
    selecting = false
    selected = new Set()
    confirming = false
    scrolled = 0
    isUnsettled = true
  }
  const toggle = (picture: FakePicture): void => {
    if (!selected.delete(picture)) selected.add(picture)
  }
  const remove = (): void => {
    undeleted = [...pictures]
    isLost = options.lostScreen === true
    const going = isLost
      ? []
      : [...selected].slice(0, selected.size - (options.keeps ?? 0))
    for (const picture of going) pictures.splice(pictures.indexOf(picture), 1)
    reset()
  }
  const counted = (n: number, one: string, many: string): string =>
    n === 1 ? one : many.replace('#', String(n))

  const photosScreen = (): Shown[] => {
    if (firstRun === 2) return [{ text: 'Continue', tap: () => (firstRun = 1) }]
    if (firstRun === 1)
      return [
        { text: 'Allow' },
        { text: 'Don’t Allow', tap: () => (firstRun = 0) }
      ]
    const n = selected.size + misconfirm
    if (confirming)
      return [
        { text: 'Cancel', tap: reset },
        {
          text: counted(n, 'Delete Photo', 'Delete # Photos'),
          tap: () => {
            const going = new Set(selected)
            reset()
            deleting = () => {
              selected = going
              remove()
            }
          }
        }
      ]
    const rows: FakePicture[][] = []
    const sorted = [...pictures].sort((a, b) => +a.taken - +b.taken)
    for (let at = 0; at < sorted.length; at += 3)
      rows.push(sorted.slice(at, at + 3))
    // A library that does not fill the screen lies clear of the bars:
    const top =
      rows.length < ROWS ? BAR_TOP : isUnsettled ? TOP + UNSETTLED : TOP
    const end = Math.max(Math.min(ROWS, rows.length), rows.length - scrolled)
    const grid = rows.slice(Math.max(0, end - ROWS), end).flatMap((row, at) =>
      row.map(picture => ({
        text: labelOf(picture.taken, 'ios', options.zone),
        y: top + at * ROW,
        tap: () => {
          if (!selecting) throw new Error('a picture was opened')
          toggle(picture)
        }
      }))
    )
    return [
      { text: 'Library' },
      ...(selecting
        ? [
            { text: 'Cancel', tap: reset },
            {
              text:
                options.ios27 === true
                  ? `Show Selected (${shownCount()})`
                  : counted(
                      shownCount(),
                      '1 Photo Selected',
                      '# Photos Selected'
                    )
            },
            ...(options.noDelete === true
              ? []
              : [{ text: 'Delete', tap: () => (confirming = true) }])
          ]
        : pictures.length === 0
        ? []
        : [{ text: 'Select', tap: () => (selecting = true) }]),
      ...grid
    ]
  }

  const filesScreen = (): Shown[] => {
    if (confirming)
      return [
        {
          text: counted(
            selected.size + misconfirm,
            `“${[...selected][0]?.name}” will be deleted forever.`,
            '# items will be deleted forever.'
          ),
          id: 'android:id/message'
        },
        { text: 'Cancel', tap: reset },
        { text: 'OK', tap: remove }
      ]
    return [
      { text: 'Search', tap: () => (typed = '') },
      ...(selected.size === 0
        ? []
        : [
            { text: `${shownCount()} selected` },
            ...(options.noDelete === true
              ? []
              : [
                  {
                    text: 'Delete forever',
                    id: 'action_menu_delete',
                    tap: () => (confirming = true)
                  }
                ])
          ]),
      ...listed.slice(scrolled * 2, scrolled * 2 + 8).map(picture => ({
        text: picture.name,
        tap: () => {
          if (selected.size === 0) throw new Error('a file was opened')
          toggle(picture)
        },
        hold: () => {
          if (deadPresses-- > 0) return
          selected.add(picture)
        }
      }))
    ]
  }

  const screen = (): Shown[] =>
    isLost
      ? []
      : front === PHOTOS_APP
      ? photosScreen()
      : front === FILES_APP
      ? filesScreen()
      : []
  const isOpen = (): boolean => front !== 'edge'

  const find = (params: any): Shown => {
    const shown = screen()
    const found = shown.find(
      item =>
        (params.id != null && item.id === params.id) ||
        (params.text != null && new RegExp(params.text, 'i').test(item.text))
    )
    if (found != null) return found
    throw commandFailure(
      `not found; closest on-screen texts: ${shown
        .map(item => item.text)
        .join(' | ')}`
    )
  }
  const answer = (command: string, { text, y }: Shown): StepResult => ({
    ...stepResult(command),
    element: {
      text,
      ...(y == null ? {} : { bounds: { x: 0, y, width: ROW, height: ROW } })
    }
  })

  const commands: Record<string, (params: any) => StepResult | undefined> = {
    addMedia: ({ files }) => {
      const taking =
        options.refuseAfter == null
          ? files
          : files.slice(0, options.refuseAfter)
      for (const file of taking)
        pictures.push({
          name: basename(file),
          taken: takenOf(readFileSync(file)),
          ours: true
        })
      if (options.refuseAfter != null)
        throw commandFailure(`addMedia failed at ${String(files[0])}`)
      return undefined
    },
    launchApp: ({ appId }) => {
      if (appId !== PHOTOS_APP) front = 'edge'
      else {
        front = appId
        deleting = undefined
        reset()
      }
      return undefined
    },
    acceptAlert: () => {
      if (prompts-- > 0) return undefined
      throw commandFailure('no alert')
    },
    assertNotVisible: () => {
      deleting?.()
      deleting = undefined
      return undefined
    },
    killApp: ({ appId }) => {
      if (front === appId) front = 'home'
      return undefined
    },
    openLink: ({ appId }) => {
      if (appId !== FILES_APP) return undefined
      front = appId
      reset()
      query = undefined
      return undefined
    },
    pressKey: ({ key }) => {
      if (key === 'Home') front = 'home'
      if (key !== 'Enter' || front !== FILES_APP) return undefined
      query = typed
      const all =
        staleLooks-- > 0 && undeleted.length > 0 ? undeleted : pictures
      listed = all.filter(({ name }) => name.includes(query ?? ''))
      return undefined
    },
    inputText: ({ text }) => {
      typed = text
      return undefined
    },
    swipe: () => {
      if (front === PHOTOS_APP && isUnsettled) isUnsettled = false
      else scrolled += 2
      return undefined
    },
    setOrientation: () => undefined,
    waitForAnimationToEnd: () => undefined,
    tapOn: params => {
      const found = find(params)
      if (options.deadConfirm === true && confirming && found.text !== 'Cancel')
        throw commandFailure('the tap failed')
      const said = answer('tapOn', found)
      // A tap on the middle of a row that a bar covers lands on the bar:
      const middle = (found.y ?? HEIGHT / 2 - ROW / 2) + ROW / 2
      if (middle > BAR_TOP && middle < BAR_BOTTOM) found.tap?.()
      return said
    },
    longPressOn: params => {
      const found = find(params)
      found.hold?.()
      return answer('longPressOn', found)
    },
    copyTextFrom: params => {
      const found = find(params)
      return { ...answer('copyTextFrom', found), data: found.text }
    }
  }
  /** Commands that are the picture apps' own wherever the phone is. */
  const ALWAYS = ['addMedia', 'setOrientation']
  const isOurs = (command: string, params: any): boolean =>
    isOpen() ||
    ALWAYS.includes(command) ||
    [PHOTOS_APP, FILES_APP].includes(params?.appId)

  const device = (base: Partial<EdgeDevice> = {}): EdgeDevice => {
    const out: any = { ...base }
    for (const [command, run] of Object.entries(commands))
      out[command] = async (params: any = {}) => {
        calls.push({ command, params })
        await options.before?.(command, params)
        const own = (base as any)[command]
        if (own != null && !isOurs(command, params)) return await own(params)
        return run(params) ?? stepResult(command)
      }
    out.foregroundApp = async () => {
      calls.push({ command: 'foregroundApp', params: {} })
      await options.before?.('foregroundApp', {})
      if (prompts > 0) return 'com.apple.springboard'
      return front === 'edge' && base.foregroundApp != null
        ? await base.foregroundApp()
        : front
    }
    out.screenSize = async () => ({ width: 430, height: HEIGHT })
    for (const read of ['hierarchy', 'screenshot'] as const) {
      const own = base[read] as (() => Promise<any>) | undefined
      out[read] = async () => {
        calls.push({ command: read, params: {} })
        if (isOpen() || own == null)
          throw new Error(`${read} with pictures on the screen`)
        return await own()
      }
    }
    out.removeMedia = async () => {
      throw new Error('removeMedia clears every picture')
    }
    return out
  }
  return { device, pictures, calls, front: () => front }
}

/** Gives the phones of a run or a lane these pictures. */
export function givePhotos(deps: RunDeps, photos: FakePhotos): void {
  const { devices } = deps
  deps.devices = runDir => {
    const client = devices(runDir)
    return {
      ...client,
      edgeDevice: (device, dir) => photos.device(client.edgeDevice(device, dir))
    }
  }
}
