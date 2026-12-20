// The `mason` binary: the one the `@edge.app/mason` devDependency bundles,
// never PATH's. The runner runs it for `mason ssh`, `mason scp` and
// `mason ssh-config`, and the library runs it to pack each file it uploads
// and to write each lease it records. masonClient.ts resolves it before the
// first connect, so every command that reaches a device blocks without it.
//
//   1. MASON_CLI_BIN when set: a whole bundle's bin/mason, with its drivers/
//      beside bin/ (a lone binary is refused);
//   2. else the package's bin/mason-<os>-<arch>, with the package's drivers/
//      beside its bin/. The package bundles darwin-arm64 and linux-x64; on
//      any other platform MASON_CLI_BIN is needed.
//
// The package's own `binaryPath()` falls back to `mason` on PATH, which may be
// any version, so the runner resolves the bundled binary itself, from the
// package this checkout installed.

import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

import { BUNDLED_TARGETS, PACKAGE_NAME } from '@edge.app/mason'

import { Blocked } from './errors'

/** The `drivers/` beside the `bin/` a binary sits in, where the CLI finds them. */
export const driversOf = (bin: string): string =>
  resolve(dirname(bin), '..', 'drivers')

/** The directory of the installed `@edge.app/mason`, or undefined when it is not installed. */
export function masonPackageDir(): string | undefined {
  try {
    return dirname(require.resolve(`${PACKAGE_NAME}/package.json`))
  } catch {
    return undefined
  }
}

export interface MasonCliOptions {
  env?: NodeJS.ProcessEnv
  os?: string
  arch?: string
  /** Where `@edge.app/mason` is installed (the checkout's, by default). */
  packageDir?: string
}

/** Resolves the `mason` binary: MASON_CLI_BIN, else the one `@edge.app/mason` bundles. */
export async function masonCliBin(
  options: MasonCliOptions = {}
): Promise<string> {
  const env = options.env ?? process.env
  const given = env.MASON_CLI_BIN
  if (given != null && given !== '') {
    if (!existsSync(given))
      throw new Blocked(`MASON_CLI_BIN names ${given}, which is no file`)
    if (!existsSync(driversOf(given)))
      throw new Blocked(
        `MASON_CLI_BIN names ${given}, which has no drivers/ beside its bin/ (${driversOf(
          given
        )}): give a whole mason bundle's bin/mason`
      )
    return given
  }
  const platform = `${options.os ?? process.platform}-${
    options.arch ?? process.arch
  }`
  if (!(BUNDLED_TARGETS as readonly string[]).includes(platform))
    throw new Blocked(
      `${PACKAGE_NAME} bundles mason for ${BUNDLED_TARGETS.join(
        ' and '
      )}, not ${platform}: set MASON_CLI_BIN to a whole mason bundle's bin/mason`
    )
  const dir = options.packageDir ?? masonPackageDir()
  if (dir == null)
    throw new Blocked(
      `${PACKAGE_NAME} is not installed: run npm ci in this checkout`
    )
  const bin = join(dir, 'bin', `mason-${platform}`)
  if (!existsSync(bin) || !existsSync(driversOf(bin)))
    throw new Blocked(
      `${dir} holds no bin/mason-${platform} with drivers/ beside its bin/: run npm ci in this checkout`
    )
  return bin
}
