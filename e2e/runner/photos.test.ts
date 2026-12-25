import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, it } from 'node:test'

import { MasonError } from '@edge.app/mason'
import jsQR from 'jsqr'
import { PNG } from 'pngjs'

import type { Platform } from '../core/e2eSpec'
import { HarnessError } from '../core/result'
import {
  ATTACH_TRIES,
  CLEAN_MS,
  crc32,
  makePhotoLibrary,
  markOf,
  OPEN_TRIES,
  type PhotoLibrary,
  renderPlain,
  renderQr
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
  runDir: string
  lines: string[]
  attaches: any[]
  /** Runs the timer `end` set, if it is still set. */
  expire: () => void
  deadlines: number[]
  add: (
    texts?: Record<string, string | null>
  ) => ReturnType<PhotoLibrary['add']>
  states: () => string[]
}

function bench(
  options: FakePhotosOptions & { takeOver?: () => Promise<void> } = {}
): Bench {
  const { platform = 'ios' } = options
  const phone = makeFakePhotos(options)
  const runDir = mkdtempSync(join(tmpdir(), 'edge-photos-test-'))
  const lines: string[] = []
  const attaches: any[] = []
  const deadlines: number[] = []
  let pending: (() => void) | undefined
  const device = phone.device()
  const client: any = {
    attachOptionsOf: (_id: string, _platform: string, spec: object) => ({
      ...spec
    }),
    attachDevice: async (opts: any) => {
      attaches.push(opts)
      await options.before?.('attach', opts)
      return { id: opts.device }
    },
    edgeDevice: () => device
  }
  const library = makePhotoLibrary({
    runDir,
    runId: '20261224-1',
    say: line => lines.push(line),
    phones: { phone: { id: 'phone-1', platform, appId: 'app.edge.develop' } },
    takeOver: async () => {
      await options.takeOver?.()
      return client
    },
    sleep: async () => {},
    timers: {
      setTimeout: (fn, ms) => {
        deadlines.push(ms)
        pending = fn
        return 1
      },
      clearTimeout: () => {
        pending = undefined
      }
    }
  })
  return {
    library,
    phone,
    runDir,
    lines,
    attaches,
    deadlines,
    expire: () => pending?.(),
    add: async (texts = { login: 'edge://edge/abc' }) =>
      await library.add('phone', device, texts),
    states: () =>
      JSON.parse(readFileSync(join(runDir, 'photos.json'), 'utf8')).images.map(
        ({ state }: { state: string }) => state
      )
  }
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
    await b.add(ELEVEN)
    await b.add({ last: null })
    assert.equal(
      b.phone.calls.filter(({ command }) => command === 'addMedia').length,
      2
    )
    const dates = b.phone.pictures.map(({ taken }) => taken)
    const hours = new Set(dates.map(date => date.toISOString().slice(0, 13)))
    const minutes = new Set(dates.map(date => date.getUTCMinutes()))
    assert.equal(hours.size, 1)
    assert.equal(minutes.size, 12)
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
      const error: unknown = await b.add(texts).catch((e: unknown) => e)
      assert.ok(error instanceof HarnessError)
      return error.message
    }
    assert.match(await refused({ key: 'x a-secret-value' }), /holds a secret/)
    assert.doesNotMatch(await refused({ key: 'x a-secret-value' }), /a-secret/)
    await b.add()
    assert.match(await refused({ login: 'again' }), /login is taken/)
    assert.match(await refused({ 'a b': 'text' }), /letters and digits/)
    const many = Object.fromEntries(
      Array.from({ length: 60 }, (_, at): [string, string] => [`n${at}`, 'x'])
    )
    assert.match(await refused(many), /at most 60/)
    await assert.rejects(
      b.library.add('tablet', b.phone.device(), { x: 'y' }),
      /no role tablet/
    )
    assert.equal(b.phone.pictures.length, 1)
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
      const others = crowd(platform)
      const b = bench({ platform, others })
      await b.add(ELEVEN)
      await b.library.end()
      assert.deepEqual(b.states(), Array(11).fill('removed'), b.lines.join())
      assert.deepEqual(b.phone.pictures, others)
      assert.deepEqual(b.library.left(), [])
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
      assert.deepEqual(b.library.left(), ['login'])
    })

    it('settles an addMedia that was refused', async () => {
      const none = bench({ platform, refuseAfter: 0 })
      await assert.rejects(
        none.add(),
        /^Error: Photo library: could not add login \(COMMAND_FAILED\)$/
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
      for (const wrong of [{ miscount: 1 }, { misconfirm: 1 }]) {
        const b = bench({ platform, others: crowd(platform), ...wrong })
        await b.add(ELEVEN)
        const before = b.phone.pictures.length
        await b.library.end()
        assert.equal(b.phone.pictures.length, before)
        assert.deepEqual(b.states(), Array(11).fill('left'))
        assert.ok(!quotes(b))
      }
    })

    it('ends at the deadline, and sends nothing after it', async () => {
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
              })
            })
          }
        })
        await b.add(ELEVEN)
        await b.library.end()
        assert.deepEqual(b.deadlines, [CLEAN_MS])
        assert.deepEqual(b.states(), Array(11).fill('left'))
        const sent = b.phone.calls.length
        release()
        await new Promise(resolve => setTimeout(resolve, 20))
        assert.equal(b.phone.calls.length, sent)
        assert.deepEqual(b.states(), Array(11).fill('left'))
      }
    })

    it('ends at the first error that is not a failed command', async () => {
      let isAway = false
      const b = bench({
        platform,
        before: command => {
          if (command === 'addMedia' || command === 'attach') return
          if (isAway && command !== 'pressKey')
            throw new Error('a call after Mason went away')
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
  it('attaches again through a lost connection, but not for ever', async () => {
    for (const [losses, state] of [
      [ATTACH_TRIES - 1, 'removed'],
      [ATTACH_TRIES, 'left']
    ] as const) {
      let lost = 0
      const b = bench({
        before: command => {
          if (command === 'attach' && lost++ < losses)
            throw new MasonError({ code: 'DAEMON_UNAVAILABLE', message: 'x' })
        }
      })
      await b.add()
      await b.library.end()
      assert.deepEqual(b.states(), [state])
      assert.equal(b.attaches.length, ATTACH_TRIES)
    }
  })

  it('runs once for two callers, and takes the phone over first', async () => {
    const order: string[] = []
    const b = bench({
      takeOver: async () => {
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
      takeOver: async () => {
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
