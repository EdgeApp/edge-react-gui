// One certificate per pool name, naming the nine hosts a stack serves
// (`login`, `sync`, `info`, `change`, `rates`, `push`, `referral`, `logs`
// and `control.<name>.edgetest.co`),
// issued with ACME HTTP-01 and kept in the testing bucket (TESTING_SPACE):
//
//   certs/account.pem        the ACME account key (made once)
//   certs/<name>/cert.pem    the certificate chain
//   certs/<name>/key.pem     its private key
//
// `ensureCertificate` reuses a stored certificate with 30 days or more left
// that names every one of the nine hosts (a wildcard `*.<name>` one does).
// A stored one naming fewer is re-issued: each name's certificate from
// before the logs server names eight (the first ones named five), so each
// is re-issued once.
// Otherwise it issues a new one through the stack's own machine:
//
//   1. Caddy is started there with a bootstrap Caddyfile serving only `:80`
//      from /var/lib/edge-e2e/acme (port 80 is open to the world);
//   2. each challenge's key authorization is written to
//      `.well-known/acme-challenge/<token>` there over `mason ssh`;
//   3. the runner waits until `http://<host>/.well-known/acme-challenge/<token>`
//      answers it from here, then lets the CA validate;
//   4. the token file is removed.
//
// No DNS record is written. Caddy serves the result as a static certificate.

import acme from 'acme-client'

import { HarnessFault } from '../errors'
import { mustSucceed, type Remote, shellQuote } from '../exec'
import { remember } from '../redact'
import type { SpaceKey, SpacesClient } from '../spaces'
import { hostOf, isPoolName, SERVICES } from './names'
import { bootstrapCaddyfileOf } from './settings/droplet'
import { ACME_DIR, challengeFile } from './settings/layout'

export const RENEW_DAYS = 30
const DAY_MS = 24 * 60 * 60 * 1000

export interface Certificate {
  cert: string
  key: string
  notAfter: Date
}

export interface AcmeClient {
  auto: (options: {
    csr: Buffer | string
    challengeCreateFn: (
      authz: any,
      challenge: any,
      keyAuthorization: string
    ) => Promise<unknown>
    challengeRemoveFn: (
      authz: any,
      challenge: any,
      keyAuthorization: string
    ) => Promise<unknown>
    termsOfServiceAgreed: boolean
    skipChallengeVerification: boolean
    challengePriority: string[]
  }) => Promise<string>
}

export interface CertContext {
  s3: SpacesClient
  spaceKey: SpaceKey
  bucket: string
  now: () => Date
  say: (line: string) => void
  /** The stack's machine, through Mason's relay. */
  remote: Remote
  /** Fetches a challenge URL from the runner's machine. */
  fetchFn: typeof fetch
  /** Makes an ACME client for an account key; Let's Encrypt by default. */
  acmeFor?: (accountKey: string) => AcmeClient
  /** Sleeps between challenge checks. */
  pause?: () => Promise<void>
  challengeTries?: number
}

export const certPaths = (name: string): { cert: string; key: string } => ({
  cert: `certs/${name}/cert.pem`,
  key: `certs/${name}/key.pem`
})
export const ACCOUNT_PATH = 'certs/account.pem'

/** The nine hosts a pool name's certificate names. */
export const hostsOf = (name: string): string[] =>
  SERVICES.map(service => hostOf(service, name))

/** Answers whether a certificate name (exact, or a one-label wildcard) covers a host. */
export function covers(certName: string, host: string): boolean {
  const pattern = certName.toLowerCase()
  const wanted = host.toLowerCase()
  if (!pattern.startsWith('*.')) return pattern === wanted
  const dot = wanted.indexOf('.')
  return dot > 0 && wanted.slice(dot + 1) === pattern.slice(2)
}

/** Answers whether a certificate's names cover every one of a pool name's hosts. */
export function namesEveryHost(
  domains: { commonName?: string; altNames?: string[] },
  name: string
): boolean {
  const names = [
    ...(domains.commonName == null ? [] : [domains.commonName]),
    ...(domains.altNames ?? [])
  ]
  return hostsOf(name).every(host => names.some(item => covers(item, host)))
}

/** Answers whether a certificate needs renewing at a date. */
export function needsRenewal(notAfter: Date, now: Date): boolean {
  return notAfter.getTime() - now.getTime() < RENEW_DAYS * DAY_MS
}

/** Reads a stored certificate for a pool name, if any. */
export async function storedCertificate(
  ctx: Pick<CertContext, 's3' | 'spaceKey' | 'bucket'>,
  name: string
): Promise<(Certificate & { coversHosts: boolean }) | undefined> {
  const paths = certPaths(name)
  const [cert, key] = await Promise.all([
    ctx.s3.getObject(ctx.spaceKey, ctx.bucket, paths.cert),
    ctx.s3.getObject(ctx.spaceKey, ctx.bucket, paths.key)
  ])
  if (cert == null || key == null) return undefined
  const certText = cert.toString('utf8')
  const keyText = key.toString('utf8')
  remember(keyText)
  const info = acme.crypto.readCertificateInfo(certText)
  return {
    cert: certText,
    key: keyText,
    notAfter: info.notAfter,
    coversHosts: namesEveryHost(info.domains, name)
  }
}

async function accountKeyOf(ctx: CertContext): Promise<string> {
  const stored = await ctx.s3.getObject(ctx.spaceKey, ctx.bucket, ACCOUNT_PATH)
  if (stored != null) {
    const text = stored.toString('utf8')
    remember(text)
    return text
  }
  const made = (await acme.crypto.createPrivateKey()).toString('utf8')
  remember(made)
  await ctx.s3.putObject(
    ctx.spaceKey,
    ctx.bucket,
    ACCOUNT_PATH,
    made,
    'application/x-pem-file'
  )
  return made
}

/* c8 ignore start */
const letsEncrypt = (accountKey: string): AcmeClient =>
  new acme.Client({
    directoryUrl: acme.directory.letsencrypt.production,
    accountKey
  })
/* c8 ignore stop */

/** An ACME token is base64url: nothing a shell or a path could misread. */
const TOKEN = /^[A-Za-z0-9_-]{1,128}$/

/** Answers whether a challenge URL serves the key authorization from here. */
async function served(
  fetchFn: typeof fetch,
  url: string,
  keyAuthorization: string
): Promise<boolean> {
  try {
    const answer = await fetchFn(url, { redirect: 'manual' })
    return (
      answer.status === 200 && (await answer.text()).trim() === keyAuthorization
    )
  } catch (error) {
    return false
  }
}

/** Answers a certificate naming a pool name's nine hosts with 30 days or more left, issuing one when needed. */
export async function ensureCertificate(
  ctx: CertContext,
  name: string
): Promise<Certificate> {
  if (!isPoolName(name)) throw new Error(`${name} is not a pool name`)
  const hosts = hostsOf(name)
  const stored = await storedCertificate(ctx, name)
  if (
    stored != null &&
    stored.coversHosts &&
    !needsRenewal(stored.notAfter, ctx.now())
  ) {
    ctx.say(
      `The certificate for ${name}'s hosts is good until ${stored.notAfter.toISOString()}.`
    )
    return { cert: stored.cert, key: stored.key, notAfter: stored.notAfter }
  }
  ctx.say(
    stored == null
      ? `Issuing a certificate for ${hosts.join(', ')}.`
      : !stored.coversHosts
      ? `Issuing a certificate for ${hosts.join(
          ', '
        )}: the stored one does not name them all.`
      : `Renewing the certificate for ${name}'s hosts, which ends ${stored.notAfter.toISOString()}.`
  )
  const accountKey = await accountKeyOf(ctx)
  const client = (ctx.acmeFor ?? letsEncrypt)(accountKey)
  const [keyBuffer, csr] = await acme.crypto.createCsr({
    commonName: hostOf('control', name),
    altNames: hosts
  })
  const key = keyBuffer.toString('utf8')
  remember(key)
  const pause =
    ctx.pause ??
    (async () => {
      await new Promise(resolve => setTimeout(resolve, 5000))
    })
  const tries = ctx.challengeTries ?? 60

  // Caddy answers the challenges on :80 until the deploy writes its own Caddyfile:
  mustSucceed(
    'starting the challenge site',
    await ctx.remote.ssh(
      `umask 022 && mkdir -p ${ACME_DIR}/.well-known/acme-challenge && chmod -R a+rX ${ACME_DIR} && cat > /etc/caddy/Caddyfile && systemctl restart caddy`,
      bootstrapCaddyfileOf()
    )
  )
  const cert = await client.auto({
    csr,
    termsOfServiceAgreed: true,
    skipChallengeVerification: true,
    challengePriority: ['http-01'],
    challengeCreateFn: async (authz, challenge, keyAuthorization) => {
      const token = String(challenge?.token ?? '')
      if (!TOKEN.test(token))
        throw new HarnessFault(`the CA sent a challenge token we cannot use`)
      mustSucceed(
        'writing the challenge',
        await ctx.remote.ssh(
          `umask 022 && cat > ${shellQuote(challengeFile(token))}`,
          keyAuthorization
        )
      )
      const host = String(authz?.identifier?.value ?? '')
      const url = `http://${host}/.well-known/acme-challenge/${token}`
      for (let i = 0; i < tries; ++i) {
        if (await served(ctx.fetchFn, url, keyAuthorization)) return
        await pause()
      }
      // The network, not the code under test: a harness error.
      throw new HarnessFault(`${url} never answered its challenge from here`)
    },
    challengeRemoveFn: async (_authz, challenge) => {
      const token = String(challenge?.token ?? '')
      if (TOKEN.test(token))
        await ctx.remote.ssh(`rm -f ${shellQuote(challengeFile(token))}`)
    }
  })
  const paths = certPaths(name)
  await ctx.s3.putObject(
    ctx.spaceKey,
    ctx.bucket,
    paths.key,
    key,
    'application/x-pem-file'
  )
  await ctx.s3.putObject(
    ctx.spaceKey,
    ctx.bucket,
    paths.cert,
    cert,
    'application/x-pem-file'
  )
  const { notAfter } = acme.crypto.readCertificateInfo(cert)
  ctx.say(
    `Stored the certificate for ${name}'s hosts, good until ${notAfter.toISOString()}.`
  )
  return { cert, key, notAfter }
}
