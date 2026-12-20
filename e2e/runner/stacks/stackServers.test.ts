import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  checkDatabases,
  nodeOf,
  pinnedServers,
  SERVER_NAMES,
  serverOfModule
} from './stackServers'

const SHA = /^[0-9a-f]{40}$/

function customJson(): any {
  const spec = (module: string, port: number, databases: string[]): object => ({
    module,
    commit: 'a'.repeat(40),
    port,
    install: 'npm ci',
    build: 'npm run build',
    main: 'lib/index.js',
    databases
  })
  return {
    login: spec('edge-login-server', 8010, ['login-*']),
    sync: spec('edge-sync-server', 8020, ['sync_store']),
    info: spec('edge-info-server', 8030, ['info_data']),
    change: spec('edge-change-server', 8040, []),
    rates: spec('edge-rates-server', 8050, ['rates_settings', 'rates_data']),
    push: {
      ...spec('edge-push-server', 8060, ['push-*', 'db_api_keys']),
      daemons: [{ name: 'publish', main: 'lib/daemons/publishDaemon.js' }]
    },
    referral: spec('edge-referral-server', 8070, ['referral_*']),
    logs: spec('edge-logs-server', 8080, ['logs_records', 'logs_login'])
  }
}

describe('servers', () => {
  it('reads servers.json', () => {
    const servers = pinnedServers()
    const eight = [
      'login',
      'sync',
      'info',
      'change',
      'rates',
      'push',
      'referral',
      'logs'
    ]
    assert.deepEqual(SERVER_NAMES, eight)
    assert.deepEqual(Object.keys(servers), eight)
    for (const name of SERVER_NAMES)
      assert.match(servers[name].commit, SHA, name)
    assert.deepEqual(
      SERVER_NAMES.map(name => servers[name].port),
      [8010, 8020, 8030, 8040, 8050, 8060, 8070, 8080]
    )
    assert.equal(servers.login.module, 'edge-login-server')
    assert.equal(servers.sync.module, 'edge-sync-server')
    assert.equal(servers.info.module, 'edge-info-server')
    assert.equal(servers.change.module, 'edge-change-server')
    assert.equal(servers.change.main, 'lib/index.js')
    assert.deepEqual(servers.change.databases, [])
    assert.match(servers.change.build, /yarn@1 build$/)
    assert.match(servers.sync.install, /yarn@1/)
    assert.match(servers.sync.build, /yarn@1 build\.lib$/)
    for (const name of ['login', 'info'] as const) {
      assert.equal(servers[name].install, 'npm ci --ignore-scripts')
      assert.equal(servers[name].build, 'npm run build')
    }
  })

  it('reads the rates, push and referral servers, with pre, daemons and after', () => {
    const servers = pinnedServers()
    assert.equal(servers.rates.module, 'edge-rates-server')
    assert.equal(servers.rates.main, 'lib/v3/index.js')
    assert.equal(servers.rates.pre, 'lib/v3/setupDatabases.js')
    assert.match(
      servers.rates.build,
      /yarn@1 build\.lib && cp \.\/src\/utils\/currencyCodeMaps\.json \.\/lib\/utils\/currencyCodeMaps\.json$/
    )
    assert.deepEqual(servers.rates.databases, ['rates_settings', 'rates_data'])
    assert.equal(servers.push.module, 'edge-push-server')
    assert.equal(servers.push.main, 'lib/server/index.js')
    assert.equal(servers.push.pre, 'lib/cli/cli.js --version')
    assert.deepEqual(servers.push.after, ['rabbitmq-server.service'])
    assert.deepEqual(servers.push.daemons, [
      { name: 'publish', main: 'lib/daemons/publishDaemon.js' },
      { name: 'price-level', main: 'lib/daemons/priceLevelDaemon.js' },
      { name: 'price-change', main: 'lib/daemons/priceChangeDaemon.js' }
    ])
    assert.equal(servers.referral.module, 'edge-referral-server')
    assert.equal(
      servers.referral.commit,
      'b8f8a81317cc4369dcbda0b2a9dee804ed37c147'
    )
    assert.equal(servers.referral.main, 'lib/server/indexReferral.js')
    assert.equal(servers.referral.pre, 'lib/server/dbInit.js')
    assert.match(servers.referral.build, /yarn@1 build\.server$/)
    for (const name of ['rates', 'push', 'referral'] as const)
      assert.match(
        servers[name].install,
        /yarn@1 install --frozen-lockfile --ignore-scripts$/
      )
  })

  it('reads the logs server: master at 07d947c2, its database setup as pre', () => {
    const { logs } = pinnedServers()
    assert.equal(logs.module, 'edge-logs-server')
    assert.equal(logs.commit, '07d947c257b13f56baece01d9646449351dc8421')
    assert.equal(logs.main, 'lib/indexApi.js')
    assert.equal(logs.pre, 'lib/bin/setupDatabases.js')
    assert.match(
      logs.install,
      /yarn@1 install --frozen-lockfile --ignore-scripts$/
    )
    assert.match(logs.build, /yarn@1 build\.lib$/)
    // The two databases its src/bin/setupDatabases.ts creates:
    assert.deepEqual(logs.databases, ['logs_records', 'logs_login'])
    assert.equal(logs.daemons, undefined)
  })

  it('refuses a badly named daemon and a duplicate one', () => {
    for (const name of ['Publish', 'publish_1', '', 'a b']) {
      const json = customJson()
      json.push.daemons = [{ name, main: 'lib/x.js' }]
      assert.throws(() => pinnedServers(json), {
        message: `servers.json: push's daemon ${name} must be named [a-z-]+`
      })
    }
    const missing = customJson()
    missing.push.daemons = [{ main: 'lib/x.js' }]
    assert.throws(() => pinnedServers(missing), {
      message: "servers.json: push's daemon undefined must be named [a-z-]+"
    })
    const twice = customJson()
    twice.push.daemons = [
      { name: 'publish', main: 'lib/a.js' },
      { name: 'publish', main: 'lib/b.js' }
    ]
    assert.throws(() => pinnedServers(twice), {
      message: 'servers.json: push names the daemon publish twice'
    })
    // The same name in two servers is two units, edge-e2e-push-x and edge-e2e-rates-x:
    const apart = customJson()
    apart.rates.daemons = [{ name: 'publish', main: 'lib/a.js' }]
    assert.deepEqual(
      pinnedServers(apart).rates.daemons?.map(daemon => daemon.name),
      ['publish']
    )
  })

  it("passes referral_* against the others' databases, and refuses push-* against a push-x", () => {
    checkDatabases(pinnedServers())
    const json = customJson()
    json.referral.databases = ['referral_*', 'push-x']
    assert.throws(
      () => pinnedServers(json),
      /push and referral both declare the CouchDB database push-\* \/ push-x/
    )
  })

  it('accepts a custom json', () => {
    assert.equal(pinnedServers(customJson()).login.port, 8010)
  })

  it('throws on a missing server', () => {
    const json = customJson()
    delete json.info
    assert.throws(() => pinnedServers(json), {
      message: 'servers.json has no info server'
    })
  })

  it('throws on a short sha', () => {
    const json = customJson()
    json.sync.commit = 'abcdef12'
    assert.throws(() => pinnedServers(json), {
      message: "servers.json: sync's commit must be a full sha"
    })
  })

  it('checks databases from pinnedServers', () => {
    const json = customJson()
    json.info.databases = ['login-extra']
    assert.throws(
      () => pinnedServers(json),
      /login and info both declare the CouchDB database login-\* \/ login-extra/
    )
  })

  it('refuses duplicate and overlapping databases', () => {
    assert.throws(
      () => {
        checkDatabases({ a: { databases: ['x'] }, b: { databases: ['x'] } })
      },
      {
        message: 'a and b both declare the CouchDB database x'
      }
    )
    assert.throws(
      () => {
        checkDatabases({
          a: { databases: ['login-*'] },
          b: { databases: ['login-x'] }
        })
      },
      {
        message: 'a and b both declare the CouchDB database login-* / login-x'
      }
    )
    assert.throws(() => {
      checkDatabases({
        a: { databases: ['login-x'] },
        b: { databases: ['login-*'] }
      })
    }, /login-x \/ login-\*/)
    assert.throws(() => {
      checkDatabases({
        a: { databases: ['log*'] },
        b: { databases: ['login-*'] }
      })
    }, /log\* \/ login-\*/)
    assert.throws(() => {
      checkDatabases({
        a: { databases: ['login-*'] },
        b: { databases: ['log*'] }
      })
    }, /login-\* \/ log\*/)
  })

  it('allows distinct databases', () => {
    checkDatabases({
      a: { databases: ['login-*', 'x'] },
      b: { databases: ['logout', 'y'] },
      c: { databases: ['sync*'] }
    })
    checkDatabases({ a: { databases: ['a*'] }, b: { databases: ['b*'] } })
    checkDatabases({})
  })

  it('maps modules to servers', () => {
    const servers = pinnedServers()
    assert.equal(serverOfModule(servers, 'edge-login-server'), 'login')
    assert.equal(serverOfModule(servers, 'edge-sync-server'), 'sync')
    assert.equal(serverOfModule(servers, 'edge-info-server'), 'info')
    assert.equal(serverOfModule(servers, 'edge-change-server'), 'change')
    assert.equal(serverOfModule(servers, 'edge-rates-server'), 'rates')
    assert.equal(serverOfModule(servers, 'edge-push-server'), 'push')
    assert.equal(serverOfModule(servers, 'edge-referral-server'), 'referral')
    assert.equal(serverOfModule(servers, 'edge-logs-server'), 'logs')
    assert.equal(serverOfModule(servers, 'edge-core-js'), undefined)
  })

  it('defaults Node to 24', () => {
    const servers = pinnedServers()
    assert.equal(nodeOf(servers.login), '24')
    assert.equal(nodeOf({ ...servers.login, node: '20' }), '20')
  })
})
