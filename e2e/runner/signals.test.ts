import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

describe('signals', () => {
  it('finishes the cleanup after a SIGHUP though its terminal is gone, then exits 129', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'edge-e2e-hup-'))
    const done = join(dir, 'cleaned-up')
    const script = join(dir, 'command.js')
    // A command whose cleanup writes to both streams before and after a pause,
    // in which Node reports the failed writes:
    writeFileSync(
      script,
      `const { writeFileSync } = require('node:fs')
const { onInterrupt } = require(${JSON.stringify(join(__dirname, 'signals'))})
const write = line => {
  process.stdout.write(line + '\\n')
  process.stderr.write(line + '\\n')
}
onInterrupt({
  now: () => new Date(),
  say: write,
  doing: 'cleaning up',
  cleanUp: async () => {
    for (let i = 0; i < 3; i++) {
      write('still cleaning up')
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    writeFileSync(${JSON.stringify(done)}, '')
  }
})
setInterval(() => {}, 1000)
write('ready')
`
    )
    const child = spawn(
      process.execPath,
      ['-r', require.resolve('sucrase/register'), script],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    )
    const exited = new Promise(resolve => {
      child.on('exit', (code, signal) => {
        resolve({ code, signal })
      })
    })
    await new Promise(resolve => child.stdout.once('data', resolve))
    child.stdout.destroy()
    child.stderr.destroy()
    child.kill('SIGHUP')
    assert.deepEqual(await exited, { code: 129, signal: null })
    assert.ok(existsSync(done))
  })
})
