// What the fake S3 servers of the tests share: the signature that a request must
// have, and the pages of a listing.

import { createHash, createHmac } from 'node:crypto'

/** The most names of one page, as S3 has it. */
export const PAGE = 1000

const escapeXml = (text: string): string =>
  text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/\r/g, '&#xD;')

/** A page's token has each character that a query must encode. */
export const tokenOf = (start: number): string => `+/${start}/+==`

/** Encodes as Signature Version 4 says: all but these bytes, in capitals. */
const uriEncode = (text: string): string =>
  [...Buffer.from(text)]
    .map(byte => {
      const char = String.fromCharCode(byte)
      return /[A-Za-z0-9._~-]/.test(char)
        ? char
        : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`
    })
    .join('')

/**
 * The signature that a request must have, worked out from the standard and with
 * none of the client's code: a server encodes the path and the query anew from
 * what they say, however the client wrote them.
 */
export function standardSignature(options: {
  method: string
  url: URL
  body: string | Buffer
  secret: string
  region: string
  headers: Record<string, string>
  signedNames: string
}): string {
  const { method, url, body, secret, region, headers, signedNames } = options
  const date = headers['x-amz-date'] ?? ''
  const sha = (data: string | Buffer): string =>
    createHash('sha256').update(data).digest('hex')
  const mac = (key: string | Buffer, data: string): Buffer =>
    createHmac('sha256', key).update(data).digest()
  const query = url.search
    .slice(1)
    .split('&')
    .filter(pair => pair !== '')
    .map(pair => {
      const [name, value = ''] = pair.split('=').map(decodeURIComponent)
      return `${uriEncode(name)}=${uriEncode(value)}`
    })
    .sort((a, b) => (a < b ? -1 : 1))
  const canonical = [
    method,
    url.pathname.split('/').map(decodeURIComponent).map(uriEncode).join('/'),
    query.join('&'),
    ...signedNames
      .split(';')
      .map(name => `${name}:${name === 'host' ? url.host : headers[name]}`),
    '',
    signedNames,
    sha(body)
  ].join('\n')
  const day = date.slice(0, 8)
  const scope = `${day}/${region}/s3/aws4_request`
  const key = ['s3', 'aws4_request'].reduce<Buffer>(
    mac,
    mac(mac(`AWS4${secret}`, day), region)
  )
  const text = ['AWS4-HMAC-SHA256', date, scope, sha(canonical)].join('\n')
  return mac(key, text).toString('hex')
}

/**
 * The page of a bucket's names that a listing's query asks for, and its number
 * from 0; or nothing for a token that no page gave.
 */
export function listingOf(
  names: string[],
  query: URLSearchParams
): { number: number; xml: string } | undefined {
  const prefix = query.get('prefix') ?? ''
  const keys = names.filter(name => name.startsWith(prefix)).sort()
  const token = query.get('continuation-token')
  const start = token == null ? 0 : Number(token.split('/')[1])
  if (token != null && token !== tokenOf(start)) return undefined
  const end = start + PAGE
  const more = end < keys.length
  return {
    number: start / PAGE,
    xml: [
      `<ListBucketResult><IsTruncated>${String(more)}</IsTruncated>`,
      ...keys
        .slice(start, end)
        .map(name => `<Contents><Key>${escapeXml(name)}</Key></Contents>`),
      ...(more
        ? [`<NextContinuationToken>${tokenOf(end)}</NextContinuationToken>`]
        : []),
      '</ListBucketResult>'
    ].join('')
  }
}
