import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { base16 } from 'rfc4648'

import { type AppFile, readAppFile } from './appFile'
import { HarnessFault } from './errors'
import {
  makeApk,
  makeIpa,
  makeManifest,
  makeSigningBlock,
  makeZip,
  V2,
  V3
} from './test/fakeBuilds'

const read = (bytes: Buffer, platform: 'ios' | 'android'): AppFile => {
  const file = join(
    mkdtempSync(join(tmpdir(), 'app-file-')),
    platform === 'ios' ? 'edge-1.ipa' : 'edge-1.apk'
  )
  writeFileSync(file, bytes)
  return readAppFile(file, platform)
}
const hashOf = (text: string): string =>
  base16.stringify(createHash('sha256').update(text).digest()).toLowerCase()

const errorOf = (bytes: Buffer, platform: 'ios' | 'android'): string => {
  try {
    read(bytes, platform)
  } catch (error) {
    assert.ok(error instanceof HarnessFault)
    return error.message
  }
  throw new Error('the file was read')
}

const refuses = (
  bytes: Buffer,
  platform: 'ios' | 'android',
  words: RegExp
): void => {
  const message = errorOf(bytes, platform)
  // The whole path, since a kept file is met again by later runs:
  assert.match(message, /^cannot read the build \/.*\/edge-1\.(apk|ipa): /)
  assert.match(message, words)
}

describe('what a build file says', () => {
  it('an APK says its app, version code and signing certificate', () => {
    assert.deepEqual(
      read(
        makeApk({ appId: 'a.b', versionCode: 26123012, certificate: 'mine' }),
        'android'
      ),
      { appId: 'a.b', versionCode: 26123012, signer: hashOf('mine') }
    )
  })

  it('a stored manifest with UTF-8 strings, long ones too, reads the same', () => {
    const long = 'x'.repeat(200)
    const apk = makeZip(
      [
        { name: 'classes.dex', data: Buffer.from('code') },
        {
          name: 'AndroidManifest.xml',
          data: makeManifest(
            { note: long, package: 'a.b', versionCode: 7 },
            true
          )
        }
      ],
      makeSigningBlock({ [V2]: 'mine' })
    )
    assert.deepEqual(read(apk, 'android'), {
      appId: 'a.b',
      versionCode: 7,
      signer: hashOf('mine')
    })
  })

  it('the v3 certificate comes before the v2 one', () => {
    const apk = makeZip(
      [
        {
          name: 'AndroidManifest.xml',
          data: makeManifest({ package: 'a.b', versionCode: 7 })
        }
      ],
      makeSigningBlock({ [V2]: 'old', [V3]: 'new' })
    )
    assert.equal(read(apk, 'android').signer, hashOf('new'))
  })

  it('an IPA says its app and its signing team, and no version code', () => {
    assert.deepEqual(read(makeIpa({ appId: 'co.x.y', team: 'T1' }), 'ios'), {
      appId: 'co.x.y',
      signer: 'T1'
    })
  })

  it('a file that does not say is a harness error naming what it lacks', () => {
    const manifest = (attributes: Record<string, string | number>): Buffer =>
      makeZip(
        [{ name: 'AndroidManifest.xml', data: makeManifest(attributes) }],
        makeSigningBlock({ [V2]: 'mine' })
      )
    refuses(
      Buffer.from('not a zip, but longer than its end'),
      'android',
      /no zip/
    )
    refuses(makeZip([]), 'android', /no AndroidManifest\.xml/)
    refuses(manifest({ versionCode: 1 }), 'android', /no package/)
    refuses(manifest({ package: 'a.b' }), 'android', /no version code/)
    const named = {
      name: 'AndroidManifest.xml',
      data: makeManifest({ package: 'a.b', versionCode: 1 })
    }
    refuses(makeZip([named]), 'android', /no APK signing block/)
    refuses(
      makeZip([named], makeSigningBlock({ 1: 'mine' })),
      'android',
      /no v2 or v3 signature/
    )
    refuses(makeZip([]), 'ios', /no embedded\.mobileprovision/)
    refuses(
      makeZip([
        {
          name: 'Payload/edge.app/embedded.mobileprovision',
          data: Buffer.from('<plist></plist>')
        }
      ]),
      'ios',
      /no application-identifier/
    )
  })

  it('a damaged file names the part that could not be read', () => {
    /** The entry's compressed bytes made no deflate stream. */
    const damaged = (file: Buffer, name: string): Buffer => {
      const at = file.indexOf(name) + name.length + 4
      file.fill(0xff, at, at + 8)
      return file
    }
    refuses(
      damaged(makeApk(), 'AndroidManifest.xml'),
      'android',
      /: its AndroidManifest\.xml could not be read: .+/
    )
    refuses(
      damaged(makeIpa(), 'Payload/edge.app/embedded.mobileprovision'),
      'ios',
      /: its embedded\.mobileprovision could not be read: .+/
    )
    const pastEnd = makeApk()
    pastEnd.writeUInt32LE(pastEnd.length, pastEnd.length - 6)
    refuses(
      pastEnd,
      'android',
      /: its zip directory could not be read: .*out of range/
    )
    const block = makeSigningBlock({ [V2]: 'mine' })
    // The signers' length, past the block's size and the pair's header:
    block.writeUInt32LE(1, 8 + 12)
    const xml = makeManifest({ package: 'a.b', versionCode: 1 })
    refuses(
      makeZip([{ name: 'AndroidManifest.xml', data: xml }], block),
      'android',
      /: its APK signing block could not be read: .+/
    )
  })

  it('a broken zip directory and a manifest with no element are named', () => {
    const broken = makeApk()
    broken.writeUInt32LE(0, broken.readUInt32LE(broken.length - 6))
    refuses(broken, 'android', /zip directory is broken/)
    const whole = makeManifest({ package: 'a.b' })
    const cut = whole.subarray(0, 8 + whole.readUInt32LE(12))
    refuses(
      makeZip(
        [{ name: 'AndroidManifest.xml', data: cut }],
        makeSigningBlock({ [V2]: 'mine' })
      ),
      'android',
      /no package/
    )
  })
})
