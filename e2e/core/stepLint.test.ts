/**
 * @jest-environment node
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it, jest } from '@jest/globals'

import { lintTree } from './lint'
import * as stepLint from './stepLint'

const { lintSteps } = stepLint

const rules = (text: string, file = 'rigs/x.ts'): string[] =>
  lintSteps(file, text).map(violation => violation.rule)

/** A rig whose one function, given a device, runs these statements. */
const rig = (body: string, before = ''): string => `${before}
export async function step(device: EdgeDevice, ctx: Ctx): Promise<void> {
${body}
}
`

/** A wait of the file's own, `pause(ms)`, to put before a rig. */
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
      "a wait handed in, by a type's name",
      'type Sleep = (ms: number) => Promise<void>\nasync function f(opts: { sleep?: Sleep }) { look()\nawait opts.sleep(5) }'
    ],
    [
      'a wait handed in among options, as a method',
      'async function f(opts: { sleep(ms: number): Promise<void> }) { look()\nawait opts.sleep(5) }'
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
      rig('const n = 0\nwhile (n < 3) { look()\nawait pause(5) }', PAUSE)
    ],
    [
      'a loop whose counter starts again',
      rig(
        'let n = 0\nwhile (n < 3) { n++\nif (n === 2) n = 0\nlook()\nawait pause(5) }',
        PAUSE
      )
    ],
    [
      'a counter whose step is not on every round',
      rig(
        'let n = 0\nwhile (n < 1) { if (await shows()) n++\nawait pause(5) }',
        PAUSE
      )
    ],
    [
      'a counter whose step a round can go around',
      rig(
        'let n = 0\nwhile (n < 1) { if (await busy()) { await pause(5)\ncontinue }\nn++ }',
        PAUSE
      )
    ],
    [
      'a counter made anew on each round',
      rig(
        'for (;;) { let tries = 0\ntries++\nif (tries >= 3) throw new Error()\nlook()\nawait pause(5) }',
        PAUSE
      )
    ],
    [
      'a counter that steps in the branch that does not wait',
      rig(
        'let n = 0\nwhile (n < 3) { if (await shows()) n++\nelse await pause(5) }',
        PAUSE
      )
    ],
    [
      'a guard a round can go around after the wait',
      rig(
        'const end = Date.now() + 5\nfor (;;) { if (await done()) return\nawait pause(5)\nif (await busy()) continue\nif (Date.now() > end) return }',
        PAUSE
      )
    ],
    [
      'a guard that is the else of a branch that goes on',
      rig(
        'const end = Date.now() + 5\nfor (;;) { if (await busy()) look()\nelse if (Date.now() > end) return\nawait pause(5) }',
        PAUSE
      )
    ],
    [
      'a wait then a step to the next round of a loop around it',
      rig(
        'outer: for (const id of ids) { for (let n = 0; n < 3; n++) { await look(id)\nawait pause(5)\ncontinue outer } }',
        PAUSE
      )
    ],
    [
      'a loop whose counter moves away from its limit',
      rig('for (let n = 0; n < 3; n--) { look()\nawait pause(5) }', PAUSE)
    ],
    [
      'a loop that runs while the deadline is past',
      rig(
        'const deadline = Date.now()\nwhile (Date.now() > deadline) { look()\nawait pause(5) }',
        PAUSE
      )
    ],
    [
      'a deadline that moves with the clock',
      rig(
        'let end = 0\nwhile (Date.now() < end) { end = Date.now() + 5\nlook()\nawait pause(5) }',
        PAUSE
      )
    ],
    [
      'a limit that is none',
      rig(
        'const END = Infinity\nwhile (Date.now() < END) { look()\nawait pause(5) }',
        PAUSE
      )
    ],
    [
      'a bound that is only one way to go on',
      rig(
        'const end = Date.now() + 5\nwhile (Date.now() < end || (await busy())) { look()\nawait pause(5) }',
        PAUSE
      )
    ],
    [
      'an exit that needs more than the deadline',
      rig(
        'const end = Date.now()\nfor (;;) { if (Date.now() > end && (await shows())) return\nlook()\nawait pause(5) }',
        PAUSE
      )
    ],
    [
      'a guard that does not exit',
      rig(
        'const end = Date.now()\nfor (;;) { if (Date.now() > end) ctx.log("late")\nlook()\nawait pause(5) }',
        PAUSE
      )
    ],
    [
      'a guard the wait goes round before',
      rig(
        'const end = Date.now()\nfor (;;) { if (await busy()) { look()\nawait pause(5)\ncontinue }\nif (Date.now() > end) return }',
        PAUSE
      )
    ],
    [
      'a guard in the else of the branch that waits',
      rig(
        'const end = Date.now()\nfor (;;) { if (await busy()) { look()\nawait pause(5)\ncontinue } else if (Date.now() > end) return }',
        PAUSE
      )
    ],
    [
      'a guard in a branch the wait is not in',
      rig(
        'const end = Date.now()\nfor (;;) { if (await busy()) { if (Date.now() > end) return }\nlook()\nawait pause(5) }',
        PAUSE
      )
    ],
    ...[
      // Nothing says which way `left` goes, nor that it goes anywhere:
      'let left = await count()\nwhile (left > 0) { await pause(5)\nleft = await count() }',
      'const n = 3\nwhile (n > 0) { look()\nawait pause(5) }',
      'const END = Infinity\nwhile (END > Date.now()) { look()\nawait pause(5) }',
      'let n = 0\nwhile (n < Number.MAX_SAFE_INTEGER) { look()\nawait pause(5)\nn++ }',
      'const end = Date.now() + 5\nwhile ((await busy()) || Date.now() < end) await pause(5)',
      // Worked out once, before the loop:
      'const end = Date.now() + 5\nconst late = Date.now() > end\nfor (;;) { if (late) return\nlook()\nawait pause(5) }',
      // An `else` that does not leave:
      "const end = Date.now() + 5\nfor (;;) { if (Date.now() < end) look()\nelse ctx.log('late')\nawait pause(5) }"
    ].map((body): [string, string] => [
      `a loop with no end, ${body.replace(/\n/g, '; ')}`,
      rig(body, PAUSE)
    ]),
    ...[
      // The try may end without leaving, so the catch is not always run:
      'try { if (await look()) return } catch (e) { if (Date.now() > end) throw e }\nawait pause(5)',
      // What comes before the guard may throw past it:
      'try { await look()\nif (Date.now() > end) return } catch {}\nawait pause(5)',
      'try { if ((await look()) || Date.now() > end) return } catch {}\nawait pause(5)',
      'try { try { await look()\nif (Date.now() > end) return } finally { look() } } catch {}\nawait pause(5)',
      // A round may start again before it:
      'await pause(5)\n{ if (await look()) continue\nif (Date.now() > end) return }',
      // A list may be empty, and a callback never called:
      'for (const x of await look()) { if (Date.now() > end) return }\nawait pause(5)',
      'if (n > 3) return\neach(() => { n++ })\nawait pause(5)',
      'if (n > 3) return\nfunction bump() { n++ }\nawait pause(5)',
      'if (n > 3) return\n;(await look()) && n++\nawait pause(5)',
      // Each of these may throw past the guard, or past the step:
      "const ok = await look()\ntry { if (!ok) throw new Error('x')\nif (Date.now() > end) return } catch {}\nawait pause(5)",
      'const text = await look()\ntry { JSON.parse(text)\nif (Date.now() > end) return } catch {}\nawait pause(5)',
      'await look()\ntry { ctx.log(await text(device))\nif (Date.now() > end) return } catch {}\nawait pause(5)',
      "const shown = look()\nctx.log('x')\ntry { await shown\nif (Date.now() > end) return } catch {}\nawait pause(5)",
      'await look()\ntry { const s = new Screen(text)\nn++ } catch {}\nif (n > 3) return\nawait pause(5)',
      'await look()\ntry { text`a`\nif (Date.now() > end) return } catch {}\nawait pause(5)',
      'try { for await (const x of lines) ctx.log(x)\nif (Date.now() > end) return } catch {}\nawait pause(5)',
      'try { await look()\nn += 1 } catch {}\nif (n > 3) return\nawait pause(5)',
      // So may the way out itself:
      'try { if (Date.now() > end) return await look() } catch {}\nawait pause(5)',
      'try { if (Date.now() > end) { await look()\nreturn }\nawait look()\nreturn } catch { await pause(5) }',
      // A `continue` goes past the guard, and the wait is in another part:
      'try { if (await look()) continue\nif (Date.now() > end) return } finally { await pause(5) }',
      "try { await pause(5)\nif (await look()) continue\nthrow new Error('x') } catch (e) { if (Date.now() > end) throw e }",
      // A list inside may be empty, a `case` not met, and a `break` early:
      'while (await look()) { if (Date.now() > end) return }\nawait pause(5)',
      'switch (await look()) { case 1: if (Date.now() > end) return }\nawait pause(5)',
      'part: { if (await look()) break part\nif (Date.now() > end) return }\nawait pause(5)',
      '(await look()) ? n++ : 0\nif (n > 3) return\nawait pause(5)'
    ].map((body): [string, string] => [
      `a guard some rounds miss, ${body.replace(/\n/g, '; ')}`,
      rig(`const end = Date.now() + 5\nlet n = 0\nfor (;;) { ${body} }`, PAUSE)
    ]),
    [
      'a guarded throw the loop catches itself',
      rig(
        'const end = Date.now()\nfor (;;) { try { if (Date.now() > end) throw new Error()\nlook()\nawait pause(5) } catch {} }',
        PAUSE
      )
    ],
    [
      'a guarded break that only leaves a switch',
      rig(
        'const end = Date.now()\nfor (;;) { switch (1) { case 1: if (Date.now() > end) break\nlook()\nawait pause(5) } }',
        PAUSE
      )
    ],
    [
      'a wait then an unconditional break',
      rig(
        'for (let n = 0; n < 3; n++) { look()\nawait pause(5)\nbreak }',
        PAUSE
      )
    ],
    [
      'a wait then a throw',
      rig(
        'for (let n = 0; n < 3; n++) { look()\nawait pause(5)\nthrow new Error() }',
        PAUSE
      )
    ],
    [
      'a wait that is itself returned',
      rig(
        'for (let n = 0; n < 3; n++) { look()\nreturn await pause(5) }',
        PAUSE
      )
    ],
    [
      'a wait then a choice of two exits',
      rig(
        'for (let n = 0; n < 3; n++) { look()\nawait pause(5)\nif (n) return\nelse { break } }',
        PAUSE
      )
    ],
    [
      'a wait then a try that always exits',
      rig(
        'for (let n = 0; n < 3; n++) { look()\nawait pause(5)\ntry { return } catch { return } }',
        PAUSE
      )
    ],
    [
      'a wait then a finally that always exits',
      rig(
        'for (let n = 0; n < 3; n++) { look()\nawait pause(5)\ntry { look() } finally { return } }',
        PAUSE
      )
    ],
    [
      'a wait then a break out of a labelled loop',
      rig(
        'out: for (let n = 0; n < 3; n++) { for (const x of [1]) { look()\nawait pause(x)\nbreak out } }',
        PAUSE
      )
    ],
    [
      'a wait before the loop, in its first part',
      rig('for (let n = await pause(5); n < 3; n++) look()', PAUSE)
    ],
    [
      'a loop over a list, which no clock bounds',
      rig('for (const x of [1]) { look()\nawait pause(x) }', PAUSE)
    ],
    [
      'a deadline loop that looks at nothing',
      rig(
        'const end = Date.now() + 8000\nwhile (Date.now() < end) await pause(8000)',
        PAUSE
      )
    ],
    [
      'a deadline loop that only logs and works out the time',
      rig(
        "const end = Date.now() + 8000\nfor (;;) { const left = Math.max(0, end - Date.now())\nif (left <= 0) break\nctx.log('left ' + left)\nawait Promise.all([pause(left)]) }",
        PAUSE
      )
    ],
    [
      'a deadline loop that asks only its own clock',
      rig(
        'const end = Date.now() + 8000\nconst late = () => Date.now() > end\nwhile (!late()) await pause(5).then(() => {})',
        PAUSE
      )
    ],
    [
      'a counted loop that looks at nothing',
      rig('for (let n = 0; n < 3; n++) await pause(5)', PAUSE)
    ],
    [
      'a limit read from options, in a loop that looks at nothing',
      rig(
        'const end = Date.now() + 5\nwhile (Date.now() < Math.min(end, 9) && Date.now() - end < opts.max) await pause(5)',
        PAUSE
      )
    ],
    [
      'a counted loop of one round',
      rig('for (let n = 0; n < 1; n++) { look()\nawait pause(8000) }', PAUSE)
    ],
    [
      'a counted loop of one round, by a constant limit',
      rig(
        'const TRIES = 1\nfor (let n = 1; n <= TRIES; n += 1) { look()\nawait pause(5) }',
        PAUSE
      )
    ],
    [
      'a counted loop of one round, from below zero',
      rig('for (let n = -1; n !== 0; n++) { look()\nawait pause(5) }', PAUSE)
    ],
    [
      'a counter that comes down once',
      rig('let left = 1\nwhile (left-- > 0) { look()\nawait pause(5) }', PAUSE)
    ],
    [
      'a counter that comes down before it is read',
      rig('let left = 2\nwhile (--left > 0) { look()\nawait pause(5) }', PAUSE)
    ],
    [
      'a counter of time that one wait uses up',
      rig(
        'let spent = 0\ndo { look()\nawait pause(5)\nspent += 5 } while (spent < 5)',
        PAUSE
      )
    ],
    [
      'a guard that exits as the second round begins',
      rig(
        'let n = 0\nfor (;;) { if (n >= 1) return\nn = n + 1\nlook()\nawait pause(5) }',
        PAUSE
      )
    ],
    [
      'a guard that exits after the first wait',
      rig(
        'let n = 0\nfor (;;) { look()\nn++\nawait pause(5)\nif (n === 1) return }',
        PAUSE
      )
    ],
    [
      'a loop of one round inside an endless one',
      rig(
        'for (;;) { look()\nfor (let n = 0; n < 1; n++) await pause(5) }',
        PAUSE
      )
    ],
    [
      'an interval that fires once',
      rig(
        'await new Promise(done => { const t = setInterval(() => { clearInterval(t)\ndone(0) }, 8000) })',
        PAUSE
      )
    ],
    [
      'an interval of the global object',
      rig('globalThis.setInterval(look, 8000)', PAUSE)
    ],
    [
      'an interval by its import',
      rig(
        'every(look, 8000)',
        "import { setInterval as every } from 'node:timers'"
      )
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
      'a wait of a constant length handed to another file',
      rig(
        'await run(settle)',
        `${PAUSE}\nconst SETTLE_MS = 5\nconst settle = async () => await pause(SETTLE_MS)`
      )
    ],
    [
      "a wait whose length is another function's parameter",
      `${PAUSE}\nconst record = async (ctx, ms) => await ctx.recordScreen('a', async () => await pause(ms))`
    ],
    [
      'a wait of a default length handed to another file',
      rig(
        'await run(settle)',
        `${PAUSE}\nconst settle = async (ms = 5) => await pause(ms)`
      )
    ],
    ...['settle', 'async () => await pause(5)'].map(
      (wait): [string, string] => [
        `a wait handed on by a helper of the file, ${wait}`,
        rig(
          `await recorded(ctx, ${wait})`,
          `${PAUSE}\nconst settle = async () => await pause(5)\nasync function recorded(ctx, body: () => Promise<void>) { await ctx.recordScreen('a', body) }`
        )
      ]
    ),
    [
      'a choice of waits, one of a fixed length, handed on by name',
      rig(
        'const nap = quick ? pause : settle\nawait run(nap)',
        `${PAUSE}\nconst settle = async () => await pause(5)`
      )
    ],
    [
      'a wait given to a variable later',
      rig('let nap\nnap = pause\nawait nap(5)', PAUSE)
    ],
    [
      'the timer itself handed to another file',
      rig('await promisify(setTimeout)(8000)')
    ],
    [
      'the timer of the global object handed on',
      rig('await promisify(globalThis.setTimeout)(8000)')
    ],
    [
      'a function declaration of a fixed length handed on',
      rig(
        'await run(settle)',
        `${PAUSE}\nasync function settle() { await pause(5) }`
      )
    ],
    ...['waits.settle', "waits['settle']", 'waits.named', 'waits.method'].map(
      (wait): [string, string] => [
        `a member of a fixed length handed on, ${wait}`,
        rig(
          `await ctx.recordScreen('a', ${wait})`,
          `${PAUSE}\nconst named = async () => await pause(5)\nconst waits = { settle: async () => await pause(5), named, async method() { await pause(5) } }`
        )
      ]
    ),
    [
      'a member of a class handed on',
      `${PAUSE}\nclass Rig { async settle() { await pause(5) }\nasync go() { await run(this.settle) } }`
    ],
    [
      'a wait of a fixed length taken out of an object, then handed on',
      rig(
        'const { settle } = waits\nawait run(settle)',
        `${PAUSE}\nconst waits = { settle: async () => await pause(5) }`
      )
    ],
    [
      'a parameter whose default is a wait of a fixed length, handed on',
      `${PAUSE}\nconst settle = async () => await pause(5)\nasync function f(nap = settle) { await run(nap) }`
    ],
    [
      "a wait's own member handed on",
      rig('await run(pause.bind(null, 8000))', PAUSE)
    ],
    [
      'a callback that only its name says is a wait',
      'async function f(pause: (n: number) => Promise<void>) { look()\nawait pause(5) }'
    ],
    [
      'a callback that only its parameter says is a wait',
      'async function f(run: (seconds: number) => Promise<void>) { look()\nawait run(5) }'
    ],
    [
      'a deadline the clock must meet exactly',
      rig(
        'const end = Date.now() + 5\nwhile (Date.now() !== end) { look()\nawait pause(5) }',
        PAUSE
      )
    ],
    [
      'a count kept in a field, which is taken to hold still',
      rig(
        'while (state.tries < 3) { state.tries++\nlook()\nawait pause(5) }',
        PAUSE
      )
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
      'a deadline worked out in the condition',
      rig(
        'const start = Date.now()\nwhile (Date.now() < start + LIMIT_MS) { look()\nawait pause(5) }',
        `${PAUSE}\nconst LIMIT_MS = 5000`
      )
    ],
    [
      'a deadline kept in a field, which is taken to hold still',
      rig(
        'while (Date.now() < state.deadline) { look()\nawait pause(5) }',
        PAUSE
      )
    ],
    [
      'callbacks whose types are no wait',
      'async function f(waitForText: (text: string) => Promise<void>, pause: (ms: number) => Promise<boolean>, delayed: (ms: number) => void, tapRow: (index: number) => Promise<void>, opts: { waitForText: (text: string) => Promise<void> }) { await tap()\nawait waitForText("a")\nif (await pause(5)) return\ndelayed(5)\nawait tapRow(1)\nawait opts.waitForText("b") }'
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
        'const start = Date.now()\nwhile ((Date.now() - start) / 1000 <= 5) { look()\nawait pause(5) }',
        PAUSE
      )
    ],
    [
      'time left, worked out on each round',
      rig(
        'const end = now() + 5\nfor (;;) { const left = Math.max(0, end - new Date().getTime())\nif (left <= 0) break\nlook()\nawait pause(5) }',
        PAUSE
      )
    ],
    [
      'a named condition',
      rig(
        'const end = Date.now() + 5\nfor (;;) { const late = Date.now() > end\nif (late) return\nlook()\nawait pause(5) }',
        PAUSE
      )
    ],
    [
      'a condition in a function of the file',
      rig(
        'const end = Date.now() + 5\nconst late = () => Date.now() >= end\nwhile (!late()) { look()\nawait pause(5) }',
        PAUSE
      )
    ],
    [
      'a counted loop',
      rig('for (let n = 0; n < 3; ++n) { look()\nawait pause(5) }', PAUSE)
    ],
    [
      'a counter that comes down',
      rig('let left = 3\nwhile (left-- > 0) { look()\nawait pause(5) }', PAUSE)
    ],
    [
      'a counter of time',
      rig(
        'let spent = 0\ndo { look()\nawait pause(5)\nspent += 5 } while (spent < 50)',
        PAUSE
      )
    ],
    [
      'a counter that meets its limit',
      rig(
        'let n = 0\nfor (;;) { n = n + 1\nif (n === 3) throw new Error()\nlook()\nawait pause(5) }',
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
    ...[
      'try { await look()\nreturn } catch (e) { if (Date.now() > end) throw e }\nawait pause(5)',
      'try { await look()\nbreak } catch (e) { if (++n >= 3) throw e }\nawait pause(5)',
      "try { if (await look()) return\nthrow new Error('not yet') } catch (e) { if (Date.now() > end) throw e }\nawait pause(5)",
      'await pause(5)\ntry { await look()\nreturn } catch (e) { if (Date.now() > end) throw e }',
      'try { if (Date.now() > end) return\nawait look() } catch {}\nawait pause(5)',
      'try { if (Date.now() > end) return\nawait look()\nreturn } catch { await pause(5) }',
      'try { await look()\nif (Date.now() > end) return } finally { look() }\nawait pause(5)',
      'try { await look() } catch {} finally { n++ }\nif (n > 3) return\nawait pause(5)',
      '{ await look()\nif (Date.now() > end) return }\nawait pause(5)',
      'if (await look()) { if (Date.now() > end) return } else { return }\nawait pause(5)',
      'await pause(5)\n{ if (Date.now() > end) return\nif (await look()) continue }',
      'try { if (await look()) return\nif (Date.now() > end) return } finally { await pause(5) }',
      "await look()\ntry { ctx.log('x')\nif (Date.now() > end) return } catch {}\nawait pause(5)",
      'await look()\ntry { if (new Date().getTime() > end) return } catch {}\nawait pause(5)',
      'await look()\ntry { await pause(5)\nif (Date.now() > end) return } catch {}',
      'switch (await look()) { case 1: n++\nbreak\ndefault: n++ }\nif (n > 3) return\nawait pause(5)',
      'do { if (Date.now() > end) return } while (await look())\nawait pause(5)',
      'for (;;) { if (Date.now() > end) return\nif (await look()) break }\nawait pause(5)',
      '(await look()) ? n++ : n++\nif (n > 3) return\nawait pause(5)'
    ].map((body): [string, string] => [
      `a guard in a block of its own, ${body.replace(/\n/g, '; ')}`,
      rig(`const end = Date.now() + 5\nlet n = 0\nfor (;;) { ${body} }`, PAUSE)
    ]),
    // Polls that keep what they saw, some of which once crashed the lint:
    ...[
      'let shown\nwhile (!shown && Date.now() < end) { try { shown = await look() } catch {}\nawait pause(5) }',
      'let el\nfor (let i = 0; i < 5 && el == null; i++) { try { el = await look() } catch {}\nawait pause(5) }',
      'let n = 0\nwhile (n < 3) { try { n += 1\nawait look() } catch {}\nawait pause(5) }',
      'let n = 0\nwhile (n < 3) { try { n = n + 1\nawait look() } catch {}\nawait pause(5) }',
      'let seen = 0\ndo { try { seen += await look() } catch {} finally { await pause(5) } } while (Date.now() < end)',
      'for (let i = 0; i < 5; i++) { try { await pause(5)\nreturn await look() } catch {} }',
      'for (let i = 0; i < 5; i++) { try { await pause(5)\nawait look()\nreturn } catch (e) { if (Date.now() > end) throw e } }',
      'for (;;) { if (Date.now() < end) { await look()\nawait pause(5)\ncontinue }\nreturn }',
      'for (const id of ids) { for (let i = 0; i < 5; i++) { try { if (await look(id)) break } catch {}\nawait pause(5) } }'
    ].map((body): [string, string] => [
      `a bounded poll, ${body.replace(/\n/g, '; ')}`,
      rig(`const end = Date.now() + 5\n${body}`, PAUSE)
    ]),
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
        'const end = Date.now() + 5\nfor (;;) { if (Date.now() < end) { look()\nawait pause(5) } else { return } }',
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
        'for (let n = 0; n < 3; n++) { try { look()\nawait pause(5)\nthrow new Error() } catch {} }',
        PAUSE
      )
    ],
    [
      'a loop of two rounds',
      rig('for (let n = 0; n < 2; n++) { look()\nawait pause(5) }', PAUSE)
    ],
    [
      'a retry that can go round again after its wait',
      rig(
        'for (let n = 0; n < 3; n++) { look()\nawait pause(5)\nif (await busy()) continue\nreturn }',
        PAUSE
      )
    ],
    [
      'a counter that steps where the other branch leaves',
      rig(
        'let n = 0\nfor (;;) { if (await shows()) return\nelse if (++n > 3) throw new Error()\nawait pause(5) }',
        PAUSE
      )
    ],
    [
      'a deadline that goes on with a loop around it',
      rig(
        'outer: for (const id of ids) { const end = Date.now() + 5\nfor (;;) { if (Date.now() > end) continue outer\nawait look(id)\nawait pause(5) } }',
        PAUSE
      )
    ],
    [
      'a counter whose start is worked out',
      rig(
        'let n = first()\nwhile (n < 1) { look()\nawait pause(5)\nn++ }',
        PAUSE
      )
    ],
    [
      'a counter whose step is worked out',
      rig('for (let n = 0; n < 1; n += step) { look()\nawait pause(5) }', PAUSE)
    ],
    [
      'a counter set in two places',
      rig(
        'let n = 0\nn = 0\nwhile (n < 1) { look()\nawait pause(5)\nn++ }',
        PAUSE
      )
    ],
    [
      'a guard on what a round began with',
      rig(
        'let n = 0\nfor (;;) { const last = n >= 1\nn++\nlook()\nawait pause(5)\nif (last) return }',
        PAUSE
      )
    ],
    [
      'a long wait in a loop that looks',
      rig(
        'const end = Date.now() + 5\nwhile (Date.now() < end) { look()\nfor (let n = 0; n < 3; n++) await pause(5) }',
        PAUSE
      )
    ],
    [
      'a look at what a callback sets',
      rig(
        'let seen = false\nlisten(() => { seen = true })\nconst end = Date.now() + 5\nwhile (!seen && Date.now() < end) await pause(5)',
        PAUSE
      )
    ],
    [
      'a look at a field',
      rig(
        'const end = Date.now() + 5\nwhile (!state.done && Date.now() < end) await pause(5)',
        PAUSE
      )
    ],
    [
      'a look by a function of the file',
      rig(
        'const end = Date.now() + 5\nconst isDone = async () => { return await shows() }\nwhile (Date.now() < end && !(await isDone())) await pause(5)',
        PAUSE
      )
    ],
    [
      "a look in the limit's own field",
      rig('while (Date.now() < (await read()).until) await pause(5)', PAUSE)
    ],
    [
      'a look raced with the wait',
      rig(
        'const end = Date.now() + 5\nwhile (Date.now() < end) await Promise.race([shows(), pause(5)])',
        PAUSE
      )
    ],
    [
      "the app's sleep in a bounded loop",
      rig(
        'for (let n = 0; n < 3; n++) { look()\nawait sleep(5) }',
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
      'waits whose length the other file gives, however they are named',
      rig(
        'await run(waits.pause)\nawait run(waits.nap)\nawait run(nap)\nawait run(sleep)\nawait run(utils.snooze)\nconst { nap: own } = waits\nawait run(own)',
        `${PAUSE}\nasync function nap(ms) { await pause(ms) }\nconst waits = { pause, nap: async (ms) => await pause(ms) }\nimport { sleep } from '../../src/util/sleep'\nimport * as utils from '../../src/util/utils'`
      )
    ],
    [
      'a choice of waits the other file times, by name',
      rig(
        'const sleep = opts.sleep ?? pause\nawait launchOffStack(ctx, sleep)\nconst nap = quick ? pause : other\nawait run(nap)',
        PAUSE
      )
    ],
    [
      'a wait whose length is worked out from what the other file gives',
      rig(
        'await run(async (seconds) => await pause(seconds * 1000))\nawait run(async (opts) => await pause(opts.ms))',
        PAUSE
      )
    ],
    [
      'a wait the other file times, handed on by a helper of the file',
      rig(
        'await polled(pause)',
        `${PAUSE}\nconst polled = async (nap) => await run(nap)`
      )
    ],
    [
      "the function's own wait, handed on",
      'async function f(sleep: (ms: number) => Promise<void>, opts: { sleep: (ms: number) => Promise<void> }) { await run(sleep)\nawait run(opts.sleep)\nconst { sleep: nap } = opts\nawait run(nap) }'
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
look()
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
      "an exported type that is a wait's",
      'type Sleep = (ms: number) => Promise<void>\nexport { type Sleep }'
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
      'the other half of a point from bounds',
      rig(`${TAP}\nawait device.tapOn({ point: \`20, \${node.bounds.y}\` })`)
    ],
    [
      'half a point from bounds, joined from a list',
      rig(
        `${TAP}\nawait device.tapOn({ point: [20, node.bounds.y].join(', ') })`
      )
    ],
    [
      'a fixed value that may later be from bounds',
      rig(
        `${TAP}\nlet x = 20\nif (node != null) x = node.bounds.x\nawait device.tapOnPoint({ x, y: node.bounds.y })`
      )
    ],
    ...['{ point: string }', '{ x: number; y: number }'].map(
      (type): [string, string] => [
        `a helper's own ${type}, by its type`,
        `const tapAt = async (device, at: ${type}) => await device.tapOn(at)`
      ]
    ),
    [
      'a list of fixed points tapped in turn',
      rig(
        "for (const at of [{ point: '1, 2' }, { point: '3, 4' }]) await device.tapOn(at)"
      )
    ],
    ...['KEYS[0]', 'KEYS[n]'].map((at): [string, string] => [
      `one of a list of fixed points, ${at}`,
      rig(
        `await device.tapOn(${at})`,
        "const KEYS = [{ point: '1, 2' }, { point: '3, 4' }]"
      )
    ]),
    ...[
      'for (let i = 0; i < 2; i++) await device.tapOn(KEYS[i])',
      'const n = 1\nawait device.tapOn(KEYS[n])',
      'for (const digit of pin) await device.tapOn(PAD[digit])'
    ].map((body): [string, string] => [
      `a fixed point by an index, ${body.replace(/\n/g, '; ')}`,
      rig(
        body,
        "const KEYS = [{ point: '1, 2' }, { point: '3, 4' }]\nconst PAD = { '1': { point: '10%, 80%' } }"
      )
    ]),
    ...[
      `\`\${LEFT}, \${node.bounds.y}\``,
      "LEFT + ', ' + node.bounds.y",
      "node.bounds.x + ', ' + LEFT"
    ].map((point): [string, string] => [
      `half a point from a constant, ${point}`,
      rig(`${TAP}\nawait device.tapOn({ point: ${point} })`, 'const LEFT = 20')
    ]),
    [
      'a point that is only ever null',
      rig('const b = null\nawait device.tapOnPoint({ x: b, y: b })')
    ],
    [
      'fixed points taken apart in the head of a loop',
      rig(
        'for (const { x, y } of KEYS) await device.tapOnPoint({ x, y })',
        'const KEYS = [{ x: 1, y: 2 }]'
      )
    ],
    [
      'a point by itself, from an object',
      rig(
        'await device.pointerDown(SPOTS.middle)',
        "const SPOTS = { middle: '50%, 50%' }"
      )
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
      'a command kept in an object',
      rig(
        "const rigs = { tap: device.tapOn }\nawait rigs.tap({ point: '1, 2' })"
      )
    ],
    [
      'a command sent by apply',
      rig("await device.tapOn.apply(device, [{ point: '1, 2' }])")
    ],
    [
      'a device under another name',
      rig("const phone = ctx.device()\nawait phone.tapOn({ point: '1, 2' })")
    ],
    [
      'a member this file does not name',
      rig('await device[action]({ x: 1, y: 2 })', 'const action = pick()')
    ],
    [
      'a command newer than the types, by name',
      rig("await device.command('pressAt', { x: 1, y: 2 })")
    ],
    ...['ctx.device()', 'phone', 'opts.device', 'handed'].map(
      (arg): [string, string] => [
        `a module's function handed ${arg}`,
        rig(
          `const phone = ctx.device()\nawait rigs.tapAt(${arg}, { x: 1, y: 2 })`,
          "import * as rigs from './rigs'\nlet handed: EdgeDevice"
        )
      ]
    ),
    [
      'a point worked out from itself',
      rig('let x = x + 1\nawait device.tapOnPoint({ x, y: x })')
    ],
    [
      'a value from bounds that is then fixed',
      rig(
        `${TAP}\nlet x = node.bounds.x\nx = 20\nawait device.tapOnPoint({ x, y: node.bounds.y })`
      )
    ],
    ...['node.bounds.x : 20', '20 : node.bounds.x'].map(
      (choice): [string, string] => [
        `a choice of ${choice}`,
        rig(
          `${TAP}\nawait device.tapOnPoint({ x: ok ? ${choice}, y: node.bounds.y })`
        )
      ]
    ),
    [
      'an argument whose fallback is a fixed point',
      rig("await device.tapOn(selector ?? { point: '1, 2' })")
    ],
    [
      'an argument given a fixed point later',
      rig(
        "let at = { id: 'a' }\nat = { point: '1, 2' }\nawait device.tapOn(at)"
      )
    ],
    [
      'a drag along fixed points',
      rig("await device.dragPath({ points: ['50%, 50%', '50%, 20%'] })")
    ],
    [
      'a drag along fixed points, named first',
      rig(
        'await device.dragPath({ points: PATH })',
        "const PATH = ['50%, 50%', '50%, 20%']"
      )
    ],
    [
      'a drag whose last point is fixed',
      rig(
        `${TAP}\nconst { x, y } = node.bounds\nawait device.dragPath({ points: [\`\${x}, \${y}\`, '50%, 20%'] })`
      )
    ],
    ['a point by itself', rig("await device.pointerDown('50%, 50%')")],
    [
      'a point by itself, by name',
      rig("await device.command('clickOn', '200, 640')")
    ],
    [
      'an exported point',
      "export const MIDDLE = { point: '50%, 50%' } as const"
    ],
    ['an exported x and y', 'export const MIDDLE = { x: 200, y: 640 }'],
    [
      'a point deep in an exported object',
      "export const spots = { first: { point: '50%, 50%' }, last: pick }"
    ],
    [
      'a point exported by a list',
      "const MIDDLE = { point: '50%, 50%' }\nexport { MIDDLE as middle }"
    ],
    ['a point exported by default', "export default { point: '50%, 50%' }"],
    [
      'an exported function that answers a point',
      "export const middle = () => ({ point: '50%, 50%' })"
    ],
    [
      'an exported function that returns a point on one way out',
      "export function spot(a) { if (a) return { id: 'a' }\nreturn { point: '50%, 50%' } }"
    ],
    ...[
      '{ middle() { return POINT } }',
      '{ get middle() { return POINT } }',
      'Object.freeze({ middle: POINT })',
      'class { static middle = POINT }',
      'class { middle() { return POINT } }',
      'middle',
      '{ middle }'
    ].map((value): [string, string] => [
      `an exported ${value}`,
      `function middle() { return POINT }\nexport const spots = ${value}`.replace(
        /POINT/g,
        "{ point: '50%, 50%' }"
      )
    ]),
    [
      'a declared function that answers a point, exported by default',
      "function middle() { return { point: '50%, 50%' } }\nexport default middle"
    ],
    [
      "an exported function that answers its own parameters' point",
      'export const at = (x: number, y: number) => ({ x, y })'
    ]
  ])

  allowed([
    ...[
      'let b = null',
      'let b = null as Box | null',
      'let b: Box | undefined = undefined'
    ].map((start): [string, string] => [
      `bounds read in a poll, ${start}`,
      rig(
        `${start}\nfor (let n = 0; n < 5 && b == null; n++) { b = (await find(device))?.bounds ?? null\nawait pause(500) }\nawait device.tapOnPoint({ x: b.x, y: b.y })`,
        PAUSE
      )
    ]),
    [
      'selectors by an index',
      rig(
        'for (let i = 0; i < 2; i++) await device.tapOn(ROWS[i])\nfor (const name of names) await device.tapOn(TABS[name])',
        "const ROWS = [{ id: 'a' }, { id: 'b' }]\nconst TABS = { home: { id: 'home' } }"
      )
    ],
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
      'a box of a list, taken apart in the head of the loop',
      rig(
        'for (const { x, y } of rows.map(r => r.bounds)) await device.tapOnPoint({ x, y })'
      )
    ],
    [
      'selectors kept in a list',
      rig(
        'for (const at of KEYS) await device.tapOn(at)\nawait device.tapOn(KEYS[0])',
        "const KEYS = [{ id: 'a' }, { id: 'b' }]"
      )
    ],
    [
      'a point chosen between two elements',
      rig(
        `${TAP}\nconst x = node ? node.bounds.x : other.bounds.x\nawait device.tapOnPoint({ x, y: x })`
      )
    ],
    [
      'a drag along the points of an element',
      rig(
        `${TAP}\nconst { x, y, width } = node.bounds\nawait device.dragPath({ points: [\`\${x}, \${y}\`, \`\${x + width}, \${y}\`], duration: 5 })\nawait device.pointerDown(\`\${x}, \${y}\`)\nawait device.pointerUp()`
      )
    ],
    [
      'exports that hold no fixed point',
      `export const ROW = { id: 'row', text: 'a' }
export const UP = { start: '50%, 80%', end: '50%, 20%' }
export const CLOCK = { x: 0, y: 0, width: 5, height: 5 }
export function plain(): void { [1].map(() => { return { x: 1, y: 2 } }) }
export function centreOf(node) { const { x, y, width } = node.bounds
return { x: x + width / 2, y } }
export async function scroll(device) { await device.scrollAt({ point: '50%, 50%' }) }`
    ],
    [
      'callbacks of other calls',
      rig("await ctx.recordScreen('a', async () => { look()\nawait tap() })")
    ],
    [
      'points that reach no device',
      rig(
        'corners.push({ x: 0, y: 0 })\nexpect(size).toEqual({ x: 0, y: 0 })\nctx.log(JSON.stringify({ x: 1, y: 2 }))\nsizes.set(name, { x: 1, y: 2 })\nshapes.add({ x: 1, y: 2 })',
        "const shapes = { add: corners.push }\nconst name = 'a'"
      )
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
      'a repeat of text whose type is not known',
      rig("ctx.log(names.join('-').repeat(2))\nctx.log(dash.repeat(40 - n))")
    ],
    [
      'a command field of something else',
      rig('ctx.log(answer.command)\nctx.log(`$' + '{step.command}`)')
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

  it('names an exported point where it is written', () => {
    expect(
      lintSteps('rigs/a.ts', "const A = { point: '1, 2' }\nexport { A }")
    ).toEqual([
      { file: 'rigs/a.ts', line: 1, rule: 'coordinate-tap', text: "'1, 2'" }
    ])
  })
})

describe('lintTree', () => {
  let dir = ''
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
    jest.restoreAllMocks()
  })

  it('reads specs, rigs and the core a spec can import, and no unit test', () => {
    dir = mkdtempSync(join(tmpdir(), 'step-lint-test-'))
    for (const sub of ['tests', 'rigs', 'core']) mkdirSync(join(dir, sub))
    const sleeps = `${PAUSE}\nvoid pause(8000)\n`
    const exports = `export ${PAUSE}\n`
    // A sleep of more than one statement, which is no wrapper:
    const settles = `export async function settle(ctx, ms) {
  ctx.log('settling')
  await new Promise(resolve => setTimeout(resolve, ms))
}
`
    writeFileSync(join(dir, 'tests', 'a.e2e.ts'), sleeps)
    writeFileSync(join(dir, 'tests', 'a.test.ts'), sleeps)
    writeFileSync(join(dir, 'rigs', 'b.ts'), exports)
    writeFileSync(join(dir, 'rigs', 'b.test.ts'), exports)
    writeFileSync(join(dir, 'core', 'c.ts'), settles)
    writeFileSync(join(dir, 'core', 'worlds.ts'), settles)
    writeFileSync(join(dir, 'core', 'edgeNode.ts'), settles)
    writeFileSync(join(dir, 'core', 'd.ts'), exports)
    writeFileSync(join(dir, 'core', 'd.test.ts'), exports)
    expect(
      lintTree(dir).map(({ file, line, rule }) => [file, line, rule])
    ).toEqual([
      [join('tests', 'a.e2e.ts'), 4, 'fixed-sleep'],
      [join('rigs', 'b.ts'), 1, 'fixed-sleep'],
      [join('core', 'c.ts'), 3, 'fixed-sleep'],
      [join('core', 'd.ts'), 1, 'fixed-sleep']
    ])
  })

  it('names the file that an error came from', () => {
    dir = mkdtempSync(join(tmpdir(), 'step-lint-test-'))
    for (const sub of ['rigs', 'core']) mkdirSync(join(dir, sub))
    jest.spyOn(stepLint, 'lintSteps').mockImplementation(() => {
      throw new RangeError('too deep')
    })
    for (const file of [join('core', 'c.ts'), join('rigs', 'b.ts')]) {
      writeFileSync(join(dir, file), '')
      expect(() => lintTree(dir)).toThrow(
        `The lint failed on ${file}: RangeError: too deep`
      )
    }
  })
})
