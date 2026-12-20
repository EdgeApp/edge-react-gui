/**
 * @jest-environment node
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it, jest } from '@jest/globals'

import { lintTree } from './lint'
import { lintSteps } from './stepLint'

const rules = (text: string, file = 'rigs/x.ts'): string[] =>
  lintSteps(file, text).map(violation => violation.rule)

/** A rig whose one function, given a device, runs these statements. */
const rig = (body: string, before = ''): string => `${before}
export async function step(device: EdgeDevice, ctx: Ctx): Promise<void> {
${body}
}
`

/** The same with a wait of the file's own, \`pause(ms)\`. */
const PAUSE = `const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}`

const refused = (rule: string, cases: Array<[string, string]>): void => {
  it.each(cases)(`refuses %s`, (_name, text) => {
    expect(rules(text)).toContain(rule)
  })
}
const allowed = (cases: Array<[string, string]>): void => {
  it.each(cases)(`allows %s`, (_name, text) => {
    expect(lintSteps('rigs/x.ts', text)).toEqual([])
  })
}

describe('fixed-sleep', () => {
  refused('fixed-sleep', [
    [
      'a wait in no loop',
      rig('await new Promise(resolve => setTimeout(resolve, 8000))')
    ],
    [
      'a timer that only races a step',
      rig('setTimeout(() => ctx.log("late"), 8000)')
    ],
    [
      'the global named through globalThis',
      rig('await new Promise(r => globalThis.setTimeout(r, 8000))')
    ],
    [
      "a wait of Node's timers",
      rig(
        'await setTimeout(8000)',
        "import { setTimeout } from 'node:timers/promises'"
      )
    ],
    [
      "a wait of Node's timers, loaded by require",
      rig(
        'await timers.setTimeout(8000)',
        "const timers = require('timers/promises')"
      )
    ],
    [
      "a wait of Node's timers, loaded in the step",
      rig(
        "const { setTimeout: nap } = await import('timers/promises')\nawait nap(8000)"
      )
    ],
    [
      'a callback timer by its import',
      rig(
        'await new Promise(r => later(r, 8000))',
        "import { setTimeout as later } from 'timers'"
      )
    ],
    ["a call to the file's own wrapper", rig('await pause(8000)', PAUSE)],
    [
      'a wrapper of a wrapper',
      rig(
        'await settle()',
        `${PAUSE}\nasync function settle() { await pause(8000) }`
      )
    ],
    [
      'a wrapper under another name',
      rig('const nap = pause\nawait nap(8000)', PAUSE)
    ],
    [
      'a wrapper run in place',
      rig('await (async () => await pause(5))()', PAUSE)
    ],
    [
      'a wrapper in an object',
      rig(
        'await waits.settle(8000)',
        `${PAUSE}\nconst waits = { settle: pause, other: 1 }`
      )
    ],
    [
      'a wrapper as a method of an object',
      rig(
        'await waits.settle()',
        `${PAUSE}\nconst waits = { async settle() { await pause(5) } }`
      )
    ],
    [
      'a wrapper as a method of a class',
      rig(
        'await new Rig().settle()',
        `${PAUSE}\nclass Rig { async settle() { await pause(5) } }`
      )
    ],
    [
      'a wait handed in as a parameter, by its type',
      'async function f(sleep: (ms: number) => Promise<void>) { look()\nawait sleep(8000) }'
    ],
    [
      'a wait handed in as a parameter, by its default',
      `${PAUSE}\nasync function f(nap = pause) { look()\nawait nap(8000) }`
    ],
    [
      'a wait handed in as a parameter, by the call that hands it',
      `${PAUSE}\nasync function f(run) { await run(8000) }\nvoid f(pause)`
    ],
    [
      'a wait handed in among options, by its type',
      'async function f(opts: { sleep: (ms: number) => Promise<void> }) { look()\nawait opts.sleep(5) }'
    ],
    [
      'a wait taken out of options, by its type',
      'async function f({ sleep }: { sleep: (ms: number) => Promise<void> }) { look()\nawait sleep(5) }'
    ],
    [
      'a wait taken out of options, by its default',
      `${PAUSE}\nasync function f(opts) { const { nap = pause } = opts\nawait nap(5) }`
    ],
    [
      'a choice of waits',
      `${PAUSE}\nasync function f(opts) { const nap = opts.nap ?? pause\nawait nap(5) }`
    ],
    [
      'either of two waits',
      `${PAUSE}\nasync function f(a) { const nap = a ? pause : undefined\nawait nap(5) }`
    ],
    [
      'the old wait for a banner, in an endless loop that then returns',
      rig(`
  const deadline = Date.now() + 120000
  for (;;) {
    if (await shows(device)) {
      await close(device)
      await new Promise(resolve => setTimeout(resolve, 8000))
      await open(device)
      return
    }
    if (Date.now() >= deadline) return
    await new Promise(resolve => setTimeout(resolve, 10000))
  }`)
    ],
    [
      'a loop with no bound',
      rig('for (;;) { await look(device)\nawait pause(5) }', PAUSE)
    ],
    [
      'a loop until the screen shows something',
      rig('while (!(await shows(device))) await pause(5)', PAUSE)
    ],
    [
      'a loop that ends only when it finds',
      rig('for (;;) { if (await shows(device)) return\nawait pause(5) }', PAUSE)
    ],
    [
      'a loop whose counter never moves',
      rig('const n = 0\nwhile (n < 3) { await pause(5) }', PAUSE)
    ],
    [
      'a loop whose counter starts again',
      rig(
        'let n = 0\nwhile (n < 3) { n++\nif (n === 2) n = 0\nawait pause(5) }',
        PAUSE
      )
    ],
    [
      'a loop whose counter moves away from its limit',
      rig('for (let n = 0; n < 3; n--) await pause(5)', PAUSE)
    ],
    [
      'a loop that runs while the deadline is past',
      rig(
        'const deadline = Date.now()\nwhile (Date.now() > deadline) await pause(5)',
        PAUSE
      )
    ],
    [
      'a deadline that moves with the clock',
      rig(
        'let end = 0\nwhile (Date.now() < end) { end = Date.now() + 5\nawait pause(5) }',
        PAUSE
      )
    ],
    [
      'a limit that is none',
      rig(
        'const END = Infinity\nwhile (Date.now() < END) await pause(5)',
        PAUSE
      )
    ],
    [
      'a bound that is only one way to go on',
      rig(
        'const end = Date.now() + 5\nwhile (Date.now() < end || (await busy())) await pause(5)',
        PAUSE
      )
    ],
    [
      'an exit that needs more than the deadline',
      rig(
        'const end = Date.now()\nfor (;;) { if (Date.now() > end && (await shows())) return\nawait pause(5) }',
        PAUSE
      )
    ],
    [
      'a guard that does not exit',
      rig(
        'const end = Date.now()\nfor (;;) { if (Date.now() > end) ctx.log("late")\nawait pause(5) }',
        PAUSE
      )
    ],
    [
      'a guard the wait goes round before',
      rig(
        'const end = Date.now()\nfor (;;) { if (await busy()) { await pause(5)\ncontinue }\nif (Date.now() > end) return }',
        PAUSE
      )
    ],
    [
      'a guard in a branch the wait is not in',
      rig(
        'const end = Date.now()\nfor (;;) { if (await busy()) { if (Date.now() > end) return }\nawait pause(5) }',
        PAUSE
      )
    ],
    [
      'a guarded throw the loop catches itself',
      rig(
        'const end = Date.now()\nfor (;;) { try { if (Date.now() > end) throw new Error()\nawait pause(5) } catch {} }',
        PAUSE
      )
    ],
    [
      'a guarded break that only leaves a switch',
      rig(
        'const end = Date.now()\nfor (;;) { switch (1) { case 1: if (Date.now() > end) break\nawait pause(5) } }',
        PAUSE
      )
    ],
    [
      'a wait then an unconditional break',
      rig('for (let n = 0; n < 3; n++) { await pause(5)\nbreak }', PAUSE)
    ],
    [
      'a wait then a throw',
      rig(
        'for (let n = 0; n < 3; n++) { await pause(5)\nthrow new Error() }',
        PAUSE
      )
    ],
    [
      'a wait that is itself returned',
      rig('for (let n = 0; n < 3; n++) { return await pause(5) }', PAUSE)
    ],
    [
      'a wait then a choice of two exits',
      rig(
        'for (let n = 0; n < 3; n++) { await pause(5)\nif (n) return\nelse { break } }',
        PAUSE
      )
    ],
    [
      'a wait then a try that always exits',
      rig(
        'for (let n = 0; n < 3; n++) { await pause(5)\ntry { return } catch { return } }',
        PAUSE
      )
    ],
    [
      'a wait then a finally that always exits',
      rig(
        'for (let n = 0; n < 3; n++) { await pause(5)\ntry { look() } finally { return } }',
        PAUSE
      )
    ],
    [
      'a wait then a break out of a labelled loop',
      rig(
        'out: for (let n = 0; n < 3; n++) { for (const x of [1]) { await pause(x)\nbreak out } }',
        PAUSE
      )
    ],
    [
      'a wait before the loop, in its first part',
      rig('for (let n = await pause(5); n < 3; n++) look()', PAUSE)
    ],
    [
      'a loop over a list, which no clock bounds',
      rig('for (const x of [1]) await pause(x)', PAUSE)
    ],
    [
      'a wait in a callback of a loop',
      rig(
        'for (let n = 0; n < 3; n++) { each(async () => { look()\nawait pause(5) }) }',
        PAUSE
      )
    ],
    [
      'a scenario that only waits',
      `${PAUSE}\nexport default defineHarness({ scenarios: { async a(ctx) { await pause(8000) } } })`
    ],
    [
      'a recording of a wait',
      rig("await ctx.recordScreen('a', async () => await pause(8000))", PAUSE)
    ],
    [
      'a wait of a fixed length handed to another file',
      rig(
        'await run(settle)',
        `${PAUSE}\nconst settle = async () => await pause(5)`
      )
    ],
    [
      'the timer itself handed to another file',
      rig('await promisify(setTimeout)(8000)')
    ],
    ['a function that answers a wait', `${PAUSE}\nconst make = () => pause`],
    ['a wait kept in a list', `${PAUSE}\nconst waits = [pause]`],
    [
      "the app's sleep",
      rig('await sleep(8000)', "import { sleep } from '../../src/util/sleep'")
    ],
    [
      "the app's snooze",
      rig('await snooze(8000)', "import { snooze } from '../../src/util/utils'")
    ],
    [
      "the app's sleep under another name",
      rig(
        'await nap(8000)',
        "import { sleep as nap } from '../../src/util/sleep'"
      )
    ],
    [
      'the default of its module',
      rig('await nap(8000)', "import nap from '../../src/util/sleep.ts'")
    ],
    [
      "the app's sleep through a namespace",
      rig(
        'await waits.sleep(8000)',
        "import * as waits from '../../src/util/sleep'"
      )
    ],
    [
      "the app's snooze through a namespace",
      rig(
        "await utils['snooze'](8000)",
        "import * as utils from '../../src/util/utils'"
      )
    ],
    [
      "the app's sleep exported again",
      "export { sleep as nap } from '../../src/util/sleep'"
    ],
    ["all of the app's sleeps", "export * from '../../src/util/sleep'"],
    [
      "the app's snooze, imported and exported",
      "import { snooze } from '../../src/util/utils'\nexport { snooze }"
    ],
    ['a wrapper exported by name', `export ${PAUSE}`],
    [
      'an exported function that only waits',
      'export async function pause(ms: number) { await new Promise(r => setTimeout(r, ms)) }'
    ],
    ['a wrapper exported by default', `${PAUSE}\nexport default pause`],
    ['a wrapper in an export list', `${PAUSE}\nexport { pause as nap }`],
    [
      'a wrapper in an exported object',
      `${PAUSE}\nexport const rigs = { pause }`
    ],
    [
      'a wrapper deep in an exported object',
      `${PAUSE}\nconst inner = { nap: pause, async b(ms) { await pause(ms) } }\nexport const rigs = Object.freeze({ a: { ...inner } })`
    ],
    [
      'a method of an exported object',
      'export const rigs = { async nap(ms) { await new Promise(r => setTimeout(r, ms)) } }'
    ],
    [
      'a wrapper in an object exported by a list',
      `${PAUSE}\nconst rigs = { nap: pause }\nexport { rigs }`
    ],
    [
      'a method of an exported class',
      `${PAUSE}\nexport class Rig { nap = pause }\n`
    ],
    [
      'an instance of a class with one',
      `${PAUSE}\nclass Rig { async nap() { await pause(5) } }\nexport const rig = new Rig()`
    ],
    [
      'a wait taken out of a module and exported',
      "import * as utils from '../../src/util/utils'\nexport const { snooze } = utils"
    ]
  ])

  allowed([
    [
      'a loop the clock bounds',
      rig(
        'const deadline = Date.now() + 5000\nwhile (Date.now() < deadline) { await look(device)\nawait pause(5) }',
        PAUSE
      )
    ],
    [
      'a deadline seen from the other side',
      rig(
        'const deadline = Date.now() + 5000\nwhile (!(await shows()) && deadline > Date.now()) await pause(5)',
        PAUSE
      )
    ],
    [
      'time spent, in seconds',
      rig(
        'const start = Date.now()\nwhile ((Date.now() - start) / 1000 <= 5) await pause(5)',
        PAUSE
      )
    ],
    [
      'time left, worked out on each round',
      rig(
        'const end = now() + 5\nfor (;;) { const left = Math.max(0, end - new Date().getTime())\nif (left <= 0) break\nawait pause(5) }',
        PAUSE
      )
    ],
    [
      'a named condition',
      rig(
        'const end = Date.now() + 5\nfor (;;) { const late = Date.now() > end\nif (late) return\nawait pause(5) }',
        PAUSE
      )
    ],
    [
      'a condition in a function of the file',
      rig(
        'const end = Date.now() + 5\nconst late = () => Date.now() >= end\nwhile (!late()) await pause(5)',
        PAUSE
      )
    ],
    [
      'a counted loop',
      rig('for (let n = 0; n < 3; ++n) { await pause(5) }', PAUSE)
    ],
    [
      'a counter that comes down',
      rig('let left = 3\nwhile (left-- > 0) await pause(5)', PAUSE)
    ],
    [
      'a counter of time',
      rig(
        'let spent = 0\ndo { await pause(5)\nspent += 5 } while (spent < 50)',
        PAUSE
      )
    ],
    [
      'a counter that meets its limit',
      rig(
        'let n = 0\nfor (;;) { n = n + 1\nif (n === 3) throw new Error()\nawait pause(5) }',
        PAUSE
      )
    ],
    [
      'a guard after the wait',
      rig(
        'const end = Date.now() + 5\nfor (;;) { if (await shows()) return\nawait pause(5)\nif (Date.now() > end) return }',
        PAUSE
      )
    ],
    [
      'a guard that is an else',
      rig(
        'const end = Date.now() + 5\nfor (;;) { if (await shows()) return\nelse if (Date.now() > end || (await gone())) return\nawait pause(5) }',
        PAUSE
      )
    ],
    [
      'an exit in the other branch',
      rig(
        'const end = Date.now() + 5\nfor (;;) { if (Date.now() < end) { await pause(5) } else { return } }',
        PAUSE
      )
    ],
    [
      'a list gone through on each round',
      rig(
        'const end = Date.now() + 5\nwhile (Date.now() < end) { for (const x of [1, 2]) { await pause(x)\nif (await shows()) break } }',
        PAUSE
      )
    ],
    [
      'a wait whose round then goes on',
      rig(
        'for (let n = 0; n < 3; n++) { if (await busy()) { await pause(5)\ncontinue }\nreturn }',
        PAUSE
      )
    ],
    [
      'a throw the loop catches and tries again',
      rig(
        'for (let n = 0; n < 3; n++) { try { await pause(5)\nthrow new Error() } catch {} }',
        PAUSE
      )
    ],
    [
      "the app's sleep in a bounded loop",
      rig(
        'for (let n = 0; n < 3; n++) await sleep(5)',
        "import { sleep } from '../../src/util/sleep'"
      )
    ],
    [
      'a wait whose length the other file gives',
      rig(
        'await launchOffStack(ctx, pause)\nawait poll({ sleep: pause })',
        PAUSE
      )
    ],
    [
      'names and functions that lead back to themselves',
      rig(
        `const a = b
const b = a
await device[a]({})
await device.command('back', b)
const again = () => again()
while (again()) look()
const end = Date.now() + 5
while (Date.now() < end && again()) { const n = m
const m = n
if (n > 3) return
await pause(5) }
const each = async () => { await each() }
await run(each, a)`,
        PAUSE
      )
    ],
    ['a look at whether there is one', rig('if (pause == null) return', PAUSE)],
    [
      'other names from the app, and other functions',
      rig(
        "await zzz(5)\nawait onTry(1)\nawait ctx.other['x'](1)\nawait look?.()",
        "import { zzz } from '../../src/util/utils'\nimport { sleep } from '../core/mine'\nfunction onTry(n: number): Promise<void> { return look(n) }\nfunction look(n) { return look(n - 1) }\nvoid sleep"
      )
    ],
    [
      'other exports',
      "export const A = 1\nexport { b } from './b'\nexport * from './c'\nexport class D { e = 1 }\nexport default { A, f: g() }"
    ],
    [
      'exports that lead back to themselves',
      'export const a = b\nexport const b = a'
    ]
  ])
})

describe('coordinate-tap', () => {
  const TAP = 'const node = find(await device.hierarchy())'
  refused('coordinate-tap', [
    ['a literal point', rig("await device.tapOn({ point: '50%, 50%' })")],
    [
      'a point through a constant',
      rig('await device.tapOn({ point: MIDDLE })', "const MIDDLE = '200, 640'")
    ],
    ['x and y', rig('await device.tapOnPoint({ x: 200, y: 640 })')],
    ["tapOnPoint's point", rig("await device.tapOnPoint({ point: '1, 2' })")],
    ['a hold at a point', rig("await device.holdOn({ point: '1, 2' })")],
    ['a press of the pointer', rig('await device.pointerDown({ x: 1, y: 2 })')],
    [
      'a tap at a point beside a selector',
      rig("await device.tapOn({ id: 'a', 'point': '50%, 50%' })")
    ],
    [
      "a helper's own parameters",
      'export async function tapAt(device: EdgeDevice, x: number, y: number) { await device.tapOnPoint({ x, y }) }'
    ],
    [
      "a helper's own point",
      'const tapAt = async (device, at: { x: number; y: number }) => await device.pointerDown(at)'
    ],
    [
      "a helper's point of an unknown type",
      'const tapAt = async (device, at: Point) => await device.tapOnPoint(at)'
    ],
    [
      'a template of parameters',
      'const tapAt = async (device, x, y) => await device.tapOn({ point: `$' +
        '{x}, $' +
        '{y}` })'
    ],
    [
      'half a point from bounds',
      rig(`${TAP}\nawait device.tapOn({ point: \`\${node.bounds.x}, 640\` })`)
    ],
    [
      'half a point from bounds, joined',
      rig(`${TAP}\nawait device.tapOn({ point: node.bounds.x + ', 640' })`)
    ],
    [
      'a fixed x beside a y from bounds',
      rig(`${TAP}\nawait device.tapOnPoint({ x: 20, y: node.bounds.y })`)
    ],
    [
      'a fallback that is fixed',
      rig(
        `${TAP}\nawait device.tapOnPoint({ x: node?.bounds?.x ?? 20, y: node.bounds.y })`
      )
    ],
    [
      'a point chosen between two',
      rig(
        `${TAP}\nawait device.tapOn(node ? { point: \`\${node.bounds.x}, \${node.bounds.y}\` } : { point: '1, 2' })`
      )
    ],
    [
      'a variable with no value from bounds',
      rig("let point\npoint = '1, 2'\nawait device.tapOn({ point })")
    ],
    [
      'an argument named first',
      rig("const at = { point: '1, 2' }\nawait device.tapOn(at)")
    ],
    [
      'an argument spread',
      rig("const at = { point: '1, 2' }\nawait device.tapOn({ ...at })")
    ],
    ['a computed field', rig("await device.tapOn({ ['point']: '1, 2' })")],
    [
      'a drag between fixed points',
      rig(
        "await device.dragAndDrop({ from: { point: '1, 2' }, to: { id: 'a' } })"
      )
    ],
    [
      'a gesture over fixed points',
      rig('await device.gesture({ points: [{ x: 1, y: 2 }] })')
    ],
    [
      'a command by name',
      rig("await device.command('tapOnPoint', { x: 200, y: 640 })")
    ],
    [
      'a command taken out of the device',
      rig("const { tapOn } = device\nawait tapOn({ point: '1, 2' })")
    ],
    [
      'a command under another name',
      rig("const tap = device.tapOn\nawait tap({ point: '1, 2' })")
    ],
    [
      'a point worked out from itself',
      rig('let x = x + 1\nawait device.tapOnPoint({ x, y: x })')
    ]
  ])

  allowed([
    [
      'the centre of an element',
      rig(
        `${TAP}\nconst { x, y, width, height } = node.bounds\nawait device.tapOn({ point: \`\${Math.round(x + width / 2)}, \${Math.round(y + height / 2)}\` })`
      )
    ],
    [
      'x and y from bounds',
      rig(
        `${TAP}\nconst box = node!.bounds\nlet y = box.y\ny = box['y'] - 4\nawait device.tapOnPoint({ x: -box.x, y })`
      )
    ],
    [
      'the same by name',
      rig(
        `${TAP}\nconst { bounds } = node\nawait device.command('tapOnPoint', { x: bounds.x, y: bounds.y })`
      )
    ],
    [
      'bounds taken out deeper',
      rig(
        `const { bounds: { x, y } } = await read()\nawait device.tapOnPoint({ x, y })`
      )
    ],
    [
      'bounds of an element handed in',
      'const tap = async (device, node) => await device.tapOnPoint({ x: node.bounds.x, y: node.bounds.y })'
    ],
    [
      'a point joined as text',
      rig(
        `${TAP}\nconst { x, y } = node.bounds\nawait device.tapOn({ point: x + ', ' + y })\nawait device.tapOn({ point: [x, y].join(', ') })`
      )
    ],
    [
      'a point made by a function of the file',
      rig(
        `${TAP}\nconst b = node.bounds\nconst at = p => b.x + p\nconst centre = { x: at(1), y: middle(b) }\nawait device.tapOnPoint(centre)\nawait device.tapOnPoint({ x: centre.x, y: centre.y })\nawait device.tapOnPoint(centreOf(b))`
      )
    ],
    [
      'a box of a list',
      rig(
        'for (const row of rows.map(r => r.bounds)) await device.tapOnPoint({ x: row.x, y: row.y })'
      )
    ],
    [
      'a point chosen between two elements',
      rig(
        `${TAP}\nconst x = node ? node.bounds.x : other.bounds.x\nawait device.tapOnPoint({ x, y: x })`
      )
    ],
    [
      'callbacks of other calls',
      rig("await ctx.recordScreen('a', async () => { look()\nawait tap() })")
    ],
    [
      'a tap by selector',
      rig(
        "const timed = { timeout: 5, ...selector }\nawait device.tapOn(timed)\nawait device.tapOn({ id: 'a', childOf: { text: 'b' } })",
        'const selector: ElementSelector = make()'
      )
    ],
    [
      'swipes',
      rig(
        "await device.swipe({ start: '50%, 99%', end: '50%, 20%' })\nawait device.swipe({ startX: 1, startY: 2, endX: 3, endY: 4 })"
      )
    ],
    [
      'a scroll at a point, which presses nothing',
      rig(
        "await device.scrollAt({ point: '50%, 50%' })\nawait device.command('scrollAt', { x: 1, y: 2 })"
      )
    ],
    [
      'a region of a golden',
      rig(
        "await ctx.checkpoint('a', { golden: { regions: [{ exclude: { x: 0, y: 0, width: 5, height: 5 } }] } })"
      )
    ]
  ])
})

describe('clipboard, nested-steps and command-name', () => {
  refused('clipboard', [
    ['setClipboard', rig("await device.setClipboard({ text: 'a' })")],
    ['copyTextFrom', rig("await device.copyTextFrom({ id: 'a' })")],
    ['pasteText', rig('await device.pasteText({})')],
    ['one read as a member', rig('const paste = device.pasteText')],
    ['one read by its name', rig("await device['pasteText']({})")],
    [
      'one read by a constant',
      rig('await device[PASTE]({})', "const PASTE = 'pasteText'")
    ],
    ['one destructured', rig('const { pasteText: p } = device')],
    [
      'one destructured by a computed name',
      rig("const { ['pasteText']: p } = device")
    ],
    [
      'one destructured from a parameter',
      'const f = async ({ pasteText }) => await pasteText({})'
    ],
    ['one by name', rig("await device.command('pasteText', {})")]
  ])
  refused('nested-steps', [
    [
      'repeat',
      rig('await device.repeat({ times: 2, commands: [{ back: {} }] })')
    ],
    ['retry', rig('await device.retry({ commands: [] })')],
    ['runFlow', rig('await device.runFlow({ commands: [] })')],
    ['a flow file', rig("await device.runFlow({ file: 'a.yaml' })")],
    ['one by name', rig("await device.command('runFlow', { file: 'a.yaml' })")],
    [
      'one by a constant name',
      rig('await device.command(RETRY, {})', "const RETRY = 'retry' as const")
    ],
    ['one destructured', rig('const { repeat } = device')],
    ['one read as a member', rig('const again = device.repeat')]
  ])
  refused('command-name', [
    ['a name worked out', rig("await device.command('paste' + 'Text', {})")],
    [
      'a name handed in',
      'const send = async (device, name: string) => await device.command(name, {})'
    ],
    ['a name that can change', rig("let n = 'back'\nawait device.command(n)")],
    ['no name', rig('await device.command()')],
    ['command under another name', rig('const send = device.command')]
  ])
  allowed([
    [
      "a string's own repeat",
      rig(
        "ctx.log('a'.repeat(3))\nctx.log(`a$" +
          "{ctx.b}`.repeat(3))\nconst dash = '-'\nctx.log(dash.repeat(3))"
      )
    ],
    [
      'any other command by name',
      rig("await device.command('back', {})\nawait device.command(`newer`)")
    ],
    [
      'names that only look alike',
      rig('const command = `a`\nconst retry = 1\nctx.log(command, retry)')
    ]
  ])
})

describe('lintSteps', () => {
  it('names the file, the line and the code, in order and once each', () => {
    expect(
      lintSteps(
        'tests/a.e2e.ts',
        `${PAUSE}\nexport const a = async (device) => {\n  await device.tapOn({ point: '1, 2' })\n  await pause(5)\n}\n`
      )
    ).toEqual([
      {
        file: 'tests/a.e2e.ts',
        line: 5,
        rule: 'coordinate-tap',
        text: "device.tapOn({ point: '1, 2' })"
      },
      {
        file: 'tests/a.e2e.ts',
        line: 6,
        rule: 'fixed-sleep',
        text: 'pause(5)'
      }
    ])
  })

  it('holds a file to its exports alone when asked', () => {
    const inside = rig('await pause(5)\nawait device.pasteText({})', PAUSE)
    expect(lintSteps('core/x.ts', inside, true)).toEqual([])
    expect(
      lintSteps('core/x.ts', `export ${PAUSE}`, true).map(v => v.rule)
    ).toEqual(['fixed-sleep'])
  })
})

describe('lintTree', () => {
  let dir = ''
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
    jest.restoreAllMocks()
  })

  it('reads specs and rigs whole, core by its exports, and no unit test', () => {
    dir = mkdtempSync(join(tmpdir(), 'step-lint-test-'))
    for (const sub of ['tests', 'rigs', 'core']) mkdirSync(join(dir, sub))
    const sleeps = `${PAUSE}\nvoid pause(8000)\n`
    const exports = `export ${PAUSE}\n`
    writeFileSync(join(dir, 'tests', 'a.e2e.ts'), sleeps)
    writeFileSync(join(dir, 'tests', 'a.test.ts'), sleeps)
    writeFileSync(join(dir, 'rigs', 'b.ts'), exports)
    writeFileSync(join(dir, 'rigs', 'b.test.ts'), exports)
    writeFileSync(join(dir, 'core', 'c.ts'), sleeps)
    writeFileSync(join(dir, 'core', 'd.ts'), exports)
    writeFileSync(join(dir, 'core', 'd.test.ts'), exports)
    expect(
      lintTree(dir).map(({ file, line, rule }) => [file, line, rule])
    ).toEqual([
      [join('tests', 'a.e2e.ts'), 4, 'fixed-sleep'],
      [join('rigs', 'b.ts'), 1, 'fixed-sleep'],
      [join('core', 'd.ts'), 1, 'fixed-sleep']
    ])
  })
})
