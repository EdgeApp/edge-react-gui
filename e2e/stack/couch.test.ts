/**
 * @jest-environment node
 */
import { describe, expect, it } from '@jest/globals'

import { CouchError, makeCouchClient, purgeBatches } from './couch'

interface Call {
  method: string
  url: string
  auth?: string
  body?: any
}

/** A fetch that records each call and answers from a script. */
function scriptedFetch(answers: Array<{ status?: number; body?: unknown }>): {
  calls: Call[]
  fetch: typeof fetch
} {
  const calls: Call[] = []
  const fakeFetch = async (url: any, init: any): Promise<Response> => {
    calls.push({
      method: init.method,
      url: String(url),
      auth: init.headers.authorization,
      body: init.body == null ? undefined : JSON.parse(init.body)
    })
    const answer = answers.shift() ?? {}
    const text = answer.body == null ? '' : JSON.stringify(answer.body)
    return new Response(text, { status: answer.status ?? 200 })
  }
  return { calls, fetch: fakeFetch as typeof fetch }
}

describe('makeCouchClient', () => {
  it('moves the URL credentials into a header', async () => {
    const { calls, fetch } = scriptedFetch([
      { body: { _id: 'a', _rev: '1-a' } }
    ])
    const couch = makeCouchClient('http://admin:p%40ss@127.0.0.1:5984/', fetch)
    expect(await couch.get('db', 'a')).toEqual({ _id: 'a', _rev: '1-a' })
    expect(calls[0].url).toBe('http://127.0.0.1:5984/db/a')
    expect(calls[0].auth).toBe(
      'Basic ' + Buffer.from('admin:p@ss').toString('base64')
    )
  })

  it('sends no credentials when the URL has none', async () => {
    const { calls, fetch } = scriptedFetch([{ status: 404, body: {} }])
    const couch = makeCouchClient('http://127.0.0.1:5984', fetch)
    expect(await couch.get('db', 'a:b')).toBeUndefined()
    expect(calls[0].url).toBe('http://127.0.0.1:5984/db/a%3Ab')
    expect(calls[0].auth).toBeUndefined()
  })

  it('lists leaf revisions, deleted ones included', async () => {
    const { calls, fetch } = scriptedFetch([
      {
        body: [
          { ok: { _id: 'a', _rev: '2-x' } },
          { ok: { _id: 'a', _rev: '3-y', _deleted: true } },
          { missing: '1-z' }
        ]
      },
      { status: 404, body: { error: 'not_found' } },
      { status: 500, body: { error: 'boom' } }
    ])
    const couch = makeCouchClient('http://127.0.0.1:5984', fetch)
    expect(await couch.leafRevs('db', 'a')).toEqual(['2-x', '3-y'])
    expect(calls[0].url).toBe('http://127.0.0.1:5984/db/a?open_revs=all')
    expect(await couch.leafRevs('db', 'gone')).toEqual([])
    await expect(couch.leafRevs('db', 'a')).rejects.toThrow(
      'CouchDB GET db/a: 500'
    )
  })

  it('purges what it is given, and nothing for none', async () => {
    const { calls, fetch } = scriptedFetch([])
    const couch = makeCouchClient('http://127.0.0.1:5984', fetch)
    await couch.purge('db', {})
    expect(calls).toHaveLength(0)
    await couch.purge('db', { a: ['1-a'] })
    expect(calls[0].url).toBe('http://127.0.0.1:5984/db/_purge')
    expect(calls[0].body).toEqual({ a: ['1-a'] })
  })

  it('batches a purge at 100 ids', () => {
    const revs: Record<string, string[]> = {}
    for (let i = 0; i < 250; ++i) revs[`id${i}`] = ['1-a']
    expect(purgeBatches(revs).map(batch => Object.keys(batch).length)).toEqual([
      100, 100, 50
    ])
  })

  it('keeps each purge within 1000 revisions, splitting a long list', () => {
    const revs = (n: number, tag: string): string[] =>
      Array.from({ length: n }, (_, i) => `${i + 1}-${tag}`)
    const batches = purgeBatches({
      a: revs(600, 'a'),
      b: revs(600, 'b'),
      c: revs(2500, 'c'),
      d: revs(1, 'd')
    })
    expect(
      batches.map(batch =>
        Object.entries(batch).map(([id, list]) => `${id}:${list.length}`)
      )
    ).toEqual([['a:600'], ['b:600'], ['c:1000'], ['c:1000'], ['c:500', 'd:1']])
    expect(purgeBatches({})).toEqual([])
  })

  it('inserts with new_edits false and reports rejected documents', async () => {
    const { calls, fetch } = scriptedFetch([
      { body: [{ id: 'a', rev: '1-a' }] },
      { body: [{ id: 'b', error: 'forbidden', reason: 'no' }] }
    ])
    const couch = makeCouchClient('http://127.0.0.1:5984', fetch)
    await couch.insertExact('db', [])
    await couch.insertExact('db', [{ _id: 'a', _rev: '1-a' }])
    expect(calls[0].body).toEqual({
      docs: [{ _id: 'a', _rev: '1-a' }],
      new_edits: false
    })
    await expect(
      couch.insertExact('db', [{ _id: 'b', _rev: '1-b' }])
    ).rejects.toThrow('1 documents not written, first b: forbidden')
  })

  it('pages through find with the bookmark', async () => {
    const page = Array.from({ length: 1000 }, (_, i) => ({ _id: `d${i}` }))
    const { calls, fetch } = scriptedFetch([
      { body: { docs: page, bookmark: 'next' } },
      { body: { docs: [{ _id: 'last' }], bookmark: 'end' } }
    ])
    const couch = makeCouchClient('http://127.0.0.1:5984', fetch)
    const docs = await couch.find('db', { a: 1 }, ['_id'])
    expect(docs).toHaveLength(1001)
    expect(calls[0].body).toEqual({
      selector: { a: 1 },
      fields: ['_id'],
      limit: 1000
    })
    expect(calls[1].body.bookmark).toBe('next')
  })

  it('puts and removes, and throws CouchError on failure', async () => {
    const { calls, fetch } = scriptedFetch([
      { body: { ok: true } },
      { body: { ok: true } },
      { status: 409, body: { error: 'conflict' } }
    ])
    const couch = makeCouchClient('http://127.0.0.1:5984', fetch)
    await couch.put('db', { _id: 'a', x: 1 })
    await couch.remove('db', 'a', '1-a')
    expect(calls.map(call => `${call.method} ${call.url}`)).toEqual([
      'PUT http://127.0.0.1:5984/db/a',
      'DELETE http://127.0.0.1:5984/db/a?rev=1-a'
    ])
    const error = await couch.get('db', 'a').catch((error: unknown) => error)
    expect(error).toBeInstanceOf(CouchError)
    expect((error as CouchError).status).toBe(409)
  })

  it('deletes a partition in bulk, a page at a time', async () => {
    const row = (i: number): object => ({
      id: `a+/b=:${i}`,
      value: { rev: '1-a' }
    })
    const page = Array.from({ length: 1000 }, (_, i) => row(i))
    const { calls, fetch } = scriptedFetch([
      { body: { rows: page } },
      { body: page.map(() => ({ ok: true })) },
      { body: { rows: [row(1000)] } },
      { body: [{ ok: true }] },
      { body: { rows: [] } }
    ])
    const couch = makeCouchClient('http://127.0.0.1:5984', fetch)
    expect(await couch.removePartition('log', 'a+/b=')).toBe(1001)
    const read =
      'GET http://127.0.0.1:5984/log/_partition/a%2B%2Fb%3D/_all_docs?limit=1000'
    const write = 'POST http://127.0.0.1:5984/log/_bulk_docs'
    expect(calls.map(call => `${call.method} ${call.url}`)).toEqual([
      read,
      write,
      read,
      write
    ])
    expect(calls[1].body.docs).toHaveLength(1000)
    expect(calls[3].body).toEqual({
      docs: [{ _id: 'a+/b=:1000', _rev: '1-a', _deleted: true }]
    })

    // One with no documents writes nothing:
    expect(await couch.removePartition('log', 'a+/b=')).toBe(0)
    expect(calls).toHaveLength(5)
  })

  it('reports documents of a partition that were not deleted, without ids', async () => {
    const { fetch } = scriptedFetch([
      { body: { rows: [{ id: 'a:1', value: { rev: '1-a' } }] } },
      { body: [{ id: 'a:1', error: 'conflict' }] }
    ])
    const couch = makeCouchClient('http://127.0.0.1:5984', fetch)
    await expect(couch.removePartition('log', 'a')).rejects.toThrow(
      /^CouchDB log: 1 documents not deleted: conflict$/
    )
  })

  it('lists the databases and brings a view up to date', async () => {
    const { calls, fetch } = scriptedFetch([
      { body: ['_users', 'login-accesses-2026'] },
      { body: { rows: [] } },
      { body: { rows: [] } }
    ])
    const couch = makeCouchClient('http://127.0.0.1:5984', fetch)
    expect(await couch.databases()).toEqual(['_users', 'login-accesses-2026'])
    await couch.updateView('login-accesses-2026', 'login-ip', 'ip', 'a+/b=')
    await couch.updateView('login-accesses-2026', 'global-ip', 'ip')
    expect(calls.map(call => `${call.method} ${call.url}`)).toEqual([
      'GET http://127.0.0.1:5984/_all_dbs',
      'GET http://127.0.0.1:5984/login-accesses-2026/_partition/a%2B%2Fb%3D/_design/login-ip/_view/ip?limit=1&update=true',
      'GET http://127.0.0.1:5984/login-accesses-2026/_design/global-ip/_view/ip?limit=1&update=true'
    ])
  })
})
