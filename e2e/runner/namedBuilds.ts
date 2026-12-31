// The builds a run installs by name. A spec's `builds` names them and gives
// each a default, and `run --build <name>=<commit>` chooses others. `app` is
// installed before the scenario; the scenario installs any other over it, with
// `ctx.installOver`.
//
// A build's value is `run`, the build the run makes or reuses for its own
// composition, or a commit, whose e2e build Mason already has: none is
// requested for it.
//
// A phone takes a build over another, keeping the app's data, only when both
// are one app with one signing, and Android only when the version code is not
// lower. That is checked on the builds' own files (appFile.ts), before a stack
// or a phone is taken and again at each install.

import { errorMessage } from '../../src/util/errorMessage'
import type { InstalledBuild } from '../core/context'
import { type AppFile, readAppFile } from './appFile'
import type { MasonBuild, Platform } from './compositions/build/mason'
import type { DevicesClient } from './devices'
import { Blocked, HarnessFault } from './errors'

/** The build installed before the scenario starts. */
export const FIRST_BUILD = 'app'
/** The value of a build that is the run's own. */
export const RUN_BUILD = 'run'

const COMMIT = /^[0-9a-f]{7,40}$/

/** Whether a build's value is a commit, whole or its first 7 digits or more. */
export const isCommit = (value: string): boolean => COMMIT.test(value)

/** Reads `--build <name>=<commit>`, each repeated. */
export function buildFlags(values: string[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const given of values) {
    const eq = given.indexOf('=')
    const name = given.slice(0, Math.max(eq, 0))
    const value = given.slice(eq + 1).toLowerCase()
    if (name === '' || !(value === RUN_BUILD || isCommit(value)))
      throw new Blocked(
        `--build takes <name>=<commit>, a commit's first 7 digits or more, or ${RUN_BUILD} for the run's own build, not ${given}`
      )
    if (out[name] != null) throw new Blocked(`--build names ${name} twice`)
    out[name] = value
  }
  return out
}

/** Each of the spec's builds: `--build`'s value, else the spec's own. */
export function chosenBuilds(
  specId: string,
  declared: Record<string, string> = {},
  given: Record<string, string> = {}
): Record<string, string> {
  const known = { [FIRST_BUILD]: RUN_BUILD, ...declared }
  for (const name of Object.keys(given))
    if (!Object.keys(known).includes(name))
      throw new Blocked(
        `${specId} has no build ${name}; it has ${Object.keys(known).join(
          ', '
        )}`
      )
  return { ...known, ...given }
}

/** A named build, found and downloaded. */
export interface NamedBuild {
  name: string
  build: MasonBuild
  /** The downloaded file, and what it says of itself. */
  file: string
  about: AppFile
}

/** What a scenario and `result.json` are told of a named build. */
export const installedOf = ({
  name,
  build
}: Pick<NamedBuild, 'name' | 'build'>): InstalledBuild => ({
  name,
  commit: build.commit,
  id: String(build.id),
  version: build.version,
  buildNumber: build.buildNumber
})

/** Downloads a named build, unless it is kept already, and reads its file. */
export async function readNamed(
  name: string,
  build: MasonBuild,
  platform: Platform,
  download: (build: MasonBuild) => Promise<string>
): Promise<NamedBuild> {
  const file = await download(build)
  return { name, build, file, about: readAppFile(file, platform) }
}

/** A named build as a message says it: `upgrade (0123abcdef)`. */
const said = ({ name, build }: NamedBuild): string =>
  `${name} (${build.commit.slice(0, 10)})`

/** Why a phone would refuse `to` over `from`, or undefined when it would not. */
export function installOverProblem(
  from: NamedBuild,
  to: NamedBuild,
  platform: Platform
): string | undefined {
  const start = `the ${platform} build ${said(
    to
  )} cannot be installed over ${said(from)}`
  const [a, b] = [from.about, to.about]
  if (a.appId !== b.appId)
    return `${start}: it is another app, ${b.appId}, not ${a.appId}`
  if (a.signer !== b.signer)
    return `${start}: it is signed by another ${
      platform === 'ios' ? 'team' : 'certificate'
    }, ${b.signer}, not ${a.signer}`
  if (
    platform === 'android' &&
    a.versionCode != null &&
    b.versionCode != null &&
    b.versionCode < a.versionCode
  )
    return `${start}: its version code ${b.versionCode} is lower than ${a.versionCode}, and Android refuses a downgrade`
}

/** What is installed on a run's phones, and how another build goes over it. */
export interface Installs {
  /** The build on a role's phone. */
  current: (role: string) => Pick<NamedBuild, 'name' | 'build'>
  /** Installs a named build over it, with no uninstall. The app is not running after. */
  over: (role: string, name: string) => Promise<NamedBuild>
}

export function makeInstalls(options: {
  platform: Platform
  /** What each phone starts with. */
  first: Pick<NamedBuild, 'name' | 'build'>
  /** The builds that were read, the first among them; none when it is the only one. */
  builds: Record<string, NamedBuild>
  /** Role → its phone. */
  phones: Record<string, string>
  devices: Pick<DevicesClient, 'detach' | 'install'>
  say: (line: string) => void
  /**
   * Hears the id of the build a phone holds: none from before an install is
   * sent until it has answered, since Mason may have run one whose answer was
   * lost.
   */
  onHeld?: (buildId: number | undefined) => void
}): Installs {
  const { platform, first, builds, phones, devices, say, onHeld } = options
  const held = new Map<string, NamedBuild>()
  return {
    current: role => held.get(role) ?? first,
    over: async (role, name) => {
      const from = held.get(role) ?? builds[FIRST_BUILD]
      const to = builds[name]
      if (from == null || to == null)
        throw new HarnessFault(
          `this run has no build ${name} to install over another`
        )
      const problem = installOverProblem(from, to, platform)
      if (problem != null) throw new Blocked(problem)
      const phone = phones[role]
      say(`${phone}: installing ${said(to)} over ${said(from)}`)
      // An open session keeps the options it was opened with, among them the
      // file an iPhone's clearState installs:
      await devices.detach(phone)
      onHeld?.(undefined)
      try {
        await devices.install(phone, { app: to.file })
      } catch (error) {
        if (error instanceof Blocked) throw error
        throw new HarnessFault(
          `installing ${said(to)} over ${said(
            from
          )} on ${phone} failed: ${errorMessage(error)}`
        )
      }
      held.set(role, to)
      onHeld?.(to.build.id)
      say(`${phone}: installed ${said(to)}`)
      return to
    }
  }
}
