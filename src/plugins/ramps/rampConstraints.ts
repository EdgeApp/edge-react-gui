import { drupe } from '@edge.app/drupe'

import { infoServerData } from '../../util/network'
import { removeIsoPrefix } from '../../util/utils'
import type {
  FiatPaymentType,
  FiatPluginRegionCode
} from '../gui/fiatPluginTypes'
import type { CryptoAsset } from './rampPluginTypes'

export interface RampConstraintParams {
  rampPluginId: string
  cryptoAsset: CryptoAsset
  fiatCurrencyCode: string
  direction: 'buy' | 'sell'
  regionCode: FiatPluginRegionCode
  paymentType: FiatPaymentType
}

/**
 * Domestic payment schemes and the countries they work in. iDEAL, the Dutch
 * scheme, is left out on purpose: this table gates every ramp plugin, other
 * providers' iDEAL stays ungated, and Paybis gates its own iDEAL in its
 * block below.
 */
const DOMESTIC_SCHEME_COUNTRIES: Partial<Record<FiatPaymentType, string[]>> = {
  bancomatpay: ['IT'],
  bancontact: ['BE'],
  belfius: ['BE'],
  blik: ['PL'],
  eps: ['AT'],
  mbway: ['PT'],
  multibanco: ['PT'],
  swish: ['SE']
}

/**
 * The countries Paybis offers Klarna in, by fiat currency code.
 */
const PAYBIS_KLARNA_COUNTRIES: Record<string, string[] | undefined> = {
  EUR: ['AT', 'BE', 'DE', 'ES', 'FI', 'NL'],
  SEK: ['SE']
}

/**
 * The 27 member states of the European Union.
 */
const EU_COUNTRIES = `
  AT, BE, BG, CY, CZ, DE, DK, EE, ES, FI, FR, GR, HR, HU,
  IE, IT, LT, LU, LV, MT, NL, PL, PT, RO, SE, SI, SK`
  .replace(/\s/g, '')
  .split(',')

/**
 * The European Economic Area: the EU, Iceland, Liechtenstein and Norway.
 */
const EEA_COUNTRIES = [...EU_COUNTRIES, 'IS', 'LI', 'NO']

/**
 * The countries Paybis offers PayPal in: the EEA except Croatia, Hungary
 * and Iceland, and the US. Paybis lists the UK as temporarily unavailable,
 * and blocks GB anyway.
 */
const PAYBIS_PAYPAL_COUNTRIES = [
  ...EEA_COUNTRIES.filter(country => !['HR', 'HU', 'IS'].includes(country)),
  'US'
]

/**
 * The US states where Paybis offers no PayPal. Paybis also leaves out
 * Puerto Rico, which Edge's region list holds as a country of its own.
 */
const PAYBIS_PAYPAL_EXCLUDED_US_STATES = `
  AK, AL, AR, LA, MN, ND, NM, NV, NY, VT, WA`
  .replace(/\s/g, '')
  .split(',')

/**
 * The payment types Paybis sells pay out to outside the US. In the US,
 * Paybis sells pay out to a debit or credit card only.
 */
const PAYBIS_NON_US_PAYOUT_TYPES: FiatPaymentType[] = [
  'neteller',
  'sepa',
  'skrill',
  'wire'
]

/**
 * yield true // enabled
 * yield false // disabled
 */
export function validateRampConstraintParams(
  params: RampConstraintParams
): boolean {
  try {
    const rampQuoteFilter = infoServerData.rollup?.rampQuoteFilter
    const isRemotePassing =
      rampQuoteFilter == null ? true : drupe(rampQuoteFilter)(params)

    if (!isRemotePassing) {
      return false
    }
  } catch (error) {
    console.error('Error validating ramp constraint params: ', String(error))
  }

  for (const constraint of constraintGenerator(params)) {
    if (!constraint) {
      return false
    }
  }
  return true
}

export function* constraintGenerator(
  params: RampConstraintParams
): Generator<boolean, void> {
  // Restrict ACH to only US
  if (params.paymentType === 'ach') {
    yield params.regionCode.countryCode === 'US'
  }

  // Venmo payment method is only supported in the USA
  if (params.paymentType === 'venmo') {
    yield params.regionCode.countryCode === 'US'
  }

  // Cash App Pay is only supported in the USA
  if (params.paymentType === 'cashapp') {
    yield params.regionCode.countryCode === 'US'
  }

  // Constrain Revolut to the supported regions
  if (params.paymentType === 'revolut') {
    const forCountries = `
      AU, BR, AT, BE, BG, CY, CZ, DE, DK, EE, ES, FI,
      FR, GR, HR, HU, IE, IS, IT, LI, LT, LU, LV,
      MT, NL, NO, PL, PT, RO, SE, SI, SK, JP, NZ,
      SG, CH, GB, IO, IM, JE, GG, GF, GP, YT,
      MQ, RE, MF `
      .replace(/\s/g, '')
      .split(',')

    yield forCountries.includes(params.regionCode.countryCode)
  }

  // Paybis gates its own PayPal in its block below
  if (params.paymentType === 'paypal' && params.rampPluginId !== 'paybis') {
    const forCountries = `
      AE, AR, AT, AU, BE, BR, CA, CH, CL, CO,
      CZ, DE, DK, EG, ES, FI, FR, GH, GR, HK,
      HU, IE, IN, IT, JP, KE, KR, MX, MY,
      NG, NL, NO, NZ, PE, PH, PL, PT, RU, SA,
      SE, SG, TH, TR, TZ, US, VN, ZA`
      .replace(/\s/g, '')
      .split(',')

    yield forCountries.includes(params.regionCode.countryCode)
  }

  // Domestic payment schemes work only in their home countries
  const schemeCountries = DOMESTIC_SCHEME_COUNTRIES[params.paymentType]
  if (schemeCountries != null) {
    yield schemeCountries.includes(params.regionCode.countryCode)
  }

  //
  // Paybis
  //

  if (params.rampPluginId === 'paybis') {
    const { countryCode, stateProvinceCode } = params.regionCode

    // Paybis is not supported in the UK (Great Britain)
    yield countryCode !== 'GB'

    // Paybis sells (off-ramp) pay out to a debit/credit card in the US
    // only, and to the non-US payout types outside the US only. Any other
    // sell is blocked.
    if (params.direction === 'sell') {
      yield params.paymentType === 'credit'
        ? countryCode === 'US'
        : countryCode !== 'US' &&
          PAYBIS_NON_US_PAYOUT_TYPES.includes(params.paymentType)
    }

    // Paybis offers iDEAL in the Netherlands only
    if (params.paymentType === 'ideal') {
      yield countryCode === 'NL'
    }

    // Paybis offers Klarna with EUR and SEK only, each in its own countries.
    // The fiat code may come with or without its iso: prefix, as the Paybis
    // plugin accepts both.
    if (params.paymentType === 'klarna') {
      const fiatCurrencyCode = removeIsoPrefix(params.fiatCurrencyCode)
      const forCountries = PAYBIS_KLARNA_COUNTRIES[fiatCurrencyCode] ?? []
      yield forCountries.includes(countryCode)
    }

    // Paybis offers PayPal in its PayPal countries, and in the US outside
    // the states it excludes. The state is checked only when the region
    // has one, as the Paybis plugin checks its own excluded states.
    if (params.paymentType === 'paypal') {
      yield PAYBIS_PAYPAL_COUNTRIES.includes(countryCode)
      if (countryCode === 'US' && stateProvinceCode != null) {
        yield !PAYBIS_PAYPAL_EXCLUDED_US_STATES.includes(stateProvinceCode)
      }
    }

    // Paybis offers SEPA bank transfers in the EU only
    if (params.paymentType === 'sepa') {
      yield EU_COUNTRIES.includes(countryCode)
    }

    // Neteller does not operate in the US. Skrill and SWIFT buys need no
    // gate, as Paybis offers them worldwide.
    if (params.paymentType === 'neteller') {
      yield countryCode !== 'US'
    }
  }

  //
  // Banxa
  //

  // Disable Banxa ACH pending bank registration issue resolution
  if (params.rampPluginId === 'banxa') {
    yield params.paymentType !== 'ach'
  }

  //
  // Infinite
  //

  if (params.rampPluginId === 'infinite') {
    yield true
  }
}
