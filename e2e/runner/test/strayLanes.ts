// `lanes run` of the lanes `a` and `b` in a process of its own, for
// lanes.test.ts: only a real process shows that a stray error, or a printed
// line nobody reads, ends it. argv: the call that throws from a timer and never
// answers (`stackDown`, `leases`, `list`, `close`, or `none`), the file each
// event goes to, and `interrupted` when both lanes run until they are stopped.
// Lane `a` dies, or for `list` finds no phone, while `b` goes on.

import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { LANE_JSON, runLanes } from '../lanes'
import { loadSpec } from '../load'
import { fakeMason } from './fakeMason'
import { fixtureCheckout, runDeps } from './fakeRun'

const [call, eventsPath, interrupted] = process.argv.slice(2)

const event = (text: string): void => {
  appendFileSync(eventsPath, `${text}\n`)
}
/** Real time, in which Node reports a failed write. */
const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}
const never = async (): Promise<never> => {
  setTimeout(() => {
    throw new Error('a handler threw')
  }, 1)
  return await new Promise(() => undefined)
}

async function main(): Promise<number> {
  const { checkout, harness } = fixtureCheckout()
  const lanes = ['a', 'b'].map((name, index) => ({
    id: `LANE${index + 1}`,
    name,
    world: 'fixture',
    funds: false,
    push: 'capture',
    scenarios: ['accounts/login/wallets#hello']
  }))
  writeFileSync(join(checkout, 'e2e', 'lanes.json'), JSON.stringify({ lanes }))
  const fake = fakeMason()
  await fake.target()
  const phones = call === 'list' ? ['a'] : ['a', 'b']
  for (const name of phones)
    fake.devices.addPhone({ id: `phone-${name}@lab`, platform: 'ios' })
  const deps = runDeps(fake, {
    load: file => loadSpec(file, { checkout, harness }),
    say: line => {
      console.log(line)
    }
  })
  const devices = deps.devices(join(checkout, 'runs'))
  const { list, release } = devices
  let lists = 0
  devices.list = async () =>
    ++lists > 1 && call === 'list' ? await never() : await list()
  if (call === 'leases') devices.leases = never
  if (call === 'close') devices.close = never
  devices.release = async id => {
    await pause(50)
    await release(id)
    event(`release ${id}`)
  }

  const { exitCode } = await runLanes(
    {
      ...deps,
      devices: () => devices,
      stackImage: async () => undefined,
      stackDown: async id => {
        if (call === 'stackDown') return await never()
        await pause(50)
        event(`down ${id}`)
      },
      laneProcess: async (args, line, stop) => {
        const lane = args[2]
        const laneDir = args[args.indexOf('--run-dir') + 1]
        const label = `edge-e2e lane-${lane}-ios-app-x`
        const write = (status?: string): void => {
          mkdirSync(laneDir, { recursive: true })
          const stack = { id: `stack-${lane}`, name: 'p01', kept: false }
          writeFileSync(
            join(laneDir, LANE_JSON),
            JSON.stringify({ lane, label, status, stack, minutes: 1 })
          )
        }
        write()
        if (call !== 'list')
          fake.devices.leases.set(`lease-${lane}@lab`, {
            id: `lease-${lane}@lab`,
            device: `phone-${lane}@lab`,
            holder: 'key:mine',
            label,
            ttlSec: 60,
            state: 'active'
          })
        event(`start ${lane}`)
        line('started')
        if (interrupted != null) {
          // As a lane's own process would, this keeps Node running:
          while (!stop.aborted) await pause(10)
          return 1
        }
        if (lane === 'a') {
          if (call === 'list') write('blocked')
          return 1
        }
        await pause(500)
        write('passed')
        event(`end ${lane}`)
        return 0
      }
    },
    { lanes: ['a', 'b'], surface: 'ios-app', checkout }
  )
  return exitCode
}

process.on('exit', code => {
  event(`exit ${code}`)
})
main().then(
  code => process.exit(code),
  (error: unknown) => {
    console.error(error)
    process.exit(9)
  }
)
