import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'

import { asNumber, asOptional, asString } from 'cleaners'

import { asExact } from '../fundPool/config'
import { folderTime } from './escrow'
import { forgetAll, isRemembered } from './redact'
import { settleFolders } from './settle'
import { type EscrowBench, escrowBench } from './test/escrowBench'

afterEach(() => {
  forgetAll()
})

const NOW = new Date('2026-12-10T12:00:00.123Z')
const RUN = {
  runId: 'run-1',
  lane: 'funds-utxo',
  scenario: 'send/litecoin#plain',
  surface: 'ios-app'
}
const FOLDER = '2026-12-10T12:00:00.123Z-funds-utxo-ios-app'
const SEED = 'abandon ability able about above absent'
const RAW = { litecoinKey: SEED, format: 'bip84', coinType: 2, extra: [1] }
const LITECOIN = {
  name: 'My Litecoin',
  walletType: 'wallet:litecoin',
  kind: 'wallet'
} as const

const contentsOf = ({ s3 }: EscrowBench, name: string): any =>
  JSON.parse(String(s3.objects.get(`fixture-bucket/${name}`)))

describe('an escrow folder', () => {
  it('has its run.json before any key, and the key as it was given', async () => {
    const bench = escrowBench()
    const folder = await bench.escrow.open(RUN, NOW)
    assert.equal(folder.name, FOLDER)
    assert.deepEqual(bench.objects(), [`open/${FOLDER}/run.json`])

    const key = await folder.addKey(LITECOIN, RAW)
    assert.deepEqual(key, { ...LITECOIN, n: 1 })
    const file = `open/${FOLDER}/litecoin/1-My%20Litecoin.json`
    assert.deepEqual(contentsOf(bench, file), RAW)
    assert.deepEqual(bench.runOf(FOLDER).keys, [{ ...LITECOIN, n: 1 }])
    assert.equal(isRemembered(SEED), true)
    // The key was named in run.json before its file was written:
    assert.deepEqual(
      bench.s3.puts.map(({ name, acl }) => [name.split('/').pop(), acl]),
      [
        ['run.json', 'private'],
        ['run.json', 'private'],
        ['1-My%20Litecoin.json', 'private']
      ]
    )
    // And each of them was read back:
    assert.deepEqual(
      bench.s3.gets,
      bench.s3.puts.map(({ name }) => name)
    )
    assert.deepEqual(await folder.readKey(key), { privateKeys: RAW })
  })

  it('keeps a one-run key as its WIF alone', async () => {
    const bench = escrowBench()
    const folder = await bench.escrow.open(RUN, NOW)
    const kind = 'wif' as const
    await folder.addKey(
      { ...LITECOIN, name: 'one-run', kind, address: 'Laddress' },
      { wif: 'made-up-wif-0001' }
    )
    const file = `open/${FOLDER}/litecoin/1-one-run.json`
    assert.deepEqual(contentsOf(bench, file), { wif: 'made-up-wif-0001' })
    assert.equal(bench.runOf(FOLDER).keys[0].address, 'Laddress')
    assert.equal(isRemembered('made-up-wif-0001'), true)
    assert.deepEqual(await folder.readKey(folder.keys[0]), {
      wif: 'made-up-wif-0001'
    })
  })

  it('has each write tried again, since nobody could make it later', async () => {
    const { escrow, s3 } = escrowBench()
    const folder = await escrow.open(RUN, NOW)
    await folder.addKey(LITECOIN, RAW)
    assert.ok(s3.puts.length >= 3)
    assert.ok(s3.puts.every(({ retries }) => retries))
  })

  it('puts a key into the same file when it is given again after an error', async () => {
    const bench = escrowBench()
    const folder = await bench.escrow.open(RUN, NOW)
    const { putObject } = bench.s3
    let count = 0
    bench.s3.putObject = async (...args) => {
      // First the note of the key fails, and then its file, which arrives:
      if (++count === 1) throw new Error('away')
      await putObject(...args)
      if (count === 3) throw new Error('away')
    }
    await assert.rejects(folder.addKey(LITECOIN, RAW), /did not take .*: away/)
    await assert.rejects(folder.addKey(LITECOIN, RAW), /did not take .*: away/)
    await folder.addKey(LITECOIN, RAW)
    assert.equal(bench.runOf(FOLDER).keys.length, 1)
    assert.equal(bench.keysOf(FOLDER).length, 1)
    assert.equal((await folder.addKey(LITECOIN, { ...RAW })).n, 2)
  })

  it('keeps no number for a key that run.json did not take', async () => {
    const bench = escrowBench()
    const folder = await bench.escrow.open(RUN, NOW)
    // A wallet whose name holds a key:
    const secret = 'made up seed in a name'
    const named = { ...LITECOIN, name: secret }
    const raw = { ...RAW, litecoinKey: secret }
    await assert.rejects(folder.addKey(named, raw), /would hold a private key/)
    assert.equal((await folder.addKey(LITECOIN, RAW)).n, 1)
    await assert.rejects(folder.addKey(named, raw), /would hold a private key/)
    assert.equal(bench.keysOf(FOLDER).length, 1)
    assert.ok(bench.objects().every(name => !name.includes('seed')))
    assert.equal((await bench.load(FOLDER)).problem, undefined)
  })

  it('writes the changes that come during a write all at once', async () => {
    const bench = escrowBench()
    const folder = await bench.escrow.open(RUN, NOW)
    const before = bench.s3.puts.length
    await Promise.all(
      ['a', 'b', 'c', 'd'].map(async day => {
        await folder.note(run => {
          run.tried.push(day)
        })
        // Each is there once it was waited for:
        assert.ok(bench.runOf(FOLDER).tried.includes(day))
      })
    )
    assert.deepEqual(bench.runOf(FOLDER).tried, ['a', 'b', 'c', 'd'])
    assert.ok(bench.s3.puts.length - before <= 2)
  })

  it('has each delete tried again, too', async () => {
    const bench = escrowBench()
    const folder = await bench.makeFolder()
    const { deleteObject } = bench.s3
    const asked: unknown[] = []
    bench.s3.deleteObject = async (key, bucket, object, options) => {
      asked.push(options)
      await deleteObject(key, bucket, object)
    }
    await settleFolders(bench.deps, [folder], {
      ...{ keepKeys: false, patienceMs: 1000, repeats: false }
    })
    // Of its key, and of the run.json that is under swept/ then:
    assert.deepEqual(asked, [{ retries: true }, { retries: true }])
    assert.deepEqual(bench.objects(), [`swept/${folder.name}/run.json`])
  })

  it('has a cleaner for each field of run.json, as the compiler checks', () => {
    interface Note {
      n: number
      reason?: string
    }
    asExact<Note>({ n: asNumber, reason: asOptional(asString) })
    // @ts-expect-error A field that may be missing is not left out of it:
    asExact<Note>({ n: asNumber })
  })

  it('refuses a write that is not read back the same', async () => {
    for (const how of ['write', 'read', 'other bytes', 'nothing']) {
      const bench = escrowBench()
      const folder = await bench.escrow.open(RUN, NOW)
      const { getObject } = bench.s3
      bench.s3.onCall = (method, name) => {
        if (!name.includes('litecoin/')) return
        if (how === 'write' && method === 'PUT') throw new Error('answered 403')
        if (how === 'read' && method === 'GET') throw new Error('answered 500')
      }
      bench.s3.getObject = async (key, bucket, object) => {
        const body = await getObject(key, bucket, object)
        if (!object.includes('litecoin/')) return body
        if (how === 'other bytes') return Buffer.from(`${String(body)} `)
        return how === 'nothing' ? undefined : body
      }
      await assert.rejects(
        folder.addKey(LITECOIN, RAW),
        (error: Error) =>
          error.name === 'Blocked' &&
          /^the escrow (did not take|does not give) open/.test(error.message) &&
          !error.message.includes(SEED),
        how
      )
      // Nobody would send money to it, and the folder does not name it as here:
      assert.deepEqual(folder.keys, [], how)
    }
  })

  it('tells wallets apart by number, whatever they are called', async () => {
    const bench = escrowBench()
    const folder = await bench.escrow.open(RUN, NOW)
    const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}'
    const names = [
      ...['same', 'same', '', 'a/b c%', "it's (x)*!", family, 'x\uD800y'],
      `${'y'.repeat(39)}\u{1F600}${'z'.repeat(260)}`
    ]
    for (const [i, name] of names.entries()) {
      await folder.addKey(
        { ...LITECOIN, name },
        { litecoinKey: `made up phrase ${i}` }
      )
    }
    assert.deepEqual(
      bench
        .keysOf(FOLDER)
        .map(path => decodeURIComponent(path.split('/').pop() ?? '')),
      [
        '1-same.json',
        '2-same.json',
        '3-.json',
        '4-a/b c%.json',
        "5-it's (x)*!.json",
        `6-${family}.json`,
        '7-x\uFFFDy.json',
        `8-${'y'.repeat(39)}\u{1F600}.json`
      ]
    )
    assert.ok(bench.keysOf(FOLDER).every(path => !/[ '()*!]/.test(path)))
    // Another process finds each again:
    const loaded = await bench.load(FOLDER)
    assert.equal(loaded.problem, undefined)
    assert.equal(loaded.keys.length, names.length)
    for (const [i, key] of loaded.keys.entries()) {
      assert.deepEqual(await loaded.readKey(key), {
        privateKeys: { litecoinKey: `made up phrase ${i}` }
      })
    }
  })

  it('never writes a run.json that holds a key', async () => {
    const bench = escrowBench()
    const folder = await bench.escrow.open(RUN, NOW)
    await folder.addKey(LITECOIN, RAW)
    const before = bench.runOf(FOLDER)
    for (const text of [SEED, `x ${SEED.toUpperCase()} y`]) {
      await assert.rejects(
        folder.note(run => {
          run.unread = [text]
        }),
        {
          name: 'HarnessFault',
          message: `${FOLDER}: its run.json would hold a private key, so it was not written`
        }
      )
    }
    assert.deepEqual(bench.runOf(FOLDER), before)
    // The folder can still be noted in, without what was refused:
    await folder.note(run => {
      run.unread = []
    })
    assert.deepEqual(bench.runOf(FOLDER).unread, [])
  })

  it('takes no key that it could not look for later', async () => {
    const bench = escrowBench()
    const folder = await bench.escrow.open(RUN, NOW)
    for (const [kind, contents, why] of [
      ['wallet', { format: 'bip84' }, /no field that is known to be a key/],
      ['wallet', { litecoinKey: 'short' }, /litecoinKey: .*fewer than 8/],
      ['wif', { key: 'made-up-wif-0002' }, /it has no wif/],
      ['wif', { wif: 'short' }, /fewer than 8/]
    ] as const) {
      await assert.rejects(folder.addKey({ ...LITECOIN, kind }, contents), why)
    }
    assert.deepEqual(bench.objects(), [`open/${FOLDER}/run.json`])
  })

  it('writes changes one after the other, and loses none', async () => {
    const bench = escrowBench()
    const folder = await bench.escrow.open(RUN, NOW)
    await Promise.all(
      ['a', 'b', 'c'].map(async day => {
        await folder.note(run => {
          run.tried.push(day)
        })
      })
    )
    assert.deepEqual(bench.runOf(FOLDER).tried, ['a', 'b', 'c'])
    // One failed write does not end the others:
    bench.dieAfter(0)
    await assert.rejects(folder.note(() => {}))
    bench.revive()
    await folder.note(run => {
      run.tried = []
    })
    assert.deepEqual(bench.runOf(FOLDER).tried, [])
  })

  it('gets a name of its own', async () => {
    const { escrow } = escrowBench()
    const names = [await escrow.open(RUN, NOW), await escrow.open(RUN, NOW)]
    assert.deepEqual(
      names.map(({ name }) => name),
      [FOLDER, FOLDER.replace('.123Z', '.124Z')]
    )
  })
})

describe('the folders of the escrow', () => {
  it('are listed by name, and what is in none is told apart', async () => {
    const bench = escrowBench()
    const folder = await bench.escrow.open(RUN, NOW)
    await folder.addKey(LITECOIN, RAW)
    await bench.escrow.open(RUN, new Date('2026-12-09T00:00:00.000Z'))
    bench.put('open/notes.txt', 'x')
    bench.put('open/2026-13-45T00:00:00.000Z-a-b/run.json', '{}')
    const { folders, strays } = await bench.escrow.list('open')
    assert.deepEqual(folders, [
      {
        place: 'open',
        name: '2026-12-09T00:00:00.000Z-funds-utxo-ios-app',
        files: ['run.json']
      },
      {
        place: 'open',
        name: FOLDER,
        files: ['run.json', 'litecoin/1-My%20Litecoin.json']
      }
    ])
    assert.deepEqual(strays, [
      'open/notes.txt',
      'open/2026-13-45T00:00:00.000Z-a-b/run.json'
    ])
    const { folders: some } = await bench.escrow.list('open', '2026-12-10')
    assert.deepEqual(
      some.map(({ name }) => name),
      [FOLDER]
    )
    assert.equal(folderTime(FOLDER)?.getTime(), NOW.getTime())
  })

  it('have a problem when run.json and the files do not fit', async () => {
    const run = `open/${FOLDER}/run.json`
    const change =
      (edit: (run: any) => void) =>
      (bench: EscrowBench): void => {
        const json = bench.runOf(FOLDER)
        edit(json)
        bench.put(run, JSON.stringify(json))
      }
    const cases: Array<[string, (bench: EscrowBench) => void]> = [
      [
        'it has no run.json',
        ({ remove }) => {
          remove(run)
        }
      ],
      [
        'its run.json cannot be read',
        ({ put }) => {
          put(run, '{')
        }
      ],
      [
        'its run.json cannot be read',
        change(json => {
          json.aRuleOfTomorrow = true
        })
      ],
      [
        'its run.json cannot be read',
        change(json => {
          json.funds = [{ state: 'lost' }]
        })
      ],
      [
        'its run.json has two keys of one number',
        change(json => {
          json.keys.push(json.keys[0])
        })
      ],
      [
        'its run.json has a payment to a key that it does not name',
        change(json => {
          json.funds = [
            {
              ...{ requestId: 'a', key: 2, currency: 'litecoin' },
              ...{ nativeAmount: '1', state: 'paid' }
            }
          ]
        })
      ],
      [
        'it has a file that its run.json does not name',
        change(json => {
          json.keys = []
        })
      ],
      [
        'it has a file that its run.json does not name',
        ({ put }) => {
          put(`open/${FOLDER}/notes.txt`, 'x')
        }
      ]
    ]
    for (const [problem, damage] of cases) {
      const bench = escrowBench()
      const folder = await bench.escrow.open(RUN, NOW)
      await folder.addKey(LITECOIN, RAW)
      assert.equal((await bench.load(FOLDER)).problem, undefined)
      damage(bench)
      const loaded = await bench.load(FOLDER)
      assert.equal(loaded.problem, problem)
      if (problem === 'it has no run.json') {
        assert.throws(() => loaded.run, /no run\.json/)
      }
    }
  })

  it('are gone when another process finished them', async () => {
    const bench = escrowBench()
    const folder = await bench.escrow.open(RUN, NOW)
    const [listed] = (await bench.escrow.list('open')).folders
    await folder.finish(NOW)
    assert.deepEqual(bench.objects(), [`swept/${FOLDER}/run.json`])
    assert.equal(bench.runOf(FOLDER, 'swept').swept, NOW.toISOString())
    assert.equal(await bench.escrow.load(listed), undefined)
    // Whoever has it still does not make it anew:
    await folder.finish(new Date(0))
    assert.equal(bench.runOf(FOLDER, 'swept').swept, NOW.toISOString())
  })

  it('are not finished while a key is there', async () => {
    const bench = escrowBench()
    const folder = await bench.escrow.open(RUN, NOW)
    bench.put(`open/${FOLDER}/litecoin/9-late.json`, '{}')
    await assert.rejects(folder.finish(NOW), /a key that nobody asked for/)
    assert.equal(bench.objects().length, 2)
  })

  it('tell a key file that is gone, or is no key, and never quote it', async () => {
    const bench = escrowBench()
    const folder = await bench.escrow.open(RUN, NOW)
    const key = await folder.addKey(LITECOIN, RAW)
    const [path] = bench.keysOf(FOLDER)
    for (const text of ['private-words {', '["private-words"]', '{"a":"b"}']) {
      bench.put(path, text)
      await assert.rejects(
        folder.readKey(key),
        (error: Error) =>
          /^its key 1 cannot be read: it (is no object|has no field)/.test(
            error.message
          ) && !error.message.includes('private-words')
      )
    }
    bench.remove(path)
    assert.equal(await folder.readKey(key), undefined)
    assert.deepEqual(folder.keys, [])
  })

  it('move to stuck/ without losing a key, wherever the move ends', async () => {
    const reason = 'no seed or key to import'
    let died = true
    for (let step = 0; died; ++step) {
      assert.ok(step < 40)
      const bench = escrowBench()
      const folder = await bench.makeFolder({ wallets: 2, wifs: 1 })
      const { name } = folder
      const keys = bench.keysOf(name).map(path => path.split('/')[3])
      bench.dieAfter(step)
      await folder.setAside(reason, NOW).catch(() => {})
      died = bench.revive()
      // Each key is in one place at least, with a run.json beside it:
      for (const key of keys) {
        assert.ok(
          bench.objects().some(path => path.endsWith(`/${key}`)),
          `${key} is lost after ${step}`
        )
      }
      for (const place of ['open', 'stuck'] as const) {
        if (bench.keysOf(name, place).length > 0) {
          assert.equal((await bench.load(name, place)).problem, undefined)
        }
      }
      // And the next process ends it:
      const { files } = (await bench.escrow.list('open')).folders[0] ?? {}
      if (files != null) {
        const again = await bench.load(name)
        await again.setAside(again.run.stuck?.reason ?? reason, NOW)
      }
      assert.equal(bench.keysOf(name, 'stuck').length, 3)
      assert.equal(bench.objects().length, 4)
      const { stuck } = bench.runOf(name, 'stuck')
      assert.deepEqual(stuck, { at: NOW.toISOString(), reason })
    }
  })
})
