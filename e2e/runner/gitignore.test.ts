import assert from 'node:assert/strict'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { execFile } from './exec'

const ROOT = join(__dirname, '..', '..')

const ignored = async (path: string): Promise<boolean> => {
  const result = await execFile(
    'git',
    ['check-ignore', '--quiet', '--no-index', path],
    { cwd: ROOT }
  )
  assert.ok(result.code === 0 || result.code === 1, result.stderr)
  return result.code === 0
}

// The runner writes nothing into the checkout but c8's coverage: its
// settings, caches and runs are under HOME (config.ts).
describe('gitignore', () => {
  it('ignores the coverage c8 writes', async () => {
    assert.equal(await ignored('coverage/tmp/coverage-1.json'), true)
  })

  it('does not ignore the code', async () => {
    assert.equal(await ignored('e2e/runner/run.ts'), false)
    assert.equal(await ignored('e2e/runner/stacks/servers.json'), false)
    assert.equal(await ignored('e2e/runner/compositions/modules.json'), false)
    // .gitignore ignores every build/ but this one:
    assert.equal(await ignored('e2e/runner/compositions/build/mason.ts'), false)
    assert.equal(await ignored('android/app/build/x.apk'), true)
  })

  it("ignores a secret world's accounts and documents, and nothing else of it", async () => {
    const worlds = 'e2e/fixtures/worlds'
    for (const file of ['accounts.json', 'couch/login-logins.jsonl']) {
      assert.equal(await ignored(`${worlds}/secret-x/${file}`), true, file)
      assert.equal(await ignored(`${worlds}/hello/${file}`), false, file)
    }
    for (const file of ['world.ts', 'expected.json', 'pin.sha256'])
      assert.equal(await ignored(`${worlds}/secret-x/${file}`), false, file)
  })
})
