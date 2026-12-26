import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, it } from 'node:test'

import { MasonError } from '@edge.app/mason'
import jsQR from 'jsqr'
import { PNG } from 'pngjs'

import { WAIT_STEP_MS } from '../core/device'
import type { Platform } from '../core/e2eSpec'
import { HarnessError } from '../core/result'
import { commandFailure } from '../test/fakeDevice'
import {
  ATTACH_TRIES,
  CLEAN_MS,
  crc32,
  LEAVE_MS,
  makePhotoLibrary,
  markOf,
  MAX_IMAGES,
  OPEN_TRIES,
  type PhotoLibrary,
  renderPlain,
  renderQr,
  TAKE_OVER_MS
} from './photos'
import { forgetAll, remember } from './redact'
import {
  type FakePhotos,
  type FakePhotosOptions,
  type FakePicture,
  labelOf,
  makeFakePhotos,
  takenOf
} from './test/fakePhotos'

const TAKEN = new Date(Date.UTC(2093, 9, 14, 1, 21, 33))
/** The longest text a scenario scans: a token request. */
const LONGEST = `ethereum:0x${'a'.repeat(40)}@1/transfer?address=0x${'b'.repeat(
  40
)}&uint256=1230000`
const ELEVEN = Object.fromEntries(
  'abcdefghijk'
    .split('')
    .map((name): [string, string] => [name, `text ${name}`])
)

afterEach(() => {
  forgetAll()
})

/** Another person's picture, or one an earlier run left. */
const other = (taken: Date, name = 'IMG_0001.png'): FakePicture => ({
  name,
  taken
})

interface Bench {
  library: PhotoLibrary
  phone: FakePhotos
  /** The second phone, when the bench has one. */
  tablet?: FakePhotos
  runDir: string
  lines: string[]
  attaches: any[]
  /** The sessions begun and ended, in order. */
  sessions: string[]
  /** Runs the timers `end` set for this long and has not cleared. */
  expire: (ms?: number) => void
  /** How long each timer was set for, in order. */
  deadlines: number[]
  add: (
    texts?: Record<string, string | null>
  ) => ReturnType<PhotoLibrary['add']>
  states: () => string[]
}

interface BenchOptions extends FakePhotosOptions {
  /** When the scenario's calls in flight have ended. */
  idle?: () => Promise<void>
  /** A second phone, whose role is `tablet`. */
  tablet?: FakePhotosOptions
  sleep?: () => Promise<void>
}

function bench(options: BenchOptions = {}): Bench {
  const { platform = 'ios', idle = async () => {} } = options
  const phone = makeFakePhotos(options)
  const tablet =
    options.tablet == null ? undefined : makeFakePhotos(options.tablet)
  const runDir = mkdtempSync(join(tmpdir(), 'edge-photos-test-'))
  const lines: string[] = []
  const attaches: any[] = []
  const sessions: string[] = []
  const deadlines: number[] = []
  const timers = new Map<number, { fn: () => void; ms: number }>()
  const device = phone.device()
  const client: any = {
    attachOptionsOf: (_id: string, _platform: string, spec: object) => ({
      ...spec
    }),
    attachDevice: async (opts: any) => {
      attaches.push(opts)
      sessions.push('attach')
      const { before } = opts.device === 'tablet-1' ? options.tablet! : options
      await before?.('attach', opts)
      return { id: opts.device }
    },
    detach: async () => {
      sessions.push('detach')
    },
    edgeDevice: ({ id }: { id: string }) =>
      id === 'tablet-1' ? tablet!.device() : device
  }
  const appId = 'app.edge.develop'
  const library = makePhotoLibrary({
    runDir,
    runId: '20261224-1',
    say: line => lines.push(line),
    phones: {
      phone: { id: 'phone-1', platform, appId },
      ...(tablet == null ? {} : { tablet: { id: 'tablet-1', platform, appId } })
    },
    takeOver: () => ({ client, idle: idle() }),
    sleep: options.sleep ?? (async () => {}),
    timers: {
      setTimeout: (fn, ms) => {
        deadlines.push(ms)
        timers.set(deadlines.length, { fn, ms })
        return deadlines.length
      },
      clearTimeout: id => {
        timers.delete(id)
      }
    }
  })
  return {
    library,
    phone,
    tablet,
    runDir,
    lines,
    attaches,
    sessions,
    deadlines,
    expire: (ms = CLEAN_MS) => {
      for (const timer of [...timers.values()]) if (timer.ms === ms) timer.fn()
    },
    add: async (texts = { login: 'edge://edge/abc' }) =>
      await library.add('phone', device, texts),
    states: () =>
      JSON.parse(readFileSync(join(runDir, 'photos.json'), 'utf8')).images.map(
        ({ state }: { state: string }) => state
      )
  }
}

/** The names of ELEVEN's images as a fault has them. */
const allOf = (why: string): string =>
  Object.keys(ELEVEN)
    .map(name => `${name} (${why})`)
    .join(', ')
const LEFT = "left in the phone's photo library: "
/** Lets the promises that can go on do so. */
const turn = async (): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, 5))
}

const ours = (b: Bench): FakePicture[] =>
  b.phone.pictures.filter(({ ours }) => ours === true)
/** Whether the bench's lines quote a picture's label or Mason's words. */
const quotes = (b: Bench): boolean =>
  b.lines.some(line => /Photo, |Photo taken|closest|IMG_/.test(line))

const decode = (png: Buffer): string | undefined => {
  const { data, width, height } = PNG.sync.read(png)
  return jsQR(Uint8ClampedArray.from(data), width, height)?.data
}

describe('the images', () => {
  it('hold the QR code of their text, or none', () => {
    for (const text of ['edge://edge/abc', LONGEST])
      assert.equal(decode(renderQr(text, TAKEN)), text)
    assert.equal(decode(renderPlain(TAKEN)), undefined)
  })

  it('carry their capture date in a chunk with a right checksum', () => {
    const png = renderQr('edge://edge/abc', TAKEN)
    const at = png.indexOf('eXIf')
    assert.ok(at > 0 && at < png.indexOf('IDAT'))
    const length = png.readUInt32BE(at - 4)
    assert.equal(
      png.readUInt32BE(at + 4 + length),
      crc32(png.subarray(at, at + 4 + length))
    )
    assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926)
    assert.deepEqual(takenOf(png), TAKEN)
    const exif = png.subarray(at + 4, at + 4 + length).toString('latin1')
    assert.ok(exif.includes('2093:10:14 01:21:33\0+00:00\0'))
  })
})

describe('markOf', () => {
  const HOUR = 3_600_000
  for (const platform of ['ios', 'android'] as Platform[])
    it(`tells an image by its label on ${platform}, in any time zone`, () => {
      const mark = new RegExp(markOf(TAKEN, platform))
      const at = (ms: number): string =>
        labelOf(new Date(+TAKEN + ms), platform)
      for (const hours of [-12, -7, 0, 5, 14])
        assert.match(at(hours * HOUR), mark)
      assert.doesNotMatch(at(60_000), mark)
      assert.doesNotMatch(at(48 * HOUR), mark)
      // India, Nepal, the Chatham Islands, Newfoundland and the Marquesas; no
      // other image of the run has the mark there:
      for (const hours of [0, 5.5, 5.75, 12.75, -3.5, -9.5]) {
        assert.match(at(hours * HOUR), mark)
        for (let minutes = 1; minutes < MAX_IMAGES; minutes++)
          for (const way of [-1, 1])
            assert.doesNotMatch(
              at(hours * HOUR + way * minutes * 60_000),
              mark,
              `${hours} h and ${way * minutes} min`
            )
      }
      for (const [year, month] of [
        [2092, 9],
        [2093, 8]
      ])
        assert.doesNotMatch(
          labelOf(new Date(Date.UTC(year, month, 14, 1, 21)), platform),
          mark
        )
    })

  it('takes the other forms the systems write a time in', () => {
    const ios = new RegExp(markOf(TAKEN, 'ios'))
    assert.match('Photo, October 13, 2093, 6:21\u202fPM', ios)
    assert.doesNotMatch('Photo, October 13, 2093, 6:210', ios)
    const android = new RegExp(markOf(TAKEN, 'android'))
    assert.match('Selected Photo taken on Oct 14, 2093 6:21 PM', android)
    assert.match('Photo taken on October 14, 2093, 18:21:33', android)
  })
})

describe('add', () => {
  it('lists an image as pending, sends it, then lists it as added', async () => {
    const seen: { states?: string[]; file: string } = { file: '' }
    const b: Bench = bench({
      before: (command, { files }: { files: string[] }) => {
        if (command !== 'addMedia') return
        Object.assign(seen, { states: b.states(), file: files[0] })
        assert.ok(existsSync(files[0]))
        assert.ok(!files[0].startsWith(b.runDir))
      }
    })
    const { login } = await b.add()
    assert.deepEqual(seen.states, ['pending'])
    assert.match(seen.file, /\/e2e-20261224-1-login\.png$/)
    assert.ok(!existsSync(dirname(seen.file)))
    assert.deepEqual(b.states(), ['added'])
    assert.match(labelOf(b.phone.pictures[0].taken, 'ios'), RegExp(login.mark))
    const listed = readFileSync(join(b.runDir, 'photos.json'), 'utf8')
    assert.ok(!listed.includes('edge://edge/abc'))
  })

  it('gives a run one date and hour, and each image a minute of its own', async () => {
    const b = bench()
    const { k, ...ten } = ELEVEN
    await b.add(ten)
    await b.add({ last: null })
    assert.equal(
      b.phone.calls.filter(({ command }) => command === 'addMedia').length,
      2
    )
    const dates = b.phone.pictures.map(({ taken }) => taken)
    const hours = new Set(dates.map(date => date.toISOString().slice(0, 13)))
    const minutes = new Set(dates.map(date => date.getUTCMinutes()))
    assert.equal(hours.size, 1)
    assert.equal(minutes.size, 11)
    const [{ taken }] = b.phone.pictures
    assert.ok(taken.getUTCFullYear() >= 2040 && taken.getUTCFullYear() < 2100)
  })

  it('draws no day whose neighbour an iPhone may write as "09"', async () => {
    for (let run = 0; run < 80; run++) {
      const b = bench()
      await b.add()
      const day = b.phone.pictures[0].taken.getUTCDate()
      assert.ok(day >= 11 && day <= 20)
    }
  })

  it('refuses a secret without quoting it, a taken name and a wrong one', async () => {
    const b = bench()
    remember('a-secret-value')
    const refused = async (texts: Record<string, string>): Promise<string> => {
      const caught: unknown = await b
        .add(texts)
        .catch((error: unknown) => error)
      assert.ok(caught instanceof HarnessError)
      return caught.message
    }
    assert.match(await refused({ key: 'x a-secret-value' }), /holds a secret/)
    assert.doesNotMatch(await refused({ key: 'x a-secret-value' }), /a-secret/)
    await b.add()
    assert.match(await refused({ login: 'again' }), /login is taken/)
    assert.match(await refused({ 'a b': 'text' }), /letters and digits/)
    // With the one that is there, one more than the removal was measured for:
    assert.equal(Object.keys(ELEVEN).length, MAX_IMAGES)
    assert.match(await refused(ELEVEN), /at most 11 images/)
    await assert.rejects(
      b.library.add('tablet', b.phone.device(), { x: 'y' }),
      /no role tablet/
    )
    assert.equal(b.phone.pictures.length, 1)
  })

  it('sends nothing when it cannot list the image first', async () => {
    const b = bench()
    rmSync(b.runDir, { recursive: true })
    await assert.rejects(b.add(), /ENOENT/)
    assert.deepEqual(b.phone.calls, [])
    assert.equal(b.library.fault(), undefined)
  })

  it('says why Mason refused it', async () => {
    const b = bench({
      before: () => {
        throw new MasonError({ code: 'DEVICE_ERROR', message: 'disk full' })
      }
    })
    await assert.rejects(b.add(), {
      message:
        'Photo library: could not add login: MasonError: disk full (DEVICE_ERROR)'
    })
  })

  it('is refused once the scenario has ended', async () => {
    const b = bench()
    await b.library.end()
    await assert.rejects(b.add(), /the scenario has ended/)
  })
})

/** Pictures of other people on both sides of the run's, and an earlier run's. */
const crowd = (platform: Platform): FakePicture[] => [
  ...Array.from({ length: 30 }, (_, at) =>
    other(new Date(Date.UTC(2024, 1, 1, 1, at)), `IMG_${at}.png`)
  ),
  // An earlier run's, whose dates come after this one's:
  ...Array.from({ length: platform === 'ios' ? 12 : 3 }, (_, at) =>
    other(new Date(Date.UTC(2199, 1, 12, 1, at)), `e2e-old-${at}.png`)
  )
]

for (const platform of ['ios', 'android'] as Platform[])
  describe(`end, on ${platform}`, () => {
    it('removes a run’s eleven images and nothing else', async () => {
      // The run's own are the newest, so its last row opens under a bar:
      const older = bench({ platform, others: crowd(platform).slice(0, 30) })
      await older.add(ELEVEN)
      await older.library.end()
      assert.deepEqual(older.states(), Array(11).fill('removed'))
      assert.equal(older.phone.pictures.length, 30)
      const others = crowd(platform)
      const b = bench({ platform, others })
      await b.add(ELEVEN)
      await b.library.end()
      assert.deepEqual(b.states(), Array(11).fill('removed'), b.lines.join())
      assert.deepEqual(b.phone.pictures, others)
      assert.equal(b.library.fault(), undefined)
      assert.ok(!quotes(b))
      assert.equal(b.phone.front(), 'home')
      // Its own attach: no capture, and nothing that answers a confirmation.
      assert.equal(b.attaches.length, 1)
      assert.equal(b.attaches[0].alertMonitor, false)
      assert.equal(b.attaches[0].noCaptures, true)
      const commands = b.phone.calls.map(({ command }) => command)
      for (const never of ['hierarchy', 'screenshot', 'removeMedia'])
        assert.ok(!commands.includes(never))
      assert.ok(b.phone.calls.every(({ params }) => params.point == null))
    })

    it('removes one image, by a confirmation that names no count', async () => {
      const b = bench({ platform })
      await b.add()
      await b.library.end()
      assert.deepEqual(b.states(), ['removed'])
      assert.equal(b.phone.pictures.length, 0)
    })

    it('leaves an added image it does not find', async () => {
      const b = bench({ platform, others: crowd(platform) })
      await b.add()
      b.phone.pictures.pop()
      await b.library.end()
      assert.deepEqual(b.states(), ['left'])
      assert.equal(b.library.fault(), `${LEFT}login (not found)`)
    })

    it('settles an addMedia that was refused', async () => {
      const none = bench({ platform, refuseAfter: 0 })
      await assert.rejects(
        none.add(),
        /could not add login: MasonError: addMedia failed at .*COMMAND_FAILED/
      )
      await none.library.end()
      assert.deepEqual(none.states(), ['removed'])
      const some = bench({ platform, refuseAfter: 4 })
      await assert.rejects(some.add(ELEVEN), HarnessError)
      assert.equal(ours(some).length, 4)
      await some.library.end()
      assert.deepEqual(some.states(), Array(11).fill('removed'))
      assert.equal(ours(some).length, 0)
    })

    it('settles an addMedia whose answer was lost', async () => {
      const lost = async (isThere: boolean): Promise<Bench> => {
        const b = bench({ platform })
        const device = b.phone.device()
        const { addMedia } = device
        device.addMedia = async (params: any) => {
          if (isThere) await addMedia(params)
          throw new MasonError({ code: 'PEER_UNAVAILABLE', message: 'gone' })
        }
        await assert.rejects(
          b.library.add('phone', device, { login: 'text' }),
          /PEER_UNAVAILABLE/
        )
        assert.deepEqual(b.states(), ['pending'])
        await b.library.end()
        return b
      }
      assert.deepEqual((await lost(true)).states(), ['removed'])
      assert.deepEqual((await lost(false)).states(), ['left'])
    })

    it('deletes nothing on a wrong count', async () => {
      for (const texts of [ELEVEN, { login: 'text' }])
        for (const [wrong, said] of [
          // Files shows the count from its first file on, Photos at the end:
          [
            { miscount: 1 },
            platform === 'ios'
              ? /Photos counts other pictures as selected/
              : /Files selected nothing, or other files too/
          ],
          [
            { miscount: 1, miscountFrom: Object.keys(texts).length },
            platform === 'android' && texts !== ELEVEN
              ? /Files selected nothing, or other files too/
              : /counts other (pictures|files) as selected/
          ],
          [{ misconfirm: 1 }, /asks to delete another count/]
        ] as const) {
          const b = bench({ platform, others: crowd(platform), ...wrong })
          await b.add(texts)
          const before = b.phone.pictures.length
          await b.library.end()
          assert.equal(b.phone.pictures.length, before)
          assert.deepEqual(new Set(b.states()), new Set(['left']))
          assert.match(b.lines.join('\n'), said)
          assert.ok(!quotes(b))
          // The selection goes off the screen, and its app is stopped:
          const { calls } = b.phone
          const cancelled = calls.findIndex(
            ({ command, params }) =>
              command === 'tapOn' && params.text === '^Cancel$'
          )
          assert.ok(cancelled > 0)
          assert.equal(calls[cancelled + 1].command, 'killApp')
          assert.match(calls[cancelled + 1].params.appId, /apple|google/)
        }
    })

    it('calls no image removed that Photos or Files did not show gone', async () => {
      for (const [fault, said] of [
        [{ noDelete: true }, /offers no Delete/],
        [{ deadConfirm: true }, /did not take the confirmation/],
        [{ lostScreen: true }, /did not (show its library|search the folder)/]
      ] as const) {
        const b = bench({ platform, others: crowd(platform), ...fault })
        await b.add(ELEVEN)
        await b.library.end()
        assert.equal(ours(b).length, 11)
        assert.deepEqual(b.states(), Array(11).fill('left'))
        assert.equal(b.library.fault(), `${LEFT}${allOf('not deleted')}`)
        assert.match(b.lines.join('\n'), said)
        assert.equal(b.phone.front(), 'home')
      }
    })

    it('finds what a deletion left, past the first screen too', async () => {
      const b = bench({ platform, others: crowd(platform), keeps: 10 })
      await b.add(ELEVEN)
      await b.library.end()
      assert.equal(ours(b).length, 10)
      assert.equal(b.states().filter(state => state === 'removed').length, 1)
      assert.equal(b.states().filter(state => state === 'left').length, 10)
    })

    it('calls no image removed after a look whose swipe failed', async () => {
      let isConfirmed = false
      const b = bench({
        platform,
        others: crowd(platform),
        keeps: 10,
        before: (command, { text }) => {
          if (command === 'tapOn' && /^\^(OK|Delete 11 Photos)\$$/.test(text))
            isConfirmed = true
          if (command === 'swipe' && isConfirmed)
            throw commandFailure('no swipe')
        }
      })
      await b.add(ELEVEN)
      await b.library.end()
      assert.ok(isConfirmed)
      assert.equal(ours(b).length, 10)
      assert.deepEqual(b.states(), Array(11).fill('left'))
      assert.equal(b.library.fault(), `${LEFT}${allOf('not deleted')}`)
      assert.match(b.lines.join('\n'), /the list of pictures did not scroll/)
      assert.equal(b.phone.front(), 'home')
    })

    it('stops the scenario’s app before it opens the pictures', async () => {
      const b = bench({ platform })
      await b.add()
      await b.library.end()
      const { calls } = b.phone
      const stopped = calls.findIndex(
        ({ command, params }) =>
          command === 'killApp' && params.appId === 'app.edge.develop'
      )
      const opened = calls.findIndex(({ params }) =>
        /apple|google/.test(params.appId)
      )
      assert.ok(stopped > 0 && stopped < opened)
    })

    it('ends at the deadline, and then only leaves the pictures', async () => {
      // One that never answers, and one that is still at work:
      for (const at of ['attach', 'copyTextFrom']) {
        let release = (): void => {}
        const b: Bench = bench({
          platform,
          before: async command => {
            if (command !== at) return
            await new Promise<void>(resolve => {
              release = resolve
              setImmediate(() => {
                b.expire()
                b.expire(LEAVE_MS)
              })
            })
          }
        })
        await b.add(ELEVEN)
        await b.library.end()
        assert.deepEqual(b.deadlines, [TAKE_OVER_MS, CLEAN_MS, LEAVE_MS])
        assert.deepEqual(b.states(), Array(11).fill('left'))
        const showing =
          at === 'attach' ? '; phone-1 may still show its pictures' : ''
        assert.equal(
          b.library.fault(),
          `${LEFT}${allOf('not deleted')}${showing}`
        )
        const { calls } = b.phone
        if (at === 'copyTextFrom') {
          assert.equal(calls[calls.length - 1].command, 'pressKey')
          assert.equal(b.phone.front(), 'home')
        }
        const sent = calls.length
        release()
        await turn()
        assert.equal(calls.length, sent)
        assert.deepEqual(b.states(), Array(11).fill('left'))
      }
    })

    it('ends at the first error that is not a failed command', async () => {
      let isAway = false
      const b = bench({
        platform,
        before: command => {
          if (command === 'addMedia' || command === 'attach') return
          if (command === 'pressKey') return
          if (isAway) throw new Error('a call after Mason went away')
          isAway = true
          throw new MasonError({
            code: 'DAEMON_UNAVAILABLE',
            message: 'Photo, March 1, 2020'
          })
        }
      })
      await b.add(ELEVEN)
      await b.library.end()
      assert.deepEqual(b.states(), Array(11).fill('left'))
      assert.ok(b.lines.some(line => line.includes('DAEMON_UNAVAILABLE')))
      assert.ok(!quotes(b))
    })
  })

describe('end', () => {
  it('attaches again through an outage, but not for ever, and after no other answer', async () => {
    const outages = [
      MasonError.of('DAEMON_UNAVAILABLE', 'x'),
      MasonError.of('PEER_UNAVAILABLE', 'x'),
      MasonError.fromResponse(502, ''),
      // As the library has a connection that never came:
      ...['ENOTFOUND', 'ENETDOWN'].map(code =>
        Object.assign(MasonError.of('DAEMON_UNAVAILABLE', code), {
          cause: Object.assign(new Error(code), { code })
        })
      )
    ]
    // The one more after the last try is to press Home:
    for (const [error, losses, state, attaches] of [
      ...outages.flatMap(
        error =>
          [
            [error, ATTACH_TRIES - 1, 'removed', ATTACH_TRIES],
            [error, ATTACH_TRIES, 'left', ATTACH_TRIES + 1]
          ] as const
      ),
      [MasonError.of('DEVICE_IN_USE', 'x'), 1, 'left', 2] as const
    ]) {
      let lost = 0
      const b = bench({
        before: command => {
          if (command === 'attach' && lost++ < losses) throw error
        }
      })
      await b.add()
      await b.library.end()
      assert.deepEqual(b.states(), [state], error.message)
      assert.equal(b.attaches.length, attaches, error.message)
    }
  })

  it('runs once for two callers, and takes the phone over first', async () => {
    const order: string[] = []
    const b = bench({
      idle: async () => {
        order.push('taken over')
      },
      before: command => {
        order.push(command)
      }
    })
    await b.add()
    assert.equal(b.library.isEnding(), false)
    const both = [b.library.end(), b.library.end()]
    assert.equal(b.library.isEnding(), true)
    await Promise.all(both)
    assert.deepEqual(order.slice(0, 3), ['addMedia', 'taken over', 'attach'])
    assert.equal(order.filter(step => step === 'taken over').length, 1)
  })

  it('waits for the scenario’s call, but not for ever, and gives the removal its whole time', async () => {
    // Longer than the longest wait a spec with photos can send:
    assert.ok(TAKE_OVER_MS >= 2 * WAIT_STEP_MS)
    const b = bench({
      idle: async () => {
        await new Promise(() => {})
      }
    })
    await b.add()
    const ending = b.library.end()
    await turn()
    assert.deepEqual(b.deadlines, [TAKE_OVER_MS])
    assert.equal(b.attaches.length, 0)
    b.expire(TAKE_OVER_MS)
    await ending
    assert.deepEqual(b.deadlines, [TAKE_OVER_MS, CLEAN_MS, LEAVE_MS])
    assert.deepEqual(b.states(), ['removed'])
  })

  it('keeps a final state when addMedia answers late', async () => {
    for (const isThere of [true, false]) {
      const b = bench()
      const device = b.phone.device()
      const { addMedia } = device
      let answer = (): void => {}
      device.addMedia = async (params: any) => {
        if (isThere) await addMedia(params)
        await new Promise<void>(resolve => {
          answer = resolve
        })
        return await addMedia({ files: [] })
      }
      const adding = b.library.add('phone', device, { login: 'text' })
      await turn()
      const ending = b.library.end()
      await turn()
      // Its answer is waited for, although the scenario's calls have ended:
      assert.equal(b.attaches.length, 0)
      b.expire(TAKE_OVER_MS)
      await ending
      const state = isThere ? 'removed' : 'left'
      const fault = isThere ? undefined : `${LEFT}login (not found)`
      assert.deepEqual(b.states(), [state])
      assert.equal(b.library.fault(), fault)
      answer()
      await adding
      assert.deepEqual(b.states(), [state])
      assert.equal(b.library.fault(), fault)
    }
  })

  it('takes no refusal of addMedia that comes while the removal looks', async () => {
    let refuse = (): void => {}
    let isRefused = false
    const b = bench({
      before: async (command, { text }) => {
        if (command !== 'copyTextFrom' || text !== '^Library$') return
        refuse()
        await turn()
      }
    })
    const device = b.phone.device()
    device.addMedia = async () => {
      await new Promise<void>(resolve => {
        refuse = resolve
      })
      isRefused = true
      throw commandFailure('addMedia failed')
    }
    const adding = assert.rejects(
      b.library.add('phone', device, { login: 'text' }),
      /could not add login/
    )
    await turn()
    const ending = b.library.end()
    await turn()
    b.expire(TAKE_OVER_MS)
    await ending
    assert.ok(isRefused)
    await adding
    assert.deepEqual(b.states(), ['left'])
    assert.equal(b.library.fault(), `${LEFT}login (not found)`)
    const listed = readFileSync(join(b.runDir, 'photos.json'), 'utf8')
    assert.doesNotMatch(listed, /refused/)
  })

  it('names every image as left while the removal still runs', async () => {
    const b: Bench = bench({
      before: command => {
        if (command === 'launchApp') faults.push(b.library.fault())
      }
    })
    const faults: Array<string | undefined> = []
    await b.add(ELEVEN)
    assert.equal(b.library.fault(), `${LEFT}${allOf('not deleted')}`)
    await b.library.end()
    assert.equal(
      faults[0],
      `${LEFT}${allOf('not deleted')}; phone-1 may still show its pictures`
    )
    assert.equal(b.library.fault(), undefined)
  })

  it('ends well when photos.json cannot be written', async () => {
    const b = bench()
    await b.add(ELEVEN)
    rmSync(b.runDir, { recursive: true })
    await b.library.end()
    assert.equal(b.phone.pictures.length, 0)
    assert.equal(b.library.fault(), undefined)
    assert.match(
      b.lines.join('\n'),
      /could not write photos\.json: Error: ENOENT/
    )
  })

  it('cleans a phone whatever becomes of another', async () => {
    const never = async (command: string): Promise<void> => {
      if (command !== 'addMedia') await new Promise(() => {})
    }
    for (const fault of [{ miscount: 1 }, { before: never }]) {
      const b = bench({ ...fault, tablet: {} })
      await b.add()
      await b.library.add('tablet', b.tablet!.device(), { other: 'text' })
      const ending = b.library.end()
      await turn()
      assert.equal(b.tablet!.pictures.length, 0)
      assert.equal(b.tablet!.front(), 'home')
      b.expire()
      await turn()
      b.expire(LEAVE_MS)
      await turn()
      b.expire(LEAVE_MS)
      await ending
      assert.deepEqual(b.states(), ['left', 'removed'])
      assert.match(b.lines.join('\n'), /phone-1: /)
      assert.doesNotMatch(b.lines.join('\n'), /tablet-1: /)
    }
  })

  it('says a fault of its own by name and message, and hides a secret in it', async () => {
    remember('a-secret-value')
    const b = bench({
      prompts: 1,
      sleep: async () => {
        throw new TypeError('no a-secret-value here')
      }
    })
    await b.add()
    await b.library.end()
    assert.ok(
      b.lines.includes('photo library: phone-1: TypeError: no <hidden> here'),
      b.lines.join('\n')
    )
    assert.deepEqual(b.states(), ['left'])
    assert.equal(b.phone.front(), 'home')
    const early = bench({
      idle: () => {
        throw new TypeError('no client')
      }
    })
    await early.add()
    await early.library.end()
    assert.ok(
      early.lines.includes(
        'photo library: the removal broke: TypeError: no client'
      )
    )
    assert.deepEqual(early.states(), ['left'])
  })

  it('attaches no more once the deadline passed between two tries', async () => {
    let attaches = 0
    const b: Bench = bench({
      before: command => {
        if (command !== 'attach' || ++attaches > 1) return
        throw new MasonError({ code: 'DAEMON_UNAVAILABLE', message: 'x' })
      },
      sleep: async () => {
        b.expire()
        await turn()
      }
    })
    await b.add()
    await b.library.end()
    await turn()
    // The second is the one that presses Home:
    assert.equal(attaches, 2)
    assert.deepEqual(
      b.phone.calls.map(({ command }) => command),
      ['addMedia', 'pressKey']
    )
  })

  it('leaves the pictures through a new session when the old one fails', async () => {
    for (const isDead of [false, true]) {
      let presses = 0
      const b = bench({
        before: command => {
          if (command === 'pressKey' && (++presses === 1 || isDead))
            throw new MasonError({ code: 'DEVICE_ERROR', message: 'IMG_1' })
        }
      })
      await b.add()
      await b.library.end()
      assert.deepEqual(b.states(), ['removed'])
      assert.equal(presses, 2)
      assert.equal(b.attaches[1].noCaptures, true)
      // The session that failed is ended, or Mason would answer with it:
      assert.deepEqual(b.sessions, ['attach', 'detach', 'attach'])
      assert.equal(
        b.library.fault(),
        isDead ? 'phone-1 may still show its pictures' : undefined
      )
      assert.ok(!quotes(b))
    }
  })

  it('finds the images in a zone that is not a full hour from UTC', async () => {
    for (const zone of [330, 345, -210]) {
      const b = bench({ zone, others: crowd('ios') })
      await b.add(ELEVEN)
      await b.library.end()
      assert.deepEqual(b.states(), Array(11).fill('removed'))
      assert.equal(ours(b).length, 0)
    }
  })

  it('removes them with the home screen in front, and reads no screen whole', async () => {
    for (const platform of ['ios', 'android'] as const) {
      const b = bench({ platform })
      await b.add(ELEVEN)
      await b.phone.device().pressKey({ key: 'Home' })
      assert.equal(b.phone.front(), 'home')
      await b.library.end()
      assert.deepEqual(b.states(), Array(11).fill('removed'))
      assert.deepEqual(
        b.attaches.map(({ noCaptures }) => noCaptures),
        [true]
      )
      assert.deepEqual(
        b.phone.calls.filter(({ command }) =>
          /hierarchy|screenshot|record/i.test(command)
        ),
        []
      )
    }
  })

  it('touches no phone when no image was added', async () => {
    const b = bench({
      idle: async () => {
        throw new Error('taken over')
      }
    })
    await b.library.end()
    assert.equal(b.library.isEnding(), false)
    assert.deepEqual(b.phone.calls, [])
    assert.ok(!existsSync(join(b.runDir, 'photos.json')))
  })

  it('reads the count as iOS 27 words it, and stops at a wrong one', async () => {
    for (const miscount of [0, 1]) {
      const b = bench({ ios27: true, miscount })
      await b.add()
      await b.library.end()
      assert.deepEqual(b.states(), [miscount === 0 ? 'removed' : 'left'])
      assert.equal(ours(b).length, miscount)
    }
  })

  it('accepts the system prompts that stand before Photos, up to a limit', async () => {
    for (const [prompts, state] of [
      [OPEN_TRIES - 1, 'removed'],
      [OPEN_TRIES, 'left']
    ] as const) {
      const b = bench({ prompts })
      await b.add()
      await b.library.end()
      assert.deepEqual(b.states(), [state])
    }
  })

  it('answers what Photos asks on its first run', async () => {
    const b = bench({ firstRun: true })
    await b.add()
    await b.library.end()
    assert.deepEqual(b.states(), ['removed'])
    const { calls } = b.phone
    const turned = calls.findIndex(c => c.command === 'setOrientation')
    const opened = calls.findIndex(c => c.command === 'launchApp')
    assert.ok(turned >= 0 && turned < opened)
  })

  it('tries a dead long press once more, and no more than that', async () => {
    const one = bench({ platform: 'android', deadPresses: 1 })
    await one.add()
    await one.library.end()
    assert.deepEqual(one.states(), ['removed'])
    const two = bench({ platform: 'android', deadPresses: 2 })
    await two.add()
    await two.library.end()
    assert.deepEqual(two.states(), ['left'])
  })

  it('searches again while Files still lists what it deletes', async () => {
    const slow = bench({ platform: 'android', staleLooks: 2 })
    await slow.add(ELEVEN)
    await slow.library.end()
    assert.deepEqual(slow.states(), Array(11).fill('removed'))
    // Files is stopped before the deletion only:
    const { calls } = slow.phone
    const confirmed = calls.findIndex(({ params }) => params.text === '^OK$')
    assert.ok(
      calls.slice(confirmed).every(({ command }) => command !== 'killApp')
    )
    const stuck = bench({ platform: 'android', staleLooks: 9 })
    await stuck.add()
    await stuck.library.end()
    assert.deepEqual(stuck.states(), ['left'])
  })
})
