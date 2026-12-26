/** BIP39's public test phrase of 24 words, which no wallet of ours uses. */
export const TEST_SEED = `${'abandon '.repeat(23)}art`

/**
 * The test phrase's first addresses, by the Python library bip_utils
 * 2.14.1, which shares no code with this one or with Edge's plugins.
 */
export const BY_BIP_UTILS: Record<string, string> = {
  'wallet:bitcoin': '1KBdbBJRVYffWHWWZ1moECfdVBSEnDpLHi',
  'wallet:litecoin': 'LUmq6tzbxhCQe8NwdkkRuR7emEbQGyYVBA',
  'wallet:digibyte': 'DLtLsPWYFfNnGArJ7TU1qzx7S6Up6MH5UP',
  'wallet:bitcoincash':
    'bitcoincash:qzlpu4vqftmmufrt2zvh8v2l8kskjuwllcmx6mydzm',
  'wallet:dogecoin': 'DL1DoPj4HvpnRT9n3YfCkhHXe5287wMyWD',
  'wallet:dash': 'Xn4QfejpcWVkijM1EbPmDaFTLrnAixXUcC',
  'wallet:pivx': 'DAd4XDipqB6N6Q3ybPrGp2yu19ESCtJN7X',
  'wallet:ethereum': '0xF278cF59F82eDcf871d630F28EcC8056f25C1cdb',
  'wallet:ethereumclassic': '0x6758B8ABB06e1a034cE15Cb3827C829705CcAEE1',
  'wallet:ripple': 'rKxpJQ6hLWYbo7p1oo7WHjrcrRFv1TUQeC',
  'wallet:osmosis': 'osmo1r5v5srda7xfth3hn2s26txvrcrntldjuns5tpd'
}

/** Its first Dogecoin account's extended public key, by the same library. */
export const XPUB_BY_BIP_UTILS =
  'dgub8s1HuzwkQzdWhMviUGgx4wqfuY8PXHsnTjW8T8ANYhonFDBukZsMSdvaatqRtY1pajQ9q3SaMYrgZPbVnvwLX7DvvaGPnb91E5FJfNbCmj3'
