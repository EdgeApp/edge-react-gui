// Verify the finished files, not merely the checkout used to build them.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'

const [target, dir, number] = process.argv.slice(2)
assert.match(number ?? '', /^[1-9][0-9]*$/)
assert.ok(target === 'android' || target === 'ios-simulator')
const app = 'app.edge.intercomqa'
const isAndroid = target === 'android'
const file = join(
  dir,
  isAndroid ? 'Edge-Chat-QA.apk' : 'Edge-Chat-QA-Simulator.zip'
)
const run = (exe, args, input) =>
  execFileSync(exe, args, { input, maxBuffer: 64 * 1024 * 1024 })
const member = name => run('unzip', ['-p', file, name])
let bundle
if (isAndroid) {
  const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT
  assert.ok(sdk, 'Android SDK required')
  const analyzer = join(sdk, 'cmdline-tools/latest/bin/apkanalyzer')
  const manifest = (...args) =>
    run(analyzer, ['manifest', ...args, file])
      .toString()
      .trim()
  assert.equal(manifest('application-id'), app)
  assert.equal(manifest('version-code'), number)
  assert.equal(manifest('debuggable'), 'true')
  const xml = manifest('print')
  assert.ok(
    !/android:authorities="[^"]*co\.edgesecure\.app(?:[.";])/.test(xml),
    'Production provider authority in QA package'
  )
  const filters =
    xml.match(/<intent-filter\b[^>]*>[\s\S]*?<\/intent-filter>/g) ?? []
  assert.ok(
    filters.some(filter => filter.includes('android.intent.category.LAUNCHER'))
  )
  assert.ok(
    !filters.some(filter =>
      filter.includes('android.intent.category.BROWSABLE')
    )
  )
  run(join(sdk, 'build-tools/36.1.0/apksigner'), ['verify', file])
  bundle = member('assets/index.android.bundle')
} else {
  const info = member('Edge.app/Info.plist')
  const plist = (key, format = 'raw') =>
    run('plutil', ['-extract', key, format, '-o', '-', '-'], info)
      .toString()
      .trim()
  assert.equal(plist('CFBundleIdentifier'), app)
  assert.equal(plist('CFBundleVersion'), number)
  assert.equal(plist('DTPlatformName'), 'iphonesimulator')
  const urls = JSON.parse(plist('CFBundleURLTypes', 'json'))
  assert.deepEqual(
    urls.flatMap(item => item.CFBundleURLSchemes),
    ['edge-intercom-qa']
  )
  bundle = member('Edge.app/main.jsbundle')
}
for (const marker of [app, 'edge-chat-qa-install-v1', 'intercom_user_jwt']) {
  assert.ok(bundle.includes(marker), 'Missing QA code in embedded JS')
}
const hash = createHash('sha256')
for await (const chunk of createReadStream(file)) hash.update(chunk)
await writeFile(
  file + '.sha256',
  hash.digest('hex') + '  ' + basename(file) + '\n'
)
