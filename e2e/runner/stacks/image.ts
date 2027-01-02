// The stack image: a Mason snapshot, from Ubuntu 24.04, with CouchDB 3,
// Redis 7, RabbitMQ (the push server's broker, on loopback), Caddy, nvm with
// each Node a server needs, and each server at its servers.json pin,
// installed and built. Its name is
// `edge-e2e-stack-<12 hex>-<place>`: a hash of servers.json, the install
// script, the cleanup and the disk its builder asks for, so a change to any
// of them names a new image, and the place (`<region>-<account>`) of the
// pool's address pairs, so a pool that moves gets its own image.
//
// Mason snapshots have no owner: any work key makes a machine from any
// available one, so one developer's image serves every developer's stacks.
// `ensureImage` uses the snapshot by name when it is available, waits for it
// when another build is making it, and otherwise builds it on a builder
// machine the caller's work key owns. Each server's source is packed on the
// runner's machine from the module cache (`git archive <commit>`, the
// developer's own GitHub access) and copied up with `mason scp`, so the
// private login and info servers need no credential on any machine. The
// builder is destroyed in a `finally`. No snapshot is ever deleted: Mason
// renews one each time a stack is made from it, and an unused one expires a
// week after its last use.

import { createHash } from 'node:crypto'

import { Blocked, sentenceOf, wireStatusOf } from '../errors'
import { type ExecResult, mustSucceed, type Remote, shellQuote } from '../exec'
import type { AddressPair, Machine, Machines, Snapshot } from '../machines'
import { IMAGE_LABEL, poolNameOfPair } from './names'
import { initScriptOf } from './settings/droplet'
import {
  commitFile,
  LOGS,
  NODE_ROOT,
  RABBIT_PORT,
  serverDir,
  SERVICE_USER,
  SRV
} from './settings/layout'
import {
  nodeOf,
  SERVER_NAMES,
  type ServerName,
  type Servers
} from './stackServers'

export const IMAGE_PREFIX = 'edge-e2e-stack-'
/** The builder's platform: Ubuntu 24.04 LTS. */
export const BUILDER_PLATFORM = {
  os: 'ubuntu',
  version: '>=24.04 <26',
  lts: true
}
export const UPLOAD_DIR = '/root/e2e-src'
/** A builder lives two hours at most; reap takes one older than that. */
export const BUILDER_TTL_MINUTES = 120
/** The least cores and memory a builder asks for. */
export const BUILDER_CORES = 4
export const BUILDER_MEMORY_GB = 8
/**
 * The least disk a builder asks for: what the sizes in Mason's tester pools,
 * the only ones it makes test machines in, have. A machine made from a
 * snapshot needs a disk at least as large as its builder's, so with more here
 * Mason refuses the builder. It is part of the image's name: another value is
 * another image to build.
 */
export const BUILDER_DISK_GB = 50
/**
 * The CPU class a builder asks for. A least disk does not keep a larger one
 * away: Mason takes the cheapest size that fits in a tester pool with room.
 * The cheapest it knows with 4 cores and 8 GB is a regular one with 160 GB.
 * No tester pool offers that now; the class keeps it from winning if one does.
 */
export const BUILDER_CPU_CLASS = 'cpu-optimized'
/**
 * The most disk a builder may get. Up to here the image is kept, and
 * `sayDisk` tells what its stacks need. Past it the build stops: every stack
 * would depend, for as long as the image is used, on a tester pool still
 * offering a disk that large.
 */
export const BUILDER_MAX_DISK_GB = 100
/** A snapshot lives a week after its last use. */
export const SNAPSHOT_TTL_HOURS = 168

/** The script that builds and starts nothing: it installs what every stack needs. */
export function imageScriptOf(servers: Servers): string {
  const majors = [
    ...new Set(SERVER_NAMES.map(name => nodeOf(servers[name])).concat('24'))
  ].sort()
  const nodeLines = majors
    .map(
      major =>
        `nvm install ${major}\nmkdir -p ${NODE_ROOT}\nln -sfn "$(dirname "$(dirname "$(nvm which ${major})")")" ${NODE_ROOT}/${major}`
    )
    .join('\n')
  const serverLines = SERVER_NAMES.map(name =>
    serverInstallOf(name, servers, `${UPLOAD_DIR}/${name}.tar.gz`)
  ).join('\n')
  return `#!/bin/bash
# Edge e2e stack image. Runs once on a builder machine, which is then snapshotted.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
cloud-init status --wait >/dev/null 2>&1 || true

# An automatic upgrade once restarted services mid-run on another project's stacks:
systemctl disable --now unattended-upgrades.service apt-daily.timer apt-daily-upgrade.timer 2>/dev/null || true
apt-get -y purge unattended-upgrades || true

apt-get update
apt-get install -y curl gnupg ca-certificates jq rsync ufw redis-server git build-essential python3 \\
  debian-keyring debian-archive-keyring apt-transport-https

# CouchDB 3, single node, on loopback; each stack sets its own admin password.
curl -fsSL https://couchdb.apache.org/repo/keys.asc | gpg --dearmor --yes -o /usr/share/keyrings/couchdb-archive-keyring.gpg
echo "deb [signed-by=/usr/share/keyrings/couchdb-archive-keyring.gpg] https://apache.jfrog.io/artifactory/couchdb-deb/ noble main" > /etc/apt/sources.list.d/couchdb.list
COOKIE=$(head -c 24 /dev/urandom | base64 | tr -dc A-Za-z0-9)
IMAGE_ADMIN=$(head -c 24 /dev/urandom | base64 | tr -dc A-Za-z0-9)
debconf-set-selections <<SEL
couchdb couchdb/mode select standalone
couchdb couchdb/mode seen true
couchdb couchdb/bindaddress string 127.0.0.1
couchdb couchdb/cookie string $COOKIE
couchdb couchdb/adminpass password $IMAGE_ADMIN
couchdb couchdb/adminpass seen true
couchdb couchdb/adminpass_again password $IMAGE_ADMIN
couchdb couchdb/adminpass_again seen true
SEL
apt-get update
apt-get install -y couchdb

# RabbitMQ, from Ubuntu's archive, the push server's broker: on loopback
# alone, where its guest user works. Its node name is fixed, so a machine
# made from the snapshot under another hostname keeps the same node.
mkdir -p /etc/rabbitmq
cat > /etc/rabbitmq/rabbitmq.conf <<'CONF'
listeners.tcp.default = 127.0.0.1:${RABBIT_PORT}
loopback_users.guest = true
CONF
cat > /etc/rabbitmq/rabbitmq-env.conf <<'CONF'
NODENAME=rabbit@localhost
NODE_IP_ADDRESS=127.0.0.1
ERL_EPMD_ADDRESS=127.0.0.1
CONF
# The package ships its own rabbitmq-env.conf; keep the one written above:
apt-get install -y -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold rabbitmq-server
systemctl enable rabbitmq-server

# Caddy, left stopped until a stack writes its Caddyfile.
curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy-stable.list
apt-get update
apt-get install -y caddy
systemctl disable --now caddy

# Node, through nvm, one version per major a server needs.
export NVM_DIR=/opt/nvm
if [ ! -d "$NVM_DIR" ]; then git clone --quiet --depth 1 https://github.com/nvm-sh/nvm.git "$NVM_DIR"; fi
set +u
. "$NVM_DIR/nvm.sh"
${nodeLines}
set -u

id -u ${SERVICE_USER} >/dev/null 2>&1 || useradd --system --create-home --shell /usr/sbin/nologin ${SERVICE_USER}
mkdir -p ${SRV} ${LOGS}
${serverLines}

systemctl enable redis-server couchdb rabbitmq-server
echo "image: ok"
`
}

/** The shell lines that unpack, install and build one server as the service user. */
export function serverInstallOf(
  name: ServerName,
  servers: Servers,
  tarball: string
): string {
  const spec = servers[name]
  const dir = serverDir(name)
  const path = `${NODE_ROOT}/${nodeOf(spec)}/bin:/usr/local/bin:/usr/bin:/bin`
  const steps = `cd ${dir} && ${spec.install} && ${spec.build}`
  return `# ${name}: ${spec.module}
rm -rf ${dir}.new && mkdir -p ${dir}.new
tar -xzf ${tarball} -C ${dir}.new
chown -R ${SERVICE_USER}: ${dir}.new
rm -rf ${dir} && mv ${dir}.new ${dir}
runuser -u ${SERVICE_USER} -- env HOME=/home/${SERVICE_USER} PATH=${shellQuote(
    path
  )} bash -c ${shellQuote(steps)}
printf '%s\\n' "$(cat ${tarball}.commit)" > ${commitFile(name)}
chown ${SERVICE_USER}: ${commitFile(name)}`
}

/**
 * What the builder runs just before its snapshot: the uploaded sources and
 * the script go. Mason gives each machine made from the snapshot its own
 * host key and authorized key at first boot. It is part of the image's
 * name, so an image built before it changed is never reused.
 */
export const BUILDER_CLEANUP = `rm -rf ${UPLOAD_DIR} /root/e2e-image.sh /root/e2e-image.log`

/** The place of the pool's address pairs, `<region>-<account>`, which an image's name carries. */
export function placeOf(pairs: AddressPair[]): {
  place: string
  region: string
} {
  const pool = pairs.filter(pair => poolNameOfPair(pair.name) != null)
  if (pool.length === 0)
    throw new Blocked(
      "Mason holds none of the pool's address pairs (*.p01.edgetest.co …); an admin imports them (e2e/runner/README.md, Adding a pool name)"
    )
  const { region, account } = pool[0]
  const place = `${region}-${account}`
    .toLowerCase()
    .replace(/[^a-z0-9.-]/g, '-')
  return { place, region }
}

/**
 * The image's name: a hash of servers.json, the install script, the cleanup
 * and the disk its builder asks for, and the place.
 */
export function imageNameOf(
  serversJsonText: string,
  script: string,
  place: string
): string {
  const hash = createHash('sha256')
    .update(serversJsonText)
    .update('\0')
    .update(script)
    .update('\0')
    .update(BUILDER_CLEANUP)
    .update('\0')
    .update(`${BUILDER_DISK_GB} GB`)
    .digest('hex')
  return `${IMAGE_PREFIX}${hash.slice(0, 12)}-${place}`
}

export interface ImageContext {
  machines: Machines
  say: (line: string) => void
  /** Waits between polls. */
  pause: () => Promise<void>
  pollTries: number
  /** The builder machine's Remote, through Mason's relay. */
  relayFor: (machineId: string) => Remote
  /** Packs a server at its pin, answering the tarball's local path. */
  pack: (name: ServerName) => Promise<string>
  /** Where the builder is said to come from, in its purpose. */
  host: string
}

/**
 * Tells when a stack made from the image needs a larger disk than a builder
 * asks for, since Mason refuses every stack made from it when no tester pool
 * has a disk that large.
 */
function sayDisk(ctx: ImageContext, { minDiskGb }: Snapshot): void {
  if (minDiskGb == null || minDiskGb <= BUILDER_DISK_GB) return
  ctx.say(
    `A stack made from it needs ${minDiskGb} GB of disk, not ${BUILDER_DISK_GB}: that is the disk its builder got (e2e/runner/README.md, Machine sizes).`
  )
}

/** Waits for a snapshot another build is making, answering its name. */
async function waitFor(ctx: ImageContext, name: string): Promise<string> {
  ctx.say(`Waiting for the stack image ${name}, which another build is making.`)
  const snapshot = await ctx.machines.waitSnapshot(name)
  ctx.say(`Using the stack image ${name}.`)
  sayDisk(ctx, snapshot)
  return name
}

/**
 * Answers the stack image's snapshot name, building it on a builder machine
 * when no live snapshot has that name. `id` labels the builder.
 */
export async function ensureImage(
  ctx: ImageContext,
  options: {
    name: string
    script: string
    servers: Servers
    region: string
    id: string
  }
): Promise<string> {
  const existing = await ctx.machines.snapshot(options.name)
  if (existing?.state === 'available') {
    ctx.say(`Using the stack image ${options.name}.`)
    sayDisk(ctx, existing)
    return options.name
  }
  if (existing?.state === 'creating') return await waitFor(ctx, options.name)
  ctx.say(`Building the stack image ${options.name}; this takes a while.`)
  let builder: Machine | undefined
  try {
    builder = await ctx.machines.make(
      {
        platform: BUILDER_PLATFORM,
        minCores: BUILDER_CORES,
        minMemoryGb: BUILDER_MEMORY_GB,
        minDiskGb: BUILDER_DISK_GB,
        cpuClass: BUILDER_CPU_CLASS,
        ttlMinutes: BUILDER_TTL_MINUTES,
        purpose:
          `edge-e2e image builder for ${options.name}, from ${ctx.host}`.slice(
            0,
            200
          ),
        labels: [IMAGE_LABEL, options.id],
        initScript: initScriptOf(),
        // The pool's region: the snapshot is made where the builder runs,
        // and a stack is made from it on a pair there.
        region: options.region
      },
      {
        onCreated: made => {
          builder = made
          ctx.say(`Image builder ${made.id} is starting.`)
          // Known from the first answer, so a wrong builder is not waited for:
          if (made.diskGb > BUILDER_MAX_DISK_GB) {
            throw new Blocked(
              `the image builder got ${made.diskGb} GB of disk, over the ${BUILDER_MAX_DISK_GB} GB limit: every stack made from its image would need as much. Mason gives the cheapest ${BUILDER_CPU_CLASS} size with at least ${BUILDER_CORES} cores and ${BUILDER_MEMORY_GB} GB in a tester pool with room. If one with ${BUILDER_DISK_GB} to ${BUILDER_MAX_DISK_GB} GB in ${options.region} was only full, try again later; if not, an admin has to offer one and make it the cheapest (e2e/runner/README.md, Machine sizes)`
            )
          }
        }
      }
    )
    if (builder.region !== options.region) {
      throw new Blocked(
        `the image builder landed in ${builder.region}, not ${options.region} as asked; the pool's address pairs are in ${options.region}, so the image is made there`
      )
    }
    const box = ctx.relayFor(builder.id)
    await box.waitForSsh(ctx.pollTries, ctx.pause)
    must(await box.ssh(`mkdir -p ${UPLOAD_DIR}`), 'making the upload directory')
    for (const name of SERVER_NAMES) {
      const tarball = await ctx.pack(name)
      must(
        await box.copyTo(tarball, `${UPLOAD_DIR}/${name}.tar.gz`),
        `copying ${name}'s source`
      )
      must(
        await box.ssh(
          `cat > ${UPLOAD_DIR}/${name}.tar.gz.commit`,
          `${options.servers[name].commit}\n`
        ),
        `recording ${name}'s commit`
      )
    }
    must(
      await box.ssh(
        'cat > /root/e2e-image.sh && bash /root/e2e-image.sh > /root/e2e-image.log 2>&1; code=$?; tail -n 40 /root/e2e-image.log; exit $code',
        options.script
      ),
      'the image script'
    )
    must(await box.ssh(BUILDER_CLEANUP), 'cleaning the builder')
    try {
      await ctx.machines.takeSnapshot(builder.id, {
        name: options.name,
        ttlHours: SNAPSHOT_TTL_HOURS,
        mode: 'stop'
      })
    } catch (error) {
      // Mason keeps a live snapshot name unique: another build won the race.
      if (
        wireStatusOf(error) === 409 &&
        sentenceOf(error).includes('is taken by')
      ) {
        await destroyBuilder(ctx, builder)
        builder = undefined
        return await waitFor(ctx, options.name)
      }
      throw error
    }
    const snapshot = await ctx.machines.waitSnapshot(options.name)
    ctx.say(`Built the stack image ${options.name}.`)
    sayDisk(ctx, snapshot)
    return options.name
  } finally {
    if (builder != null) await destroyBuilder(ctx, builder)
  }
}

async function destroyBuilder(
  ctx: ImageContext,
  builder: Machine
): Promise<void> {
  try {
    await ctx.machines.destroy(builder.id)
    ctx.say(`Destroyed the image builder ${builder.id}.`)
  } catch (error) {
    ctx.say(
      `Could not destroy the image builder ${builder.id} (${
        (error as Error).message
      }); it ends at its TTL, or reap takes it.`
    )
  }
}

/** Throws a command's failure with the tail of its output. */
export function must(result: ExecResult, what: string): void {
  mustSucceed(what, result, { lines: 20 })
}
