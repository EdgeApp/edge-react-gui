import type { WorldAccount } from '../stack/world'
import type { ControlClient, StackHandle } from './control'
import type { EdgeDevice, Selector } from './device'
import type { AppKind, DeviceClass } from './e2eSpec'
import { BlockedError, HarnessError } from './result'

export interface CheckpointOptions {
  /** The selectors that must be visible. */
  expect?: Selector[]
  /** The device to check; the only device when the scenario has one. */
  role?: string
}

/** What a scenario sees: its devices, apps, accounts and stack, and checkpoints. */
export interface EdgeE2eContext {
  device: (role?: string) => EdgeDevice
  platform: (role?: string) => 'ios' | 'android'
  /** The app id of an app kind, or of the app on a device role. */
  app: (kindOrRole?: AppKind | string) => string
  /** A world account by its role in `accounts.json`. */
  account: (role: string) => WorldAccount
  stack: {
    name: string
    hosts: StackHandle['hosts']
    control: ControlClient
  }
  checkpoint: (id: string, opts?: CheckpointOptions) => Promise<void>
  log: (line: string) => void
}

export interface ContextParts {
  devices: Record<string, { device: EdgeDevice; deviceClass: DeviceClass }>
  apps: Partial<Record<AppKind, string>>
  accounts: WorldAccount[]
  stack: EdgeE2eContext['stack']
  checkpoint: EdgeE2eContext['checkpoint']
  log: (line: string) => void
}

/** For rigs and tests, which may not import `e2e/stack`. */
export type { WorldAccount }

const PLATFORM_APP: Record<'ios' | 'android', AppKind> = {
  ios: 'edge-ios',
  android: 'edge-android'
}

export function makeContext(parts: ContextParts): EdgeE2eContext {
  const roles = Object.keys(parts.devices)

  function pick(role?: string): ContextParts['devices'][string] {
    const name = role ?? (roles.length === 1 ? roles[0] : undefined)
    if (name == null) {
      throw new HarnessError(
        `Name the device role: this scenario has ${roles.join(', ')}`
      )
    }
    const found = parts.devices[name]
    if (found == null) throw new HarnessError(`No device role ${name}`)
    return found
  }

  const platform = (role?: string): 'ios' | 'android' =>
    pick(role).deviceClass === 'ios-phone' ? 'ios' : 'android'

  return {
    device: role => pick(role).device,
    platform,
    app(kindOrRole) {
      const kind =
        kindOrRole === 'edge-ios' || kindOrRole === 'edge-android'
          ? kindOrRole
          : PLATFORM_APP[platform(kindOrRole)]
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
    stack: parts.stack,
    checkpoint: parts.checkpoint,
    log: parts.log
  }
}
