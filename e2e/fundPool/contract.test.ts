// The routes the client calls and the ones the fake answers, held to the
// engine's own committed reference, with every field the client really sends.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'

import { ENGINE_ROUTES, type RouteName } from './engineClient'
import { EACH_ROUTE } from './test/eachRoute'
import { FAKE_ROUTES } from './test/fakeEngine'
import { Pool } from './test/helpers'

const reference = JSON.parse(
  readFileSync(join(__dirname, '../../docs/api/dist/openapi.json'), 'utf8')
)

const NAMES = Object.keys(ENGINE_ROUTES) as RouteName[]

const operationOf = (method: string, path: string): any =>
  reference.paths[path]?.[method.toLowerCase()]

/** The fields of a value that a schema does not declare. */
function undeclared(value: unknown, schema: any, at: string): string[] {
  if (schema?.$ref != null) {
    const name = String(schema.$ref).split('/').pop() ?? ''
    return undeclared(value, reference.components.schemas[name], at)
  }
  if (Array.isArray(value)) {
    return value.flatMap(item => undeclared(item, schema?.items, `${at}[]`))
  }
  if (value == null || typeof value !== 'object') return []
  return Object.entries(value).flatMap(([name, field]) => {
    const own = schema?.properties?.[name]
    const any = schema?.additionalProperties
    const declared = own ?? (typeof any === 'object' ? any : undefined)
    return declared == null
      ? [`${at}.${name}`]
      : undeclared(field, declared, `${at}.${name}`)
  })
}

describe('the engine’s reference', () => {
  let pool: Pool
  before(async () => {
    pool = await Pool.open(undefined, ['base'])
    pool.addWallet('base', 'spend', BigInt(1e6))
    pool.fake.pollAll()
  })
  after(async () => {
    await pool.close()
  })

  it('has every route of the client’s and of the fake’s', () => {
    assert.deepEqual(Object.keys(FAKE_ROUTES).sort(), [...NAMES].sort())
    for (const name of NAMES) {
      const { method, path } = ENGINE_ROUTES[name]
      assert.equal(FAKE_ROUTES[name], `${method} ${path}`)
      assert.ok(operationOf(method, path) != null, `${method} ${path}`)
    }
    // The two that would do it all at once, or show every key:
    for (const { path } of Object.values(ENGINE_ROUTES)) {
      assert.doesNotMatch(path, /all-keys|\/spend$|login/)
    }
  })

  it('declares every field that the client sends', async () => {
    for (const name of NAMES) {
      const { calls } = pool.fake
      calls.length = 0
      // A handle or a key that the fake does not have is sent all the same:
      await pool.clock.run(EACH_ROUTE[name](pool.engine).catch(() => {}))
      assert.equal(calls.length, 1, name)
      const [{ route, query, body }] = calls
      assert.equal(route, name)

      const { method, path } = ENGINE_ROUTES[name]
      const { parameters = [], requestBody } = operationOf(method, path)
      const known: string[] = parameters
        .filter((parameter: any) => parameter.in === 'query')
        .map((parameter: any) => parameter.name)
      for (const field of Object.keys(query)) {
        assert.ok(known.includes(field), `${name} takes no ${field}`)
      }
      const schema = requestBody?.content['application/json'].schema
      assert.deepEqual(undeclared(body, schema, name), [])
      for (const field of schema?.required ?? []) {
        assert.ok(body[field] != null, `${name} needs ${field}`)
      }
    }
  })

  it('finds a field that is not declared', () => {
    const { requestBody } = operationOf('POST', ENGINE_ROUTES.makeSpend.path)
    const { schema } = requestBody.content['application/json']
    assert.deepEqual(
      undeclared(
        { walletId: 'a', spendInfo: { spendTargets: [{ address: 'b' }] } },
        schema,
        'body'
      ),
      ['body.spendInfo.spendTargets[].address']
    )
  })
})
