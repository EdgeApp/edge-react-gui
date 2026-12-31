import type { WorldAccount } from '../stack/world'
import {
  callCli,
  type CliOptions,
  type CliResult,
  type CliRunner,
  SPEND_COMMANDS
} from './cliCalls'
import type { ControlClient, StackHandle } from './control'
import type { EdgeDevice, ElementSelector } from './device'
import {
  APP_KINDS,
  type AppKind,
  classSurface,
  type DeviceClass,
  type Platform,
  SURFACE_APP,
  SURFACE_PLATFORM
} from './e2eSpec'
import type { Region } from './imageMask'
import { BlockedError, HarnessError } from './result'

/** A selector the screen must show, or must not with `absent: true`. */
export type Expectation = ElementSelector & { absent?: boolean }

/**
 * A golden's comparison leaves the status bar out on every phone, and keeps
 * what `regions`, `pointRegions` and `mask` say of the rest; the pinned image
 * and the capture are masked alike.
 */
export interface GoldenOptions {
  /**
   * Boxes in the full image's pixels: `include` boxes are the parts compared
   * (the whole image when there is none), and `exclude` boxes are then left
   * out, whatever order they are listed in.
   */
  regions?: Region[]
  /**
   * More such boxes, in the points of the hierarchy's `bounds`, for a part of
   * the screen worked out from an element's: they are scaled to the image's
   * pixels, then count as `regions` do.
   */
  pointRegions?: Region[]
  /**
   * Elements left out of the comparison, by their box in the hierarchy:
   * balances and other values the app draws. An element not on screen fails
   * the golden.
   */
  mask?: ElementSelector[]
  /** Above 0.1 it needs a `reason`; above 1 it is refused. */
  maxDifferingPercent?: number
  reason?: string
}

export interface CheckpointOptions {
  /** The role whose device is checked; the only role when there is one. */
  on?: string
  /**
   * The screen is the phone's own, such as the notification shade, with the
   * app behind it: the app need not be in front, and Edge's error texts are
   * not looked for, since the screen shows other apps' notifications. Every
   * other layer, `expect` and the screenshot still run.
   */
  systemScreen?: boolean
  expect?: Expectation[]
  /**
   * `false` takes no screenshot and saves none: every other layer still
   * runs, from the hierarchy. For a screen that shows what no run file may
   * hold, such as a standing wallet's real transaction id or address. Not
   * with `golden` or `compare`, which judge the screenshot.
   */
  screenshot?: false
  /** Compare the screen with its pinned golden. */
  golden?: GoldenOptions
  /** Ask Mason's AI check whether `prompt` holds of the screen. */
  compare?: 'ai'
  prompt?: string
  /** The most the AI check may spend, in US dollars; 0.25 by default. */
  budgetUsd?: number
}

/**
 * What signs in to an account. A fresh account's password and PIN live in the
 * runner's memory only; its username is in the run's `cli.log`.
 */
export interface Credentials {
  username: string
  password: string
  pin: string
}

export interface FreshAccount extends Credentials {
  /** The root login id, base64, as the login server stores it. */
  loginId: string
  /** The scenario's CLI session, signed in to the account. */
  sessionId: string
}

export interface FreshAccountOptions {
  /**
   * Whether the login server challenges the account's next password login
   * from a new device; `bypass`, which never does, by default.
   */
  ipValidation?: 'bypass' | 'enforce'
  /**
   * Takes the account the lane's scenarios share, or makes it, for a scenario
   * that leaves it as it found it. Not with `enforce`.
   */
  shared?: boolean
}

/** The runner's side of `ctx.freshAccount` and `ctx.newCredentials`. */
export interface AccountMaker {
  freshAccount: (options?: FreshAccountOptions) => Promise<FreshAccount>
  newCredentials: () => Credentials
}

/**
 * The runner's side of `ctx.oneRunSeed`: makes a wallet of the type and
 * answers its seed, which the runner hides in everything it writes.
 */
export type OneRunSeed = (walletType: string) => Promise<string>

/** The name of the wallet a one-run seed comes from, as the app lists it. */
export const ONE_RUN_WALLET = 'One-run seed'

/** A private key nobody has used, and what is known of the wallets it gives. */
export interface OneRunKey {
  /** The text to type. Never fund it, and never quote it. */
  key: string
  /** The wallet types that import it, such as `wallet:base`. */
  importsInto: string[]
  /** Whether an address is the one a wallet of the type has with this key. */
  isAddress: (walletType: string, address: string) => boolean
}

/**
 * The runner's side of `ctx.oneRunPrivateKey`: makes a key of the type in a
 * throwaway account, and hides it in everything it writes.
 */
export type OneRunPrivateKey = (walletType: string) => Promise<OneRunKey>

/** A standing wallet in the scenario's account: never its key. */
export interface StandingWallet {
  walletId: string
  /** `STANDING_WALLET`, the name the app lists it by. */
  name: string
  /** How many transactions it held when its key was stored. */
  transactions: number
}

/**
 * The runner's side of `ctx.standingKeys`: imports a stored key of the type
 * into the account the scenario's CLI is signed in to.
 */
export type StandingKeys = (walletType: string) => Promise<StandingWallet>

/** The name a standing wallet is given, as the app lists it. */
export const STANDING_WALLET = 'Standing keys'

/** A private key made for this run, which the fund pool pays once at most. */
export interface FundedKey {
  /** The text to type. Never quote it. */
  wif: string
  address: string
  /**
   * Waits until the wallet shows the phone's sweep of the key in a block, and
   * notes it, so that nobody has to look for it by hand.
   */
  swept: (walletId: string, txid: string) => Promise<void>
}

/** The runner's side of `ctx.fund` and the three beside it. */
export interface ScenarioFunds {
  fund: (
    currency: string,
    nativeAmount: string,
    to?: { walletId: string } | FundedKey
  ) => Promise<{
    /** The wallet that was paid; none for a key. */
    walletId?: string
    address: string
    txid: string
  }>
  lease: (
    chain: string,
    topUp?: { currency: string; nativeAmount: string }
  ) => Promise<{ walletId: string; address: string }>
  release: () => Promise<void>
  oneRunKey: (currency: string) => Promise<FundedKey>
}

/** An image a scenario put in a phone's photo library. */
export interface LibraryImage {
  /** The scenario's name for it. */
  name: string
  /**
   * The pattern of the label the system's picker gives it, which no other
   * picture on the phone has: the only selector to look for it with.
   */
  mark: string
}

/** The runner's side of `ctx.photoLibrary`. */
export interface PhotoLibraryMaker {
  /** Adds an image for each text, by name: its QR code, or none for null. */
  add: (
    role: string,
    device: EdgeDevice,
    texts: Record<string, string | null>
  ) => Promise<Record<string, LibraryImage>>
}

/** What a scenario sees: its devices, apps, accounts and stack, checkpoints and media. */
export interface EdgeE2eContext {
  device: (role?: string) => EdgeDevice
  platform: (role?: string) => Platform
  /** The app id of an app kind, or of the app on a device role. */
  app: (kindOrRole?: AppKind | string) => string
  /** A world account by its role in `accounts.json`. */
  account: (role: string) => WorldAccount
  /**
   * Makes an account nobody has used before, with the scenario's CLI left
   * signed in to it. The spec declares `cli: true`. Call it before driving
   * the app and before a CAPTCHA mode, and an `enforce` account last: a
   * `bypass` one restarts the login server. Calls made at once run one after
   * the other. `e2e/README.md` says what ends an `enforce` account's promise.
   */
  freshAccount: (options?: FreshAccountOptions) => Promise<FreshAccount>
  /** Random credentials for an account the app itself creates. */
  newCredentials: () => Credentials
  /**
   * A seed nobody has used before, from a new wallet of the type (such as
   * `wallet:bitcoin`) that the scenario's CLI makes in the account it is signed
   * in to. The spec declares `cli: true`, and `showsKeys: true`, so that Mason
   * keeps no picture of a step that fails with the seed on the screen. Await
   * every `ctx.freshAccount` first and never run the two at once: both work in
   * the CLI's one saved session. A type whose key text is more than a seed is
   * refused. Never send money to the seed, and never take a checkpoint that
   * shows it: the runner hides it in what it writes itself, not in a picture or
   * in a hierarchy that Mason saves.
   */
  oneRunSeed: OneRunSeed
  /**
   * A private key nobody has used before, as a user would type it, for
   * `wallet:ethereum`, `wallet:solana`, `wallet:stellar`, `wallet:fio` or
   * `wallet:ripple`. The spec declares `cli: true` and `showsKeys: true`. It
   * is made in a throwaway account with a CLI session of its own (XRP's in
   * the runner, and only imported there), so it may run beside anything the
   * scenario does. From the call on, `cli.log` keeps no answer. The runner
   * searches what the run wrote for the key at its end, and one it finds is a
   * harness error. Never send money to it, and never take a checkpoint that
   * shows it or make an image of it; a checkpoint that shows one of its
   * addresses takes `screenshot: false`.
   */
  oneRunPrivateKey: OneRunPrivateKey
  /**
   * Imports a stored key of the type (such as `wallet:bitcoin`), of a wallet
   * that already holds transactions, into the account the scenario's CLI is
   * signed in to, names the wallet "Standing keys", and answers its id, name
   * and stored transaction count, never the key. The spec declares
   * `cli: true` and awaits `ctx.freshAccount` first. Nothing may be sent from
   * it: from the call on, `ctx.cli` refuses every command that spends, and
   * the lint refuses the spec a rig or command that does. From the call on,
   * `cli.log` keeps no answer and writes a txid or an address the scenario
   * passes as `<withheld>` (`WITHHELD_FLAGS`); a screenshot is not hidden,
   * so a checkpoint on a screen that frames a transaction id or an address
   * (the lower half of the details scene, a receive screen) takes
   * `screenshot: false`. Nor is a hierarchy: a read of such a screen holds
   * the real transaction id and addresses, and Mason keeps the hierarchy
   * reads it saves.
   */
  standingKeys: StandingKeys
  /**
   * Has the fund pool pay real money: by default to the scenario's own wallet
   * of the currency's chain, which the first call makes, or to `to`, another
   * wallet of the account or a key of `ctx.oneRunKey`. The amount is in the
   * currency's smallest unit. It does not wait for the coins. The spec declares
   * `cli: true` and `funds: true`, and awaits a `ctx.freshAccount` of its own
   * first. `e2e/README.md`, Funds, has what a spec must do.
   */
  fund: ScenarioFunds['fund']
  /**
   * Borrows a wallet of the pool's that has money and a history, for an hour,
   * and imports it into the scenario's account.
   */
  lease: ScenarioFunds['lease']
  /** Gives back every wallet the scenario leased, and waits until all is home. */
  release: ScenarioFunds['release']
  /**
   * A private key nobody has used, which `ctx.fund` may pay, for a phone to
   * sweep. Litecoin only. The spec declares `showsKeys: true` as well.
   */
  oneRunKey: ScenarioFunds['oneRunKey']
  /**
   * Puts images in a phone's photo library. Each shows the QR code of its text,
   * or none for null. The spec declares `photos: true`. The runner removes
   * them, and only them, however the scenario ends, and the run is a harness
   * error if one may be left. A run adds at most eleven. The phones are shared:
   * while the picker is open, take no checkpoint, screenshot or hierarchy, and
   * look only for an image's `mark`. Give it no secret, which it refuses.
   */
  photoLibrary: {
    add: (
      name: string,
      text: string | null,
      role?: string
    ) => Promise<LibraryImage>
    /** Adds several at once, by name. */
    addAll: (
      texts: Record<string, string | null>,
      role?: string
    ) => Promise<Record<string, LibraryImage>>
  }
  stack: {
    name: string
    hosts: StackHandle['hosts']
    control: ControlClient
  }
  /**
   * The modules the app was built from, as result.json records them: module
   * → commit, or `npm:<version>` for one pinned from npm. A module the run
   * did not name with `--with` may be absent, on the version this checkout
   * pins.
   */
  composition: Record<string, string>
  /** A third-party key the spec declares in `secrets`. */
  secret: (name: string) => string
  /**
   * Runs this checkout's CLI against the stack (`--stack <name>`), with a data
   * directory and engine of the scenario's own. The spec declares `cli: true`.
   * A nonzero exit is answered, not thrown. Its requests to the stack never
   * count as the app's: the first checkpoint's stack check leaves out every
   * request whose user agent is Node's, as the CLI engine's are.
   */
  cli: (args: string[], opts?: CliOptions) => Promise<CliResult>
  checkpoint: (id: string, opts?: CheckpointOptions) => Promise<void>
  /** Records the screen while `fn` runs, into `<runDir>/<name>.mp4`. */
  recordScreen: (
    role: string,
    name: string,
    fn: () => Promise<void>
  ) => Promise<void>
  /** Reads the live screen for `seconds` while `fn` runs, into `<runDir>/<name>.mp4`. */
  streamScreen: (
    role: string,
    name: string,
    opts: { seconds: number; fps?: number },
    fn: () => Promise<void>
  ) => Promise<void>
  /** The only place a scenario writes. */
  runDir: string
  log: (line: string) => void
}

export interface ContextParts {
  devices: Record<string, { device: EdgeDevice; deviceClass: DeviceClass }>
  apps: Partial<Record<AppKind, string>>
  accounts: WorldAccount[]
  stack: EdgeE2eContext['stack']
  /** The handoff's composition; none by default. */
  composition?: Record<string, string>
  /** The spec's declared secret names. */
  declaredSecrets: string[]
  secrets: Record<string, string>
  /** The runner's CLI, when the spec declares `cli: true`. */
  cli?: CliRunner
  /** The runner's account functions. */
  accountMaker?: AccountMaker
  /** The runner's maker of one-run seeds. */
  oneRunSeed?: OneRunSeed
  /** The runner's maker of one-run private keys. */
  oneRunPrivateKey?: OneRunPrivateKey
  /** The runner's importer of standing keys. */
  standingKeys?: StandingKeys
  /** The spec declares `funds: true`. */
  declaresFunds?: boolean
  /** The runner's hold on the fund pool. */
  funds?: ScenarioFunds
  /** The spec declares `photos: true`. */
  photos?: boolean
  /** The spec declares `showsKeys: true`. */
  showsKeys?: boolean
  /** The runner's keeper of the photo libraries. */
  photoLibrary?: PhotoLibraryMaker
  checkpoint: EdgeE2eContext['checkpoint']
  recordScreen: EdgeE2eContext['recordScreen']
  streamScreen: EdgeE2eContext['streamScreen']
  runDir: string
  log: (line: string) => void
}

/** For rigs and tests, which may not import `e2e/stack`. */
export type { WorldAccount }

export function makeContext(parts: ContextParts): EdgeE2eContext {
  const roles = Object.keys(parts.devices)

  function pick(
    role?: string
  ): ContextParts['devices'][string] & { name: string } {
    const name = role ?? (roles.length === 1 ? roles[0] : undefined)
    if (name == null) {
      throw new HarnessError(
        `Name the device role: this scenario has ${roles.join(', ')}`
      )
    }
    const found = parts.devices[name]
    if (found == null) throw new HarnessError(`No device role ${name}`)
    return { ...found, name }
  }

  function accountMaker(): AccountMaker {
    if (parts.accountMaker == null) {
      throw new HarnessError('The runner gave no account functions')
    }
    return parts.accountMaker
  }

  async function addImages(
    texts: Record<string, string | null>,
    role?: string
  ): Promise<Record<string, LibraryImage>> {
    if (parts.photos !== true) {
      throw new HarnessError("ctx.photoLibrary needs the spec's photos: true")
    }
    if (parts.photoLibrary == null) {
      throw new HarnessError('The runner gave no photo library')
    }
    const { name, device } = pick(role)
    return await parts.photoLibrary.add(name, device, texts)
  }

  // Set by the first `ctx.standingKeys`; from then on nothing spends:
  let standing = false
  // Set by the first call for funds. A standing wallet never meets one: its
  // key would be escrowed, and its coins sent to the pool.
  let funded = false

  function fundsFor(name: keyof ScenarioFunds): ScenarioFunds {
    const refuse = (why: string): HarnessError =>
      new HarnessError(`ctx.${name} ${why}`)
    if (parts.cli == null) throw refuse("needs the spec's cli: true")
    if (parts.declaresFunds !== true) {
      throw refuse("needs the spec's funds: true")
    }
    if (name === 'oneRunKey' && parts.showsKeys !== true) {
      throw refuse("needs the spec's showsKeys: true")
    }
    if (standing) {
      throw refuse('is refused after ctx.standingKeys: use another scenario')
    }
    if (parts.funds == null) throw new HarnessError('The runner gave no funds')
    funded = true
    return parts.funds
  }

  const platform = (role?: string): Platform =>
    SURFACE_PLATFORM[classSurface(pick(role).deviceClass)]

  return {
    device: role => pick(role).device,
    platform,
    app(kindOrRole) {
      const kind = (APP_KINDS as readonly unknown[]).includes(kindOrRole)
        ? (kindOrRole as AppKind)
        : SURFACE_APP[classSurface(pick(kindOrRole).deviceClass)]
      const id = parts.apps[kind]
      if (id == null) throw new BlockedError(`No app id for ${kind}`)
      return id
    },
    account(role) {
      const found = parts.accounts.find(account => account.role === role)
      if (found == null) {
        throw new HarnessError(`No world account with role ${role}`)
      }
      return found
    },
    async freshAccount(options) {
      if (parts.cli == null) {
        throw new HarnessError("ctx.freshAccount needs the spec's cli: true")
      }
      return await accountMaker().freshAccount(options)
    },
    newCredentials: () => accountMaker().newCredentials(),
    async oneRunSeed(walletType) {
      if (parts.cli == null) {
        throw new HarnessError("ctx.oneRunSeed needs the spec's cli: true")
      }
      if (parts.showsKeys !== true) {
        throw new HarnessError(
          "ctx.oneRunSeed needs the spec's showsKeys: true"
        )
      }
      if (parts.oneRunSeed == null) {
        throw new HarnessError('The runner gave no one-run seeds')
      }
      return await parts.oneRunSeed(walletType)
    },
    async oneRunPrivateKey(walletType) {
      if (parts.cli == null) {
        throw new HarnessError(
          "ctx.oneRunPrivateKey needs the spec's cli: true"
        )
      }
      if (parts.showsKeys !== true) {
        throw new HarnessError(
          "ctx.oneRunPrivateKey needs the spec's showsKeys: true"
        )
      }
      if (parts.oneRunPrivateKey == null) {
        throw new HarnessError('The runner gave no one-run private keys')
      }
      return await parts.oneRunPrivateKey(walletType)
    },
    async standingKeys(walletType) {
      if (parts.cli == null) {
        throw new HarnessError("ctx.standingKeys needs the spec's cli: true")
      }
      if (parts.standingKeys == null) {
        throw new HarnessError('The runner gave no standing keys')
      }
      if (funded) {
        throw new HarnessError(
          'ctx.standingKeys is refused in a scenario that took funds: use another scenario'
        )
      }
      standing = true
      return await parts.standingKeys(walletType)
    },
    fund: async (...args) => await fundsFor('fund').fund(...args),
    lease: async (...args) => await fundsFor('lease').lease(...args),
    release: async () => {
      await fundsFor('release').release()
    },
    oneRunKey: async currency =>
      await fundsFor('oneRunKey').oneRunKey(currency),
    photoLibrary: {
      add: async (name, text, role) =>
        (await addImages({ [name]: text }, role))[name],
      addAll: addImages
    },
    stack: parts.stack,
    composition: parts.composition ?? {},
    secret(name) {
      if (!parts.declaredSecrets.includes(name)) {
        throw new HarnessError(`Secret ${name} is not in the spec's secrets`)
      }
      const value = parts.secrets[name]
      if (value == null) throw new BlockedError(`No secret ${name}`)
      return value
    },
    async cli(args, opts = {}) {
      if (parts.cli == null) {
        throw new HarnessError("ctx.cli needs the spec's cli: true")
      }
      if (standing && SPEND_COMMANDS.has(args[0])) {
        throw new HarnessError(
          `ctx.cli: ${args[0]} spends, and nothing is sent from a standing wallet`
        )
      }
      // The last one logs its session out as well:
      const ending = ['logout', 'engine-stop', 'delete-remote-account']
      if (funded && ending.includes(args[0])) {
        throw new HarnessError(
          `ctx.cli: ${args[0]} ends the session that reads the funded wallets as the scenario ends`
        )
      }
      return await callCli(parts.cli, args, opts, parts.log)
    },
    checkpoint: parts.checkpoint,
    recordScreen: parts.recordScreen,
    streamScreen: parts.streamScreen,
    runDir: parts.runDir,
    log: parts.log
  }
}
