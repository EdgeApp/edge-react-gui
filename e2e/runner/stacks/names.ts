// Names: the pool of stack names (p01 … p32), each a Mason address pair
// `*.pNN.edgetest.co`; ref identifiers and owners; stack ids; and the labels
// a stack's Mason machines carry. A stack's id is
// `e2e-<identifier>-<YYYYMMDD-HHMMSS>-<suffix>` (at most 60 characters, a
// Mason label), from the identifier of the composition's first named branch
// (or the GUI checkout's branch), so `stack status` shows whose run each
// stack serves. The suffix, four random hex digits, keeps apart the stacks
// of runs started in one second, which would otherwise share an id, a handle
// and a teardown.

import { randomBytes } from 'node:crypto'

export const POOL_SIZE = 32

/** The pool, p01 … p32. */
export const POOL: string[] = Array.from(
  { length: POOL_SIZE },
  (_, i) => `p${String(i + 1).padStart(2, '0')}`
)

/** Answers whether a name is one of the pool's. */
export function isPoolName(name: string): boolean {
  return POOL.includes(name)
}

/** A ref's identifier: every `/` turned into `_`. */
export function identifierOf(ref: string): string {
  return ref.split('/').join('_')
}

/** A ref's owner: the part before its first `/`, or undefined. */
export function ownerOf(ref: string): string | undefined {
  const slash = ref.indexOf('/')
  return slash > 0 ? ref.slice(0, slash) : undefined
}

/** The UTC `YYYYMMDD-HHMMSS` stamp of a date. */
export function stampOf(date: Date): string {
  const iso = date.toISOString()
  return `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}-${iso.slice(
    11,
    13
  )}${iso.slice(14, 16)}${iso.slice(17, 19)}`
}

/** Characters an identifier may keep inside a stack id (a Mason label). */
function safeIdentifier(identifier: string): string {
  const safe = identifier.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 35)
  return safe === '' ? 'stack' : safe
}

/** A stack id's suffix: four random hex digits. */
export const stackSuffix = (): string => randomBytes(2).toString('hex')

/** A stack id from an identifier, a date and a suffix. */
export function stackId(
  identifier: string,
  date: Date,
  suffix: string
): string {
  return `e2e-${safeIdentifier(identifier)}-${stampOf(date)}-${suffix}`
}

// An id from before the suffix (`e2e-<identifier>-<stamp>`) still parses, so
// a stack made then is still found and taken down:
const ID = /^e2e-([A-Za-z0-9_-]+?)-(\d{8}-\d{6})(?:-([0-9a-f]{4}))?$/

/** Answers a stack id's identifier, stamp and suffix, or undefined for another string. */
export function parseStackId(
  id: string
): { identifier: string; stamp: string; suffix?: string } | undefined {
  const match = ID.exec(id)
  if (match == null) return undefined
  return match[3] == null
    ? { identifier: match[1], stamp: match[2] }
    : { identifier: match[1], stamp: match[2], suffix: match[3] }
}

/** The domain every pool name's hosts are under. */
export const STACK_DOMAIN = 'edgetest.co'

/** A pool name's Mason address pair: the wildcard `*.pNN.edgetest.co`. */
export const pairNameOf = (name: string): string => `*.${name}.${STACK_DOMAIN}`

const PAIR = /^\*\.(p\d{2})\.edgetest\.co$/

/** The pool name an address pair stands for, or undefined for one outside the pool. */
export function poolNameOfPair(pair: string): string | undefined {
  const match = PAIR.exec(pair)
  return match != null && isPoolName(match[1]) ? match[1] : undefined
}

/** Mason's machine label: 1 to 60 letters, digits, `:`, `_` or `-`. */
export const LABEL = /^[A-Za-z0-9:_-]{1,60}$/

/** The label of every stack machine, and of every image builder. */
export const STACK_LABEL = 'edge-e2e-stack'
export const IMAGE_LABEL = 'edge-e2e-image'
/** The label naming a stack machine's pool name. */
export const nameLabelOf = (name: string): string => `name:${name}`

/** The hosts a pool name serves. */
export type Service =
  | 'login'
  | 'sync'
  | 'info'
  | 'change'
  | 'rates'
  | 'push'
  | 'referral'
  | 'logs'
  | 'control'
export const SERVICES: Service[] = [
  'login',
  'sync',
  'info',
  'change',
  'rates',
  'push',
  'referral',
  'logs',
  'control'
]
export function hostOf(service: Service, name: string): string {
  return `${service}.${name}.${STACK_DOMAIN}`
}
