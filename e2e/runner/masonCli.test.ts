import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { BUNDLED_TARGETS } from '@edge.app/mason'

import { driversOf, masonCliBin, masonPackageDir } from './masonCli'

const scratch = (): string => mkdtempSync(join(tmpdir(), 'edge-e2e-masoncli-'))

/** A bundle's bin/<name>, with drivers/ beside bin/ unless told otherwise. */
function binIn(root: string, name: string, drivers = true): string {
  mkdirSync(join(root, 'bin'), { recursive: true })
  if (drivers) mkdirSync(join(root, 'drivers'), { recursive: true })
  const bin = join(root, 'bin', name)
  writeFileSync(bin, '#!/bin/sh\necho mason\n', { mode: 0o755 })
  return bin
}

describe('masonCliBin', () => {
  it('uses MASON_CLI_BIN when its drivers/ sit beside its bin/', async () => {
    const bin = binIn(scratch(), 'mason')
    assert.equal(
      await masonCliBin({
        env: { MASON_CLI_BIN: bin },
        os: 'freebsd',
        arch: 'riscv64',
        packageDir: join(scratch(), 'none')
      }),
      bin
    )
    assert.equal(driversOf(bin), join(bin, '..', '..', 'drivers'))
  })

  it('refuses MASON_CLI_BIN without drivers/ beside it, or missing', async () => {
    const lone = binIn(scratch(), 'mason', false)
    await assert.rejects(masonCliBin({ env: { MASON_CLI_BIN: lone } }), {
      name: 'Blocked',
      message: /has no drivers\/ beside its bin\//
    })
    await assert.rejects(
      masonCliBin({ env: { MASON_CLI_BIN: join(scratch(), 'none') } }),
      { name: 'Blocked', message: /which is no file/ }
    )
  })

  it("takes the package's binary for the platform, never PATH's", async () => {
    const pkg = scratch()
    const bin = binIn(pkg, 'mason-linux-x64')
    const path = scratch()
    binIn(path, 'mason')
    assert.equal(
      await masonCliBin({
        env: { MASON_CLI_BIN: '', PATH: join(path, 'bin') },
        os: 'linux',
        arch: 'x64',
        packageDir: pkg
      }),
      bin
    )
  })

  it('refuses a platform the package bundles no binary for', async () => {
    await assert.rejects(
      masonCliBin({
        env: {},
        os: 'darwin',
        arch: 'x64',
        packageDir: scratch()
      }),
      {
        name: 'Blocked',
        message:
          /bundles mason for darwin-arm64 and linux-x64, not darwin-x64: set MASON_CLI_BIN/
      }
    )
  })

  it('refuses a package with no whole binary, or none installed', async () => {
    const pkg = scratch()
    binIn(pkg, 'mason-linux-x64', false)
    await assert.rejects(
      masonCliBin({ env: {}, os: 'linux', arch: 'x64', packageDir: pkg }),
      {
        name: 'Blocked',
        message: /holds no bin\/mason-linux-x64 with drivers\/ beside its bin\//
      }
    )
    await assert.rejects(
      masonCliBin({ env: {}, os: 'linux', arch: 'x64', packageDir: scratch() }),
      { name: 'Blocked', message: /holds no bin\/mason-linux-x64/ }
    )
  })

  it("finds this checkout's installed package and its binary", async () => {
    const dir = masonPackageDir()
    assert.ok(dir != null && existsSync(join(dir, 'package.json')))
    assert.deepEqual([...BUNDLED_TARGETS], ['darwin-arm64', 'linux-x64'])
    const platform = `${process.platform}-${process.arch}`
    if (!(BUNDLED_TARGETS as readonly string[]).includes(platform)) return
    assert.equal(
      await masonCliBin({ env: {} }),
      join(dir, 'bin', `mason-${platform}`)
    )
  })
})
