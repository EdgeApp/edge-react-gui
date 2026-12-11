// Internal local QA adapter only. No signer, production service or embedded token.
import { getBundleId } from 'react-native-device-info'
import RNFS from 'react-native-fs'
import { base64url } from 'rfc4648'

import { CONFIG } from '../config'
import { makeUuid } from './rnUtils'

export const QA_DIR = 'edge-chat-qa-install-v1'
const uuid4 =
  '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}'
const qaId = new RegExp('^edge-qa-install-' + uuid4 + '$')
const maxBytes = 8192
const maxLifeSeconds = 30 * 60

export interface QaMessengerIdentity {
  mode: 'boot' | 'manual'
  token: string
  expires: number
}

function object(value: unknown): Record<string, unknown> {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Not an object')
  }
  return value as Record<string, unknown>
}

function segment(raw: string): Record<string, unknown> {
  // QA identifiers and registered claims are ASCII; keep malformed data out.
  return object(
    JSON.parse(String.fromCharCode(...base64url.parse(raw, { loose: true })))
  )
}

/** This is input validation, not signature verification. Intercom verifies the signature. */
export function parseQaFixture(
  raw: string,
  installId: string,
  now: number
): QaMessengerIdentity | undefined {
  try {
    if (!qaId.test(installId) || raw.length > maxBytes) return
    const { mode, token } = object(JSON.parse(raw))
    if (mode !== 'boot' && mode !== 'manual') return
    if (
      typeof token !== 'string' ||
      !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(token)
    )
      return
    const [header, payload] = token.split('.')
    if (segment(header).alg !== 'HS256') return
    const claims = segment(payload)
    const { user_id: id, iat, exp } = claims
    if (
      Object.keys(claims).some(key => !['user_id', 'iat', 'exp'].includes(key))
    )
      return
    if (id !== installId || typeof iat !== 'number' || typeof exp !== 'number')
      return
    if (!Number.isSafeInteger(iat) || !Number.isSafeInteger(exp)) return
    if (
      iat > now + 30 ||
      exp <= now ||
      exp <= iat ||
      exp - iat > maxLifeSeconds
    )
      return
    return { mode, token, expires: exp }
  } catch {
    return undefined
  }
}

let idPromise: Promise<string> | undefined

async function getInstallId(): Promise<string> {
  const dir = RNFS.DocumentDirectoryPath + '/' + QA_DIR
  const path = dir + '/id'
  await RNFS.mkdir(dir, { NSURLIsExcludedFromBackupKey: true })
  if (await RNFS.exists(path)) {
    const id = (await RNFS.readFile(path, 'utf8')).trim()
    if (!qaId.test(id)) throw new Error('Invalid QA installation identity')
    return id
  }
  const id = 'edge-qa-install-' + (await makeUuid())
  if (!qaId.test(id)) throw new Error('Invalid generated QA identity')
  await RNFS.writeFile(path, id, 'utf8')
  return id
}

async function readFixture(): Promise<QaMessengerIdentity | undefined> {
  idPromise ??= getInstallId().catch((error: unknown) => {
    idPromise = undefined
    throw error
  })
  const id = await idPromise
  const path = RNFS.CachesDirectoryPath + '/' + QA_DIR + '.json'
  if (!(await RNFS.exists(path))) return
  const stat = await RNFS.stat(path)
  if (!stat.isFile() || Number(stat.size) > maxBytes) return
  return parseQaFixture(
    await RNFS.readFile(path, 'utf8'),
    id,
    Math.floor(Date.now() / 1000)
  )
}

export async function getQaMessengerIdentity(
  appId: string,
  siteUri: string,
  apiBase: string
): Promise<QaMessengerIdentity | undefined> {
  if (
    !CONFIG.ENABLE_INTERCOM_QA ||
    getBundleId() !== 'app.edge.develop' ||
    appId !== 'ourx4xix' ||
    siteUri !== 'https://support.edge.app/hc/en-us?chat=open' ||
    apiBase !== 'https://api-iam.intercom.io'
  )
    return
  // Storage trouble must not block Help. A late result never swaps a live WebView.
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      readFixture(),
      new Promise<undefined>(resolve => {
        timer = setTimeout(() => {
          resolve(undefined)
        }, 1500)
      })
    ])
  } catch {
    return undefined
  } finally {
    if (timer != null) clearTimeout(timer)
  }
}
