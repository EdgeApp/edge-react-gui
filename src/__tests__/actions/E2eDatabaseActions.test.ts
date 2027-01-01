import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { damageAccountDatabases } from 'edge-core-js'
import { existsSync, readFileSync } from 'fs'
import { join } from 'path'

import { launchDeepLink } from '../../actions/DeepLinkingActions'
import { damageDatabasesFromLink } from '../../actions/E2eDatabaseActions'
import { Airship } from '../../components/services/AirshipInstance'
import { fakeDeepLinkState } from '../../util/fake/fakeDeepLinkState'

jest.mock('edge-core-js', () => ({
  ...jest.requireActual<Record<string, unknown>>('edge-core-js'),
  damageAccountDatabases: jest.fn()
}))

const damageCall = jest.mocked(damageAccountDatabases)

beforeEach(() => {
  damageCall.mockReset()
  damageCall.mockImplementation(async mode => ({
    files: 2,
    marked: mode === 'check' ? 0 : 2
  }))
})

describe('damageDatabasesFromLink', () => {
  it('asks the core for each kind of damage and says what it did', async () => {
    for (const [damage, marked] of [
      ['header', 2],
      ['pages', 2],
      ['check', 0]
    ] as const) {
      damageCall.mockClear()
      expect(await damageDatabasesFromLink(damage, false)).toEqual({
        title: 'Database test',
        message: `Database files: 2, damaged: ${marked}`
      })
      expect(damageCall.mock.calls).toEqual([[damage]])
    }
  })

  it('leaves the files alone while an account is logged in', async () => {
    expect(await damageDatabasesFromLink('header', true)).toEqual({
      title: 'Database test refused',
      message: 'Log out first.'
    })
    expect(damageCall).not.toHaveBeenCalled()
  })

  it("shows the core's reason when it refuses", async () => {
    // The native module rejects with an `Error`, but anything can be thrown:
    for (const error of [
      new Error('A database is open'),
      'A database is open'
    ]) {
      damageCall.mockRejectedValueOnce(error)
      expect(await damageDatabasesFromLink('pages', false)).toEqual({
        title: 'Database test failed',
        message: 'A database is open'
      })
    }
  })
})

describe('launchDeepLink e2eDatabase', () => {
  it('hands over whether an account is logged in, and shows the answer', async () => {
    const showSpy = jest.spyOn(Airship, 'show').mockImplementation(async () => {
      return 'ok'
    })
    try {
      for (const [loggedIn, title] of [
        // Logged out, the core reducer's placeholder has no `loggedIn`:
        [undefined, 'Database test'],
        [false, 'Database test'],
        [true, 'Database test refused']
      ] as const) {
        showSpy.mockClear()
        const state: any = fakeDeepLinkState({
          account: loggedIn == null ? {} : { loggedIn },
          context: { localUsers: [] },
          disklet: {}
        })
        expect(
          await launchDeepLink({} as any, {
            type: 'e2eDatabase',
            damage: 'header'
          })(jest.fn() as any, () => state)
        ).toBe(true)
        expect(showSpy).toHaveBeenCalledTimes(1)
        const modal: any = (showSpy.mock.calls[0][0] as any)({})
        expect(modal.props.title).toBe(title)
      }
      expect(damageCall).toHaveBeenCalledTimes(2)
    } finally {
      showSpy.mockRestore()
    }
  })
})

/**
 * The native half of the damage is compiled in by a flag of its own. Both
 * platforms have to take it from the setting the link itself needs, which
 * only the Masonfile's e2e variant turns on.
 */
describe('the native EDGE_CORE_TESTING flag', () => {
  const root = join(__dirname, '../../..')
  const read = (path: string): string => readFileSync(join(root, path), 'utf8')

  it('follows ENABLE_E2E_STACKS on Android', () => {
    const lines = read('android/build.gradle')
    expect(lines.match(/edgeCoreTesting/g)).toHaveLength(1)
    expect(lines).toMatch(
      /ext\.edgeCoreTesting = configJson\.exists\(\) &&\s+new groovy\.json\.JsonSlurper\(\)\.parse\(configJson\)\.ENABLE_E2E_STACKS == true\n/
    )
    // The app's own build never sets it either:
    expect(read('android/app/build.gradle')).not.toMatch(/edge_?core_?testing/i)
    const properties = 'android/gradle.properties'
    expect(existsSync(join(root, properties))).toBe(true)
    expect(read(properties)).not.toMatch(/edge_?core_?testing/i)
  })

  it('follows ENABLE_E2E_STACKS on iOS', () => {
    const podfile = read('ios/Podfile')
    expect(podfile).toMatch(
      /edge_core_testing = File\.exist\?\(config_json\) &&\s+JSON\.parse\(File\.read\(config_json\)\)\['ENABLE_E2E_STACKS'\] == true\n/
    )
    // The flag is only ever added behind that check, to the core alone:
    expect(podfile.match(/'EDGE_CORE_TESTING'/g)).toHaveLength(1)
    expect(podfile).toMatch(
      /if edge_core_testing && target\.name == 'edge-core-js'\n[^\n]*\n[^\n]*'EDGE_CORE_TESTING'[^\n]*\n\s*end/
    )
    expect(read('ios/edge.xcodeproj/project.pbxproj')).not.toContain(
      'EDGE_CORE_TESTING'
    )
  })
})
