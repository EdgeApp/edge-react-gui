/**
 * @jest-environment node
 */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from '@jest/globals'

import { checkTree, laneProblems, lanesOf, readLanes } from './lanes'
import { type Loaders, specIdFor, validateTree } from './validate'

const E2E_DIR = join(__dirname, '..')

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'lanes-test-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

const phone = (cls: string): object => ({
  devices: [{ role: 'phone', needs: { class: cls }, simulator: 'never' }]
})

/** A valid spec with scenarios `one` and `two`, 10 minutes each. */
const base = {
  title: 'A thing',
  kind: 'e2e',
  covers: [],
  surfaces: {
    'ios-app': phone('ios-phone'),
    'android-app': phone('android-phone')
  },
  stack: 'isolated',
  world: 'fixture',
  apps: ['edge-ios', 'edge-android'],
  minutes: 10,
  scenarios: { one: async () => {}, two: async () => {} }
}

const lane = {
  id: 'LANE1',
  name: 'things',
  world: 'fixture',
  funds: false,
  push: 'capture',
  scenarios: ['cat/thing#one', 'cat/thing#two']
}

/** Writes a file per spec and `lanes.json`; answers loaders that give the specs. */
function writeTree(
  lanes: unknown,
  specs: Record<string, object> = { 'cat/thing': {} }
): Loaders {
  for (const id of Object.keys(specs)) {
    const file = join(dir, 'tests', `${id}.e2e.ts`)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, '')
  }
  writeFileSync(join(dir, 'lanes.json'), JSON.stringify({ lanes }))
  return {
    spec: path => {
      const id = specIdFor(dir, path)
      return { ...base, id, ...specs[id] }
    },
    world: () => undefined
  }
}

/** The problems of `lanes.json` over the given specs. */
function problemsOf(lanes: unknown, specs?: Record<string, object>): string[] {
  return checkTree(dir, false, writeTree(lanes, specs)).problems
}

describe('the lane rules', () => {
  it('pass a good lane', () => {
    expect(problemsOf([lane])).toEqual([])
  })

  it('refuse a mixed world kind: a fixture-world scenario in a fresh lane', () => {
    expect(
      problemsOf([{ ...lane, world: 'fresh', scenarios: ['cat/thing#one'] }], {
        'cat/thing': { scenarios: { one: async () => {} } }
      })
    ).toEqual([
      "lanes.json: things (LANE1): world: cat/thing#one needs fixture, not the lane's fresh"
    ])
  })

  it('refuse a mixed push mode: a deliver scenario in a capture lane', () => {
    const specs = {
      'cat/thing': { stackOptions: { two: { push: 'deliver' } } }
    }
    expect(problemsOf([lane], specs)).toEqual([
      "lanes.json: things (LANE1): push: cat/thing#two needs deliver, not the lane's capture"
    ])
    expect(problemsOf([{ ...lane, push: 'deliver' }], specs)).toEqual([
      "lanes.json: things (LANE1): push: cat/thing#one needs capture, not the lane's deliver"
    ])
  })

  it("refuse a lane over 30 minutes, by its scenarios' own minutes", () => {
    expect(
      problemsOf([lane], { 'cat/thing': { minutes: { one: 20, two: 11 } } })
    ).toEqual([
      'lanes.json: things (LANE1): minutes: its scenarios take 31, over 30'
    ])
    expect(
      problemsOf([lane], { 'cat/thing': { minutes: { one: 20, two: 10 } } })
    ).toEqual([])
  })

  it('refuse a scenario in two lanes, in none, or that does not exist', () => {
    expect(
      problemsOf([
        lane,
        { ...lane, id: 'LANE2', name: 'more', scenarios: ['cat/thing#one'] }
      ])
    ).toEqual([
      'lanes.json: cat/thing#one is listed 2 times: things (LANE1), more (LANE2)'
    ])
    expect(
      problemsOf([{ ...lane, scenarios: ['cat/thing#one', 'cat/thing#one'] }])
    ).toEqual([
      'lanes.json: things (LANE1): scenarios: cat/thing#one is listed 2 times',
      'lanes.json: cat/thing#two is in no lane'
    ])
    expect(
      problemsOf([{ ...lane, scenarios: [...lane.scenarios, 'cat/thing#no'] }])
    ).toEqual([
      'lanes.json: things (LANE1): scenarios: cat/thing#no names no scenario'
    ])
  })

  it('refuse a funds mark that its scenarios do not give it', () => {
    expect(problemsOf([{ ...lane, funds: true }])).toEqual([
      'lanes.json: things (LANE1): funds: is true, and none of its scenarios declares funds'
    ])
    const specs = { 'cat/thing': { funds: true, cli: true } }
    expect(problemsOf([lane], specs)).toEqual([
      'lanes.json: things (LANE1): funds: is false, and one of its scenarios declares funds'
    ])
    expect(problemsOf([{ ...lane, funds: true }], specs)).toEqual([])
    // Nor of one whose scenario is not known:
    expect(
      problemsOf([
        lane,
        {
          ...lane,
          id: 'LANE2',
          name: 'more',
          funds: true,
          scenarios: ['cat/gone#one']
        }
      ])
    ).toEqual([
      'lanes.json: more (LANE2): scenarios: cat/gone#one names no scenario'
    ])
    // Nothing says otherwise of a lane that is still empty:
    expect(
      problemsOf([
        lane,
        { ...lane, id: 'LANE2', name: 'empty', funds: true, scenarios: [] }
      ])
    ).toEqual([])
  })

  it('refuse an iOS class its scenarios do not need', () => {
    expect(problemsOf([{ ...lane, iosClass: 'ios-phone-plus' }])).toEqual([
      "lanes.json: things (LANE1): iosClass: cat/thing#one needs ios-phone, not the lane's ios-phone-plus",
      "lanes.json: things (LANE1): iosClass: cat/thing#two needs ios-phone, not the lane's ios-phone-plus"
    ])
    const plus = {
      'cat/thing': {
        apps: ['edge-ios'],
        surfaces: { 'ios-app': phone('ios-phone-plus') }
      }
    }
    expect(problemsOf([{ ...lane, iosClass: 'ios-phone-plus' }], plus)).toEqual(
      []
    )
    expect(problemsOf([lane], plus)).toHaveLength(2)
    // An Android-only scenario needs no iOS class:
    const android = {
      'cat/thing': {
        apps: ['edge-android'],
        surfaces: { 'android-app': phone('android-phone') }
      }
    }
    expect(problemsOf([lane], android)).toEqual([])
  })

  it('refuse a repeated id or name', () => {
    const empty = { ...lane, scenarios: [] }
    expect(problemsOf([lane, { ...empty, name: 'more' }])).toEqual([
      'lanes.json: id LANE1 is used by more than 1 lane'
    ])
    expect(problemsOf([lane, { ...empty, id: 'LANE2' }])).toEqual([
      'lanes.json: name things is used by more than 1 lane'
    ])
  })

  it('wait for valid specs, so a broken one is reported once', () => {
    expect(problemsOf([lane], { 'cat/thing': { title: '' } })).toEqual([
      'tests/cat/thing.e2e.ts: title is required'
    ])
  })

  it('run in strict mode beside its own problems', () => {
    const loaders = writeTree([{ ...lane, funds: true }])
    expect(checkTree(dir, true, loaders).problems).toEqual([
      'manifest.json is stale: run npm run -s e2e -- manifest',
      'lanes.json: things (LANE1): funds: is true, and none of its scenarios declares funds'
    ])
  })
})

describe('readLanes', () => {
  it('reports a missing file, bad JSON and a file with no lanes', () => {
    expect(readLanes(dir)).toEqual({
      lanes: [],
      problems: ['lanes.json: does not exist']
    })
    const loaders = writeTree([])
    for (const text of ['[]', '{}', 'null', '{"lanes":{}}']) {
      writeFileSync(join(dir, 'lanes.json'), text)
      expect(readLanes(dir)).toEqual({
        lanes: [],
        problems: ['lanes.json: must hold a list of lanes']
      })
    }
    writeFileSync(join(dir, 'lanes.json'), '{')
    // The unread file is the only problem, not each scenario without a lane:
    const { problems } = checkTree(dir, false, loaders)
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatch(/^lanes\.json: cannot be read: SyntaxError/)
  })

  it('names the lane and the field of each wrongly shaped entry', () => {
    const bad: Array<[object, string]> = [
      [{ id: 'five' }, 'things five: id must be LANE<n>'],
      [{ name: 'a b/c' }, 'a b/c LANE1: name must be letters, digits, - and _'],
      [{ name: 'a/b' }, 'a/b LANE1: name must be letters, digits, - and _'],
      [{ name: '-a' }, '-a LANE1: name must be letters, digits, - and _'],
      [{ id: 'LANE0' }, 'things LANE0: id must be LANE<n>'],
      [{ name: undefined }, 'LANE1: name must be letters, digits, - and _'],
      [
        { world: 'shared' },
        'things LANE1: world must be fixture or fresh or secret'
      ],
      [{ funds: 'yes' }, 'things LANE1: funds must be true or false'],
      [{ funds: undefined }, 'things LANE1: funds must be true or false'],
      [{ push: 'loud' }, 'things LANE1: push must be capture or deliver'],
      [
        { iosClass: 'android-phone' },
        'things LANE1: iosClass must be ios-phone or ios-phone-plus'
      ],
      [
        { iosClass: null },
        'things LANE1: iosClass must be ios-phone or ios-phone-plus'
      ],
      [{ with: ['a=b'] }, 'things LANE1: with must map modules to refs'],
      [{ with: { a: '' } }, 'things LANE1: with must map modules to refs'],
      [{ note: '' }, 'things LANE1: note must be a text'],
      [{ note: 1 }, 'things LANE1: note must be a text'],
      [{ scenarios: 'one' }, 'things LANE1: scenarios must list scenario ids'],
      [{ scenarios: [1] }, 'things LANE1: scenarios must list scenario ids'],
      [{ iosclass: 'ios-phone' }, 'things LANE1: has no field iosclass']
    ]
    for (const [over, problem] of bad) {
      writeTree([{ ...lane, ...over }])
      expect(readLanes(dir)).toEqual({
        lanes: [],
        problems: [`lanes.json: ${problem}`]
      })
    }
    // A good entry beside a bad one is still answered:
    const full = { ...lane, with: { a: 'b' }, iosClass: 'ios-phone' }
    writeTree([null, full])
    expect(readLanes(dir)).toEqual({
      lanes: [full],
      problems: ['lanes.json: lane 1 must be an object']
    })
  })
})

describe("this checkout's lanes.json", () => {
  it('holds 31 lanes with no problem, and each manifest scenario in one', () => {
    expect(checkTree(E2E_DIR, true).problems).toEqual([])
    const { lanes } = readLanes(E2E_DIR)
    expect(lanes).toHaveLength(31)
    const manifest: { scenarios: Array<{ id: string }> } = JSON.parse(
      readFileSync(join(E2E_DIR, 'manifest.json'), 'utf8')
    )
    for (const { id } of manifest.scenarios) {
      expect(lanesOf(lanes, id)).toHaveLength(1)
    }
  })

  it('lets one lane be checked on its own', () => {
    const { specs } = validateTree(E2E_DIR, false)
    const rates = readLanes(E2E_DIR).lanes.find(
      ({ name }) => name === 'platform-rates'
    )!
    expect(laneProblems(rates, specs)).toEqual([])
    expect(laneProblems({ ...rates, push: 'deliver' }, specs)).toHaveLength(
      rates.scenarios.length
    )
  })
})
