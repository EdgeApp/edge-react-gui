import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'

import {
  acceptGoldens,
  chainOf,
  checkAccept,
  DEFAULT_SUITE,
  dropStage,
  fetchGoldens,
  goldenStore,
  goldenVariant,
  mergeStages,
  modelNameOf,
  objectKey,
  osMajorOf,
  parseGoldenKey,
  pinFile,
  pinsFor,
  readSuite,
  scenarioPrefix,
  sha256Of,
  stageOf,
  writePin
} from './goldens'
import modelsJson from './models.json'
import { memoryStore } from './test/fakeRun'

const PREFIX = scenarioPrefix('platform/devices/tour', 'tour')
const KEY = `${PREFIX}wallets-listed-ios-phone-iPhone15-1178x2556-ios26`
const IMAGE = Buffer.from('a golden png')

function checkout(goldensJson?: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), 'edge-e2e-goldens-'))
  mkdirSync(join(dir, 'e2e'))
  if (goldensJson !== undefined)
    writeFileSync(
      join(dir, 'e2e', 'goldens.json'),
      typeof goldensJson === 'string'
        ? goldensJson
        : JSON.stringify(goldensJson)
    )
  return dir
}

describe('goldens', () => {
  it("puts this run's shared stages on its lanes' chains, in the checkout's own goldens.json", () => {
    const suite = readSuite(join(__dirname, '..', '..'))
    const lanes = ['paul_e2eTestingAppBuild', 'paul_e2eTestingRunnerApp']
    for (const lane of lanes)
      assert.deepEqual(chainOf(suite, lane), [
        lane,
        'paul_e2eTesting',
        'paul_e2eHarness',
        'develop',
        'master'
      ])
    assert.deepEqual(chainOf(suite, 'paul_e2eHarness'), [
      'paul_e2eHarness',
      'paul_e2eTesting',
      'develop',
      'master'
    ])
    // The stage both merge into still falls back to develop and master:
    assert.deepEqual(chainOf(suite, 'paul_e2eTesting'), [
      'paul_e2eTesting',
      'develop',
      'master'
    ])
    // Every other branch keeps develop, then master:
    assert.deepEqual(chainOf(suite, 'jon_fixLogin'), [
      'jon_fixLogin',
      'develop',
      'master'
    ])
    assert.deepEqual(chainOf(suite, 'develop'), ['develop', 'master'])
    assert.deepEqual(chainOf(suite, 'master'), ['master'])
  })

  it('reads goldens.json in either shape, and defaults without one', () => {
    assert.deepEqual(readSuite(checkout()), DEFAULT_SUITE)
    assert.deepEqual(
      readSuite(
        checkout({
          directory: 'edge',
          parents: { develop: ['master'], '*': ['develop', 'master'] }
        })
      ),
      DEFAULT_SUITE
    )
    assert.deepEqual(
      readSuite(
        checkout({
          dir: 'edge',
          stages: {
            develop: { parents: ['master'] },
            master: {},
            '*': { parents: ['develop', 'master'] }
          }
        })
      ),
      {
        directory: 'edge',
        parents: {
          develop: ['master'],
          master: [],
          '*': ['develop', 'master']
        }
      }
    )
    assert.throws(() => readSuite(checkout('{ nope')), /is not JSON/)
    assert.throws(
      () => readSuite(checkout({ directory: '../x', parents: {} })),
      /names no goldens directory/
    )
    assert.throws(
      () => readSuite(checkout({ directory: 'edge' })),
      /names no goldens directory/
    )
  })

  it('forms and reads golden keys per device and OS major', () => {
    assert.equal(
      goldenVariant('ios-phone', 'iPhone15', 'ios', 26),
      'ios-phone-iPhone15-ios26'
    )
    assert.deepEqual(
      parseGoldenKey(
        'platform/devices/tour#tour/settings-scrolled-ios-phone-iPhone15-1178x2556-ios27'
      ),
      {
        specId: 'platform/devices/tour',
        scenario: 'tour',
        checkpoint: 'settings-scrolled',
        deviceClass: 'ios-phone',
        model: 'iPhone15',
        width: 1178,
        height: 2556,
        os: 'ios',
        osMajor: 27
      }
    )
    // The form before OS-aware goldens is not one:
    assert.equal(
      parseGoldenKey('platform/devices/tour#tour/settings-scrolled-ios-phone'),
      undefined
    )
    assert.equal(parseGoldenKey('nonsense'), undefined)
    // The larger iPhone's class is its own, never read as ios-phone:
    assert.deepEqual(
      parseGoldenKey(
        'platform/devices/largePhone#walletList/wallet-list-ios-phone-plus-iPhone15Plus-1290x2796-ios26'
      ),
      {
        specId: 'platform/devices/largePhone',
        scenario: 'walletList',
        checkpoint: 'wallet-list',
        deviceClass: 'ios-phone-plus',
        model: 'iPhone15Plus',
        width: 1290,
        height: 2796,
        os: 'ios',
        osMajor: 26
      }
    )
    assert.equal(
      parseGoldenKey(
        'platform/devices/tour#tour/x-ipad-iPadA16-1640x2360-ios26'
      ),
      undefined
    )
    assert.equal(osMajorOf('26.6'), 26)
    assert.equal(osMajorOf('16'), 16)
    assert.equal(osMajorOf(undefined), undefined)
    assert.equal(osMajorOf('beta'), undefined)
  })

  it("names a phone's model from its hardware model, never one it does not know", () => {
    assert.equal(modelNameOf('iPhone15,4'), 'iPhone15')
    assert.equal(modelNameOf('iPhone15,5'), 'iPhone15Plus')
    assert.equal(modelNameOf('Pixel 6 Pro'), 'Pixel6Pro')
    assert.equal(modelNameOf('SM-S911U'), 'GalaxyS23')
    for (const unknown of ['iPhone99,9', 'toString', '', undefined])
      assert.equal(modelNameOf(unknown), undefined)
  })

  it('has a name for every model that loses nothing in a golden key', () => {
    // A key keeps letters and digits alone, so "Galaxy S23+" would share the
    // Galaxy S23's goldens. It is spelled "Galaxy S23 Plus":
    for (const [model, name] of Object.entries(modelsJson))
      assert.match(name, /^[A-Za-z0-9]+( [A-Za-z0-9]+)*$/, model)
  })

  it("fetches one other device's golden for a checkpoint the leased one has none of", async () => {
    const gui = checkout()
    const store = memoryStore()
    /** Pins a golden, and stores its image unless told not to. */
    const add = (name: string, stored = true): string => {
      const bytes = Buffer.from(name)
      const sha = sha256Of(bytes)
      writePin(gui, DEFAULT_SUITE, `${PREFIX}${name}`, sha)
      if (stored)
        store.objects.set(
          objectKey('develop', 'edge', `${PREFIX}${name}`, sha),
          bytes
        )
      return name
    }
    const pixel = add('home-android-phone-Pixel6Pro-1440x3120-android17')
    const iphone = add('home-ios-phone-iPhone15-1178x2556-ios27')
    const only = add('menu-ios-phone-iPhone15-1178x2556-ios27')
    const s23 = add('list-android-phone-GalaxyS23-1080x2340-android17')
    add('list-android-phone-Pixel6Pro-1440x3120-android17')
    const lines: string[] = []
    const fetch = async (variant: string): Promise<string[]> =>
      (
        await fetchGoldens(store, {
          checkout: gui,
          suite: DEFAULT_SUITE,
          stage: 'paul_x',
          prefix: PREFIX,
          variants: [variant],
          dir: join(gui, 'in'),
          say: line => lines.push(line)
        })
      ).map(row => row.goldenKey.slice(PREFIX.length))
    // Its own pin alone where it has one; else its OS's, else the other's:
    assert.deepEqual(await fetch('android-phone-GalaxyS23-android17'), [
      s23,
      pixel,
      only
    ])
    assert.ok(existsSync(join(gui, 'in', `${PREFIX}${pixel}.png`)))
    // Another device's image that no stage holds is said, and blocks nothing:
    const lost = add('lost-ios-phone-iPhone15-1178x2556-ios27', false)
    assert.deepEqual(await fetch('ios-phone-iPhone16-ios27'), [
      iphone,
      s23,
      only
    ])
    assert.ok(
      lines.some(
        line =>
          line.startsWith(`golden ${PREFIX}${lost} is pinned at `) &&
          line.endsWith('no image of that device to compare with')
      )
    )
  })

  describe("another device's golden", () => {
    const on = (rest: string): string => `${PREFIX}home-${rest}`
    const plus26 = on('ios-phone-plus-iPhone15Plus-1290x2796-ios26')
    const plus28 = on('ios-phone-plus-iPhone15Plus-1290x2796-ios28')
    const same26 = on('ios-phone-iPhone15-1178x2556-ios26')
    const other26 = on('ios-phone-iPhone14-1170x2532-ios26')
    const other27 = on('ios-phone-iPhone14-1170x2532-ios27')
    const pixel = on('android-phone-Pixel6Pro-1440x3120-android17')

    /** Pins `keys`, stores the images of `stored`, and fetches for a phone. */
    async function fetchFor(
      keys: string[],
      over: {
        stored?: string[]
        /** What the store answers for a key, in place of its image. */
        answer?: (object: string) => Buffer | undefined
        variants?: string[]
        stage?: string
      } = {}
    ): Promise<{ got: string[]; gets: string[]; lines: string[] }> {
      const gui = checkout()
      const store = memoryStore()
      const { stored = keys, answer, stage = 'paul_x' } = over
      for (const key of keys) {
        const sha = sha256Of(Buffer.from(key))
        writePin(gui, DEFAULT_SUITE, key, sha)
        if (stored.includes(key))
          store.objects.set(
            objectKey('develop', 'edge', key, sha),
            Buffer.from(key)
          )
      }
      const gets: string[] = []
      const lines: string[] = []
      const fetched = await fetchGoldens(
        {
          ...store,
          get: async object => {
            gets.push(object)
            return answer?.(object) ?? (await store.get(object))
          }
        },
        {
          checkout: gui,
          suite: DEFAULT_SUITE,
          stage,
          prefix: PREFIX,
          variants: over.variants ?? ['ios-phone-iPhone15-ios27'],
          dir: join(gui, 'in'),
          say: line => lines.push(line)
        }
      )
      return { got: fetched.map(row => row.goldenKey), gets, lines }
    }

    it('is one image, found in as many reads as stages, however many are pinned', async () => {
      const all = [plus26, plus28, same26, other26, other27, pixel]
      const { got, gets } = await fetchFor(all)
      assert.deepEqual(got, [same26])
      // paul_x, then develop:
      assert.equal(gets.length, 2)
    })

    it('is of the same class first, then the same model, then the newest OS major', async () => {
      const order = [same26, other27, other26, plus28, plus26]
      for (let i = 0; i < order.length; ++i) {
        const { got } = await fetchFor([...order.slice(i), pixel])
        assert.deepEqual(got, [order[i]])
      }
      assert.deepEqual((await fetchFor([pixel])).got, [pixel])
    })

    it('is one for each OS of a run on both', async () => {
      const { got } = await fetchFor([other26, other27, pixel], {
        variants: [
          'ios-phone-iPhone15-ios27',
          'android-phone-GalaxyS23-android17'
        ]
      })
      assert.deepEqual(got, [pixel, other27])
    })

    it('is the next one when no stage holds the first, or its bytes are wrong', async () => {
      const lost = await fetchFor([same26, other27], { stored: [other27] })
      assert.deepEqual(lost.got, [other27])
      assert.match(lost.lines[0], /which no stage of .* holds: no image of/)

      const wrong = await fetchFor([same26, other27], {
        answer: object =>
          object.includes(same26) ? Buffer.from('tampered') : undefined
      })
      assert.deepEqual(wrong.got, [other27])
      assert.match(
        wrong.lines[0],
        /do not match its pin [0-9a-f]{64}: no image of that device/
      )
    })

    it('is done without when the store cannot be read, after one failed read', async () => {
      const menu = same26.replace('home-', 'menu-')
      const { got, gets, lines } = await fetchFor([same26, other27, menu], {
        answer: () => {
          throw new Error('Spaces GET failed: 503')
        }
      })
      assert.deepEqual(got, [])
      assert.equal(gets.length, 1)
      assert.deepEqual(lines, [
        'Spaces GET failed: 503: no image of that device to compare with',
        `goldens: none fetched under ${PREFIX}`
      ])
    })

    it("never excuses the phone's own image", async () => {
      const own = on('ios-phone-iPhone15-1178x2556-ios27')
      await assert.rejects(
        fetchFor([own, other27], { stored: [other27] }),
        /which no stage of .* holds$/
      )
      await assert.rejects(
        fetchFor([own, other27], { answer: () => Buffer.from('tampered') }),
        { name: 'HarnessFault', message: /do not match its pin/ }
      )
      await assert.rejects(
        fetchFor([own, other27], {
          answer: () => {
            throw new Error('Spaces GET failed: 503')
          }
        }),
        /503/
      )
    })
  })

  it('finds an image stored under its old key, writing nothing, and blocks on an old pin', async () => {
    const gui = checkout()
    const store = memoryStore()
    const sha = sha256Of(IMAGE)
    const old = `${PREFIX}wallets-listed-ios-phone-ios26`
    writePin(gui, DEFAULT_SUITE, KEY, sha)
    store.objects.set(objectKey('develop', 'edge', old, sha), IMAGE)
    const options = {
      checkout: gui,
      suite: DEFAULT_SUITE,
      stage: 'paul_x',
      prefix: PREFIX,
      variants: ['ios-phone-iPhone15-ios26'],
      dir: join(gui, 'in')
    }
    assert.deepEqual(await fetchGoldens(store, options), [
      { goldenKey: KEY, sha, from: 'develop' }
    ])
    assert.ok(readFileSync(join(gui, 'in', `${KEY}.png`)).equals(IMAGE))
    assert.deepEqual(
      [...store.objects.keys()],
      [objectKey('develop', 'edge', old, sha)]
    )
    writePin(gui, DEFAULT_SUITE, old, sha)
    await assert.rejects(fetchGoldens(store, options), {
      name: 'Blocked',
      message: /is an old golden key.*rename its pin/
    })
  })

  it("accepts into the new pin path, per the leased device's OS", async () => {
    const gui = checkout()
    const runDir = join(gui, 'run')
    const key = `${PREFIX}settings-scrolled-android-phone-Pixel6Pro-1440x3120-android16`
    const candidate = join(runDir, 'goldens', `${key}.png`)
    mkdirSync(dirname(candidate), { recursive: true })
    writeFileSync(candidate, IMAGE)
    const store = memoryStore()
    const accepted = await acceptGoldens(store, {
      checkout: gui,
      suite: DEFAULT_SUITE,
      stage: 'paul_x',
      prefix: PREFIX,
      variants: ['android-phone-Pixel6Pro-android16'],
      runDir,
      recorded: [key],
      accept: ['settings-scrolled']
    })
    assert.equal(
      accepted[0].file,
      join(
        gui,
        'e2e',
        'goldens',
        'edge',
        'platform',
        'devices',
        'tour#tour',
        'settings-scrolled-android-phone-Pixel6Pro-1440x3120-android16.sha256'
      )
    )
    assert.ok(
      store.objects.has(objectKey('paul_x', 'edge', key, sha256Of(IMAGE)))
    )
  })

  it("accepts the leased device's candidate alone, whatever lies beside it", async () => {
    const gui = checkout()
    const runDir = join(gui, 'run')
    const others = [
      `${PREFIX}wallets-listed-ios-phone-iPhone16-1179x2556-ios26`,
      `${PREFIX}wallets-listed-ios-phone-iPhone15-1178x2556-ios27`,
      `${PREFIX}wallets-listed-ios-phone-plus-iPhone15Plus-1290x2796-ios26`,
      `${PREFIX}wallets-listed-android-phone-Pixel6Pro-1440x3120-android17`,
      `${PREFIX}menu-ios-phone-iPhone15-1178x2556-ios26`,
      `${KEY}-diff`
    ]
    for (const name of [KEY, ...others]) {
      const file = join(runDir, 'goldens', `${name}.png`)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, name === KEY ? IMAGE : Buffer.from(name))
    }
    const store = memoryStore()
    const accepted = await acceptGoldens(store, {
      checkout: gui,
      suite: DEFAULT_SUITE,
      stage: 'paul_x',
      prefix: PREFIX,
      variants: ['ios-phone-iPhone15-ios26'],
      runDir,
      recorded: [KEY, ...others],
      accept: ['wallets-listed']
    })
    const sha = sha256Of(IMAGE)
    assert.deepEqual(
      accepted.map(row => row.goldenKey),
      [KEY]
    )
    assert.deepEqual(
      [...store.objects.keys()],
      [objectKey('paul_x', 'edge', KEY, sha)]
    )
    assert.deepEqual(pinsFor(gui, DEFAULT_SUITE, PREFIX), [
      { goldenKey: KEY, sha }
    ])
  })

  it("accepts no candidate the run's result does not record", async () => {
    const gui = checkout()
    const runDir = join(gui, 'run')
    // An earlier run's in the same directory, at another screen size:
    const earlier = `${PREFIX}wallets-listed-ios-phone-iPhone15-880x1912-ios26`
    for (const name of [KEY, earlier]) {
      const file = join(runDir, 'goldens', `${name}.png`)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, name === KEY ? IMAGE : Buffer.from(name))
    }
    const lines: string[] = []
    const accept = async (recorded: string[]): Promise<string[]> =>
      (
        await acceptGoldens(memoryStore(), {
          checkout: gui,
          suite: DEFAULT_SUITE,
          stage: 'paul_x',
          prefix: PREFIX,
          variants: ['ios-phone-iPhone15-ios26'],
          runDir,
          recorded,
          accept: ['wallets-listed'],
          say: line => lines.push(line)
        })
      ).map(row => row.goldenKey)
    assert.deepEqual(await accept([]), [])
    assert.deepEqual(lines, [
      'nothing to accept for wallets-listed: no candidate in this run'
    ])
    assert.deepEqual(await accept([KEY]), [KEY])
    assert.deepEqual(
      pinsFor(gui, DEFAULT_SUITE, PREFIX).map(pin => pin.goldenKey),
      [KEY]
    )
  })

  it('looks up a stage, then its parents in order', () => {
    assert.deepEqual(chainOf(DEFAULT_SUITE, 'paul_e2eHarness'), [
      'paul_e2eHarness',
      'develop',
      'master'
    ])
    assert.deepEqual(chainOf(DEFAULT_SUITE, 'develop'), ['develop', 'master'])
    assert.deepEqual(chainOf(DEFAULT_SUITE, 'master'), ['master'])
    assert.deepEqual(chainOf({ directory: 'edge', parents: {} }, 'x'), ['x'])
    assert.equal(stageOf('paul/e2eHarness'), 'paul_e2eHarness')
    assert.equal(objectKey('s', 'edge', 'k', 'ab'), 'goldens/s/edge/k.ab.png')
  })

  it('fetches only the scenario pins for the run classes, from its own stage and then its parents', async () => {
    const gui = checkout()
    const sha = sha256Of(IMAGE)
    writePin(gui, DEFAULT_SUITE, KEY, sha)
    writePin(
      gui,
      DEFAULT_SUITE,
      `${PREFIX}wallets-listed-android-phone-Pixel6Pro-1440x3120-android16`,
      sha256Of(Buffer.from('android'))
    )
    writePin(
      gui,
      DEFAULT_SUITE,
      'accounts/login/wallets#hello/wallets-listed-ios-phone-iPhone15-1178x2556-ios26',
      sha256Of(Buffer.from('other spec'))
    )
    // Every device's pins of the scenario, none of another spec's:
    assert.deepEqual(
      pinsFor(gui, DEFAULT_SUITE, PREFIX).map(pin => pin.goldenKey),
      [
        `${PREFIX}wallets-listed-android-phone-Pixel6Pro-1440x3120-android16`,
        KEY
      ]
    )
    const store = memoryStore()
    store.objects.set(objectKey('develop', 'edge', KEY, sha), IMAGE)
    const dir = join(gui, 'run', 'goldens-in')
    const lines: string[] = []
    const fetched = await fetchGoldens(store, {
      checkout: gui,
      suite: DEFAULT_SUITE,
      stage: 'paul_x',
      prefix: PREFIX,
      variants: ['ios-phone-iPhone15-ios26'],
      dir,
      say: line => lines.push(line)
    })
    assert.deepEqual(fetched, [{ goldenKey: KEY, sha, from: 'develop' }])
    assert.ok(readFileSync(join(dir, `${KEY}.png`)).equals(IMAGE))
    assert.deepEqual(lines, [`goldens: 1 under ${PREFIX} from develop`])
    // The branch's own stage wins over develop:
    store.objects.set(objectKey('paul_x', 'edge', KEY, sha), IMAGE)
    assert.equal(
      (
        await fetchGoldens(store, {
          checkout: gui,
          suite: DEFAULT_SUITE,
          stage: 'paul_x',
          prefix: PREFIX,
          variants: ['ios-phone-iPhone15-ios26'],
          dir
        })
      )[0].from,
      'paul_x'
    )
    // None pinned:
    const none: string[] = []
    assert.deepEqual(
      await fetchGoldens(store, {
        checkout: gui,
        suite: DEFAULT_SUITE,
        stage: 'paul_x',
        prefix: 'x#y/',
        variants: ['ios-phone-iPhone15-ios26'],
        dir,
        say: line => none.push(line)
      }),
      []
    )
    assert.deepEqual(none, ['goldens: none pinned under x#y/'])
  })

  it('blocks naming a pin no stage holds, and refuses bytes that do not match', async () => {
    const gui = checkout()
    const sha = sha256Of(IMAGE)
    writePin(gui, DEFAULT_SUITE, KEY, sha)
    const store = memoryStore()
    await assert.rejects(
      fetchGoldens(store, {
        checkout: gui,
        suite: DEFAULT_SUITE,
        stage: 'paul_x',
        prefix: PREFIX,
        variants: ['ios-phone-iPhone15-ios26'],
        dir: join(gui, 'in')
      }),
      (error: Error) => {
        assert.equal(error.name, 'Blocked')
        assert.equal(
          error.message,
          `golden ${KEY} is pinned at ${sha}, which no stage of paul_x > develop > master holds`
        )
        return true
      }
    )
    store.objects.set(
      objectKey('master', 'edge', KEY, sha),
      Buffer.from('tampered')
    )
    await assert.rejects(
      fetchGoldens(store, {
        checkout: gui,
        suite: DEFAULT_SUITE,
        stage: 'paul_x',
        prefix: PREFIX,
        variants: ['ios-phone-iPhone15-ios26'],
        dir: join(gui, 'in')
      }),
      /do not match its pin/
    )
    const bad = pinFile(gui, DEFAULT_SUITE, KEY)
    writeFileSync(bad, 'not a hash\n')
    assert.throws(() => pinsFor(gui, DEFAULT_SUITE, PREFIX), /holds no SHA-256/)
  })

  it('accepts into the run stage only, rewrites the pin, and refuses develop and master', async () => {
    const gui = checkout()
    const runDir = join(gui, 'run')
    const candidate = join(runDir, 'goldens', `${KEY}.png`)
    mkdirSync(dirname(candidate), { recursive: true })
    writeFileSync(candidate, IMAGE)
    const store = memoryStore()
    const lines: string[] = []
    const accepted = await acceptGoldens(store, {
      checkout: gui,
      suite: DEFAULT_SUITE,
      stage: 'paul_e2eHarness',
      prefix: PREFIX,
      variants: ['ios-phone-iPhone15-ios26'],
      runDir,
      recorded: [KEY],
      accept: ['wallets-listed', 'settings-scrolled'],
      say: line => lines.push(line)
    })
    const sha = sha256Of(IMAGE)
    assert.deepEqual(
      accepted.map(row => [row.goldenKey, row.sha, row.before]),
      [[KEY, sha, undefined]]
    )
    assert.deepEqual(
      [...store.objects.keys()],
      [objectKey('paul_e2eHarness', 'edge', KEY, sha)]
    )
    assert.equal(
      readFileSync(pinFile(gui, DEFAULT_SUITE, KEY), 'utf8'),
      `${sha}\n`
    )
    assert.ok(
      lines.some(
        line =>
          line ===
          'nothing to accept for settings-scrolled: no candidate in this run'
      )
    )
    // Again, over the pin it wrote:
    const again = await acceptGoldens(store, {
      checkout: gui,
      suite: DEFAULT_SUITE,
      stage: 'paul_e2eHarness',
      prefix: PREFIX,
      variants: ['ios-phone-iPhone15-ios26'],
      runDir,
      recorded: [KEY],
      accept: ['wallets-listed']
    })
    assert.equal(again[0].before, sha)
    for (const stage of ['develop', 'master']) {
      assert.throws(() => {
        checkAccept(stage, ['wallets-listed'])
      }, new RegExp(`never ${stage}`))
      await assert.rejects(
        acceptGoldens(store, {
          checkout: gui,
          suite: DEFAULT_SUITE,
          stage,
          prefix: PREFIX,
          variants: ['ios-phone-iPhone15-ios26'],
          runDir,
          recorded: [KEY],
          accept: ['wallets-listed']
        }),
        /writes the run's own stage only/
      )
    }
    checkAccept('develop', [])
    // A bucket that does not read back:
    const lossy = { ...memoryStore(), get: async () => undefined }
    await assert.rejects(
      acceptGoldens(lossy, {
        checkout: gui,
        suite: DEFAULT_SUITE,
        stage: 'paul_x',
        prefix: PREFIX,
        variants: ['ios-phone-iPhone15-ios26'],
        runDir,
        recorded: [KEY],
        accept: ['wallets-listed']
      }),
      /did not read back/
    )
  })

  it('merge --dry-run changes nothing; merge copies onto the parent, empties the stage and records it', async () => {
    const store = memoryStore()
    store.objects.set('goldens/paul_x/edge/a.11.png', Buffer.from('a'))
    store.objects.set('goldens/paul_x/edge/b.22.png', Buffer.from('b'))
    store.objects.set('goldens/develop/edge/b.22.png', Buffer.from('b'))
    const before = new Map(store.objects)
    const lines: string[] = []
    assert.deepEqual(
      await mergeStages(store, {
        from: 'paul_x',
        to: 'develop',
        dryRun: true,
        say: line => lines.push(line)
      }),
      { objects: 2, copied: 0 }
    )
    assert.deepEqual(store.objects, before)
    assert.deepEqual(lines, [
      'dry run: would copy 1 of 2 object(s) from paul_x to develop, then empty goldens/paul_x/',
      '  goldens/paul_x/edge/a.11.png'
    ])
    const done = await mergeStages(store, {
      from: 'paul_x',
      to: 'develop',
      now: () => new Date('2026-12-04T12:00:00Z')
    })
    assert.deepEqual(done, { objects: 2, copied: 1 })
    assert.deepEqual([...store.objects.keys()].sort(), [
      'goldens/develop/edge/a.11.png',
      'goldens/develop/edge/b.22.png',
      'promotions/paul_x.json'
    ])
    assert.deepEqual(
      JSON.parse(String(store.objects.get('promotions/paul_x.json'))),
      {
        from: 'paul_x',
        to: 'develop',
        objects: 2,
        copied: 1,
        at: '2026-12-04T12:00:00.000Z'
      }
    )
    await assert.rejects(
      mergeStages(store, { from: 'develop', to: 'develop' }),
      /two different stages/
    )
    await assert.rejects(
      mergeStages(store, { from: 'develop', to: 'paul_x' }),
      /copies a stage onto one of its parents only: paul_x is not in develop > master \(e2e\/goldens\.json\)/
    )
    // Only onto a stage of from's chain, from goldens.json:
    await assert.rejects(
      mergeStages(store, { from: 'paul_x', to: 'paul_y' }),
      /paul_y is not in paul_x > develop > master/
    )
    await assert.rejects(
      mergeStages(store, { from: 'master', to: 'develop' }),
      /develop is not in master/
    )
    const custom = { directory: 'edge', parents: { '*': ['staging'] } }
    store.objects.set('goldens/paul_z/edge/c.33.png', Buffer.from('c'))
    assert.deepEqual(
      await mergeStages(store, {
        from: 'paul_z',
        to: 'staging',
        suite: custom
      }),
      { objects: 1, copied: 1 }
    )
    await assert.rejects(
      mergeStages(store, { from: 'paul_z', to: 'develop', suite: custom }),
      /develop is not in paul_z > staging/
    )
    const vanishing = {
      ...memoryStore(),
      list: async () => ['goldens/a/edge/x.png']
    }
    await assert.rejects(
      mergeStages(vanishing, { from: 'a', to: 'develop' }),
      /vanished/
    )
  })

  it('drop refuses a stage with no promotion, and develop and master; then deletes it', async () => {
    const store = memoryStore()
    store.objects.set('goldens/paul_x/edge/a.11.png', Buffer.from('a'))
    await assert.rejects(
      dropStage(store, { stage: 'paul_x' }),
      /goldens\/paul_x\/ was never promoted \(no promotions\/paul_x\.json\); it is kept/
    )
    for (const stage of ['develop', 'master'])
      await assert.rejects(
        dropStage(store, { stage }),
        new RegExp(`never deletes ${stage}`)
      )
    store.objects.set('promotions/paul_x.json', Buffer.from('{}'))
    await assert.rejects(
      dropStage(store, { stage: 'paul_x' }),
      /names no stage it promoted to/
    )
    store.objects.set('promotions/paul_x.json', Buffer.from('{ not json'))
    await assert.rejects(
      dropStage(store, { stage: 'paul_x' }),
      /names no stage/
    )
    store.objects.set(
      'promotions/paul_x.json',
      Buffer.from(JSON.stringify({ from: 'paul_x', to: 'develop' }))
    )
    store.objects.set('goldens/develop/edge/a.11.png', Buffer.from('a'))
    const lines: string[] = []
    assert.equal(
      await dropStage(store, {
        stage: 'paul_x',
        say: line => lines.push(line)
      }),
      1
    )
    assert.equal(store.objects.has('goldens/paul_x/edge/a.11.png'), false)
    assert.equal(store.objects.has('goldens/develop/edge/a.11.png'), true)
    assert.deepEqual(lines, ['dropped goldens/paul_x/ (1 object(s))'])
  })

  it('drop keeps a stage holding an image accepted after its promotion', async () => {
    const store = memoryStore()
    await mergeStages(store, { from: 'paul_x', to: 'develop' })
    // Accepted after the merge, so in no promoted stage:
    store.objects.set('goldens/paul_x/edge/late.44.png', Buffer.from('late'))
    await assert.rejects(
      dropStage(store, { stage: 'paul_x' }),
      /goldens\/paul_x\/ holds 1 object\(s\) not in develop, accepted after its promotion; kept: goldens\/paul_x\/edge\/late\.44\.png/
    )
    assert.equal(store.objects.has('goldens/paul_x/edge/late.44.png'), true)
  })

  it('reaches the bucket through the Spaces client', async () => {
    const calls: string[] = []
    const s3: any = {
      getObject: async (key: unknown, bucket: string, object: string) => {
        calls.push(`get ${bucket}/${object}`)
        return undefined
      },
      putObject: async (
        key: unknown,
        bucket: string,
        object: string,
        body: Buffer,
        type: string
      ) => {
        calls.push(`put ${bucket}/${object} ${type}`)
      },
      listObjects: async (key: unknown, bucket: string, prefix: string) => {
        calls.push(`list ${bucket}/${prefix}`)
        return []
      },
      deleteObject: async (key: unknown, bucket: string, object: string) => {
        calls.push(`delete ${bucket}/${object}`)
      }
    }
    const store = goldenStore(
      s3,
      { accessKey: 'a', secretKey: 'b' },
      'fixture-bucket'
    )
    await store.get('k')
    await store.put('k', Buffer.from('x'))
    await store.put('j', Buffer.from('x'), 'application/json')
    await store.list('p/')
    await store.remove('k')
    assert.deepEqual(calls, [
      'get fixture-bucket/k',
      'put fixture-bucket/k image/png',
      'put fixture-bucket/j application/json',
      'list fixture-bucket/p/',
      'delete fixture-bucket/k'
    ])
    assert.equal(existsSync(pinFile('/nowhere', DEFAULT_SUITE, 'x')), false)
  })
})
