import { describe, expect, it } from '@jest/globals'
import fs from 'fs'
import path from 'path'

/**
 * patches/edge-currency-accountbased+4.103.0.patch corrects the USDS
 * (0xdC035D45...) denomination. The contract reports 18 decimals, but the
 * package ships a 6-decimal multiplier, which shows balances 1e12 too large.
 * These checks fail if the patch stops applying to either copy.
 */
const packageDir = path.join(
  __dirname,
  '../../node_modules/edge-currency-accountbased'
)
const USDS_MULTIPLIER = '1000000000000000000'

const readPackageFile = (file: string): string =>
  fs.readFileSync(path.join(packageDir, file), 'utf8')

describe('edge-currency-accountbased USDS patch', () => {
  it('uses 18 decimals in the plugin bundle the app loads', () => {
    const bundle = readPackageFile(
      'android/src/main/assets/edge-currency-accountbased/edge-currency-accountbased.js'
    )
    const match =
      /dc035d45d973e3ec169d2276ddab16f1e407384f:\{currencyCode:"USDS",[^}]*multiplier:"(\d+)"/.exec(
        bundle
      )
    expect(match?.[1]).toBe(USDS_MULTIPLIER)
  })

  it('uses 18 decimals in the node library', () => {
    const info = readPackageFile('lib/ethereum/info/ethereumInfo.js')
    const match =
      /dc035d45d973e3ec169d2276ddab16f1e407384f: \{\s*currencyCode: 'USDS',[^}]*multiplier: '(\d+)'/.exec(
        info
      )
    expect(match?.[1]).toBe(USDS_MULTIPLIER)
  })
})
