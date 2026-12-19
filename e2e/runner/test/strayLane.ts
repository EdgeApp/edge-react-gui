// A lane in a process of its own, for lanes.test.ts, since only a real process
// shows the code Node exits with, or that a printed line nobody reads does not
// stop it. Its scenario answers `blocked`. The call argv[2] names, one the
// lane's end makes, throws from a timer and never answers; with `unread`, none
// does, and each line goes to stderr too. `leases` in the run directory,
// argv[3], then has how many leases the lane left.

import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { runLane } from '../lanes'
import { loadSpec } from '../load'
import { fakeMason } from './fakeMason'
import { FIXTURE_SPEC, fixtureCheckout, runDeps } from './fakeRun'

async function main(call: string, runDir: string): Promise<number> {
  const { checkout, harness } = fixtureCheckout({
    spec: FIXTURE_SPEC.replace(
      /hello: async [^]*/,
      "hello: async () => 'blocked' } }"
    )
  })
  const lane = {
    id: 'LANE1',
    name: 'logins',
    world: 'fixture',
    funds: false,
    push: 'capture',
    scenarios: ['accounts/login/wallets#hello']
  }
  writeFileSync(
    join(checkout, 'e2e', 'lanes.json'),
    JSON.stringify({ lanes: [lane] })
  )
  const fake = fakeMason()
  await fake.target()
  fake.devices.addPhone({ id: 'phone-1@lab', platform: 'ios' })
  const never = async (): Promise<never> => {
    setTimeout(() => {
      throw new Error('a handler threw')
    }, 1)
    return await new Promise(() => undefined)
  }
  const deps = runDeps(fake, {
    load: file => loadSpec(file, { checkout, harness }),
    say: line => {
      console.log(line)
      if (call === 'unread') console.error(line)
    }
  })
  const devices = deps.devices(runDir)
  deps.devices = () => devices
  if (call === 'stackDown') deps.stackDown = never
  if (call === 'release') devices.release = never
  if (call === 'leases') devices.leases = never
  if (call === 'close') devices.close = never
  const answer = await runLane(deps, {
    lane: 'logins',
    surface: 'ios-app',
    checkout,
    runDir
  })
  writeFileSync(join(runDir, 'leases'), String(fake.devices.leases.size))
  return answer.exitCode
}

main(process.argv[2], process.argv[3]).then(
  code => process.exit(code),
  (error: unknown) => {
    console.error(error)
    process.exit(9)
  }
)
