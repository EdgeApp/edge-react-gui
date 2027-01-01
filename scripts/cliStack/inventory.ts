/**
 * Every CLI command, and what proves it: a group of this suite, or, for one
 * no group can run on a stack, what proves it today.
 */
import fs from 'fs'
import path from 'path'

import type { Group } from './groups'

interface Ownership {
  proves: string[]
  /** Commands a stack can only refuse. */
  refuses?: string[]
  /**
   * How far the proof of a command goes, when that is not the whole command.
   * The table has it in brackets after the group.
   */
  notes?: Record<string, string>
}

/** Which group proves which command. A group's own claims must equal its row. */
export const OWNERS: Record<string, Ownership> = {
  engine: {
    proves: [
      'currency-configs',
      'engine-config',
      'engine-sessions',
      'engine-status',
      'engine-stop',
      'help',
      'touch',
      'username-available'
    ],
    notes: {
      touch: 'only that it answers the session: not that it puts off a logout'
    }
  },
  accounts: {
    proves: [
      'account-info',
      'change-password',
      'change-username',
      'check-password',
      'check-password-rules',
      'create-account',
      'delete-remote-account',
      'fetch-login-messages',
      'fix-username',
      'forget-account',
      'get-login-key',
      'local-users',
      'login-with-key',
      'login-with-password',
      'logout'
    ],
    refuses: ['delete-password']
  },
  pinRecovery: {
    proves: [
      'change-pin',
      'change-recovery',
      'check-pin',
      'delete-pin',
      'delete-recovery',
      'fetch-recovery-questions',
      'get-pin',
      'login-with-pin',
      'login-with-recovery'
    ]
  },
  twoFactor: {
    proves: [
      'approve-voucher',
      'cancel-otp-reset',
      'disable-otp',
      'enable-otp',
      'otp-key',
      'pending-vouchers',
      'reject-voucher',
      'repair-otp'
    ],
    refuses: ['request-otp-reset'],
    notes: {
      'cancel-otp-reset':
        'only that it leaves 2FA as it was: a stack has no reset to cancel'
    }
  },
  edgeLogin: {
    proves: [
      'approve-login-request',
      'cancel-request',
      'fetch-lobby',
      'poll-edge-login',
      'request-edge-login'
    ]
  },
  wallets: {
    proves: [
      'all-keys',
      'balance-map',
      'change-paused',
      'change-wallet-states',
      'create-currency-wallet',
      'create-currency-wallets',
      'create-wallet',
      'currency-wallets',
      'dump-data',
      'export-prefs',
      'get-addresses',
      'get-display-private-key',
      'get-display-public-key',
      'get-num-transactions',
      'get-raw-private-key',
      'get-raw-public-key',
      'get-transactions',
      'get-wallet-info',
      'list-splittable-wallet-types',
      'rename-wallet',
      'resync-blockchain',
      'wait-for-all-wallets',
      'wallet-info'
    ],
    notes: {
      'resync-blockchain':
        'only that it answers and the addresses stay: not that the wallet scans again'
    }
  },
  walletData: {
    proves: [
      'change-enabled-token-ids',
      'delete-item',
      'delete-store',
      'get-item',
      'list-item-ids',
      'list-store-ids',
      'local-settings',
      'set-fiat-currency-code',
      'set-item',
      'sync',
      'wallet-sync',
      'wallet-tokens'
    ]
  },
  ratesUris: {
    proves: ['encode-uri', 'parse-uri', 'rates-query', 'rates-usd-to-native']
  },
  refusals: { proves: [] },
  processes: { proves: ['subscribe'] },
  admin: {
    proves: [
      'admin-auth-request',
      'admin-fetch-lobby-request',
      'admin-hash-username',
      'admin-lobby-handle-delete',
      'admin-make-lobby',
      'admin-repo-delete',
      'admin-repo-get',
      'admin-repo-list',
      'admin-repo-set',
      'admin-send-lobby-reply',
      'admin-sync-repo',
      'sign-bytes'
    ],
    refuses: ['fetch-challenge']
  }
}

interface NotRun {
  reason: string
  /** Files that prove it today, from the repository's root. */
  proven: string[]
  /**
   * How far that proof goes, when it is not the whole command. The table has
   * it in brackets after the files.
   */
  note?: string
}

const FAKE_SUITE = 'scripts/testCliFake.ts'
const unit = (name: string): string => `src/__tests__/cli/${name}.test.ts`

const spends: NotRun = {
  reason: 'Spends, or needs funds',
  proven: [unit('spendHandlers')]
}
const needsTransaction: NotRun = {
  reason: 'Needs a transaction',
  proven: [unit('saveTxHandlers')]
}
const needsHandle: NotRun = {
  reason: 'Its handle comes from a spend or a swap',
  proven: [unit('routeHelpers')]
}

/** Commands no group runs. */
export const NOT_RUN: Record<string, NotRun> = {
  accelerate: spends,
  'broadcast-tx': spends,
  'make-spend': spends,
  'save-tx': spends,
  'sign-tx': spends,
  spend: spends,
  'spend-max': {
    reason: spends.reason,
    proven: [unit('spendHandlers'), FAKE_SUITE],
    note: 'only its handler and the refusals'
  },
  'get-max-spendable': {
    reason: 'Needs funds to mean anything',
    proven: [FAKE_SUITE],
    note: 'only that it answers for an empty wallet, and its refusals'
  },
  'save-tx-action': needsTransaction,
  'save-tx-metadata': needsTransaction,
  'sweep-private-keys': {
    reason: 'Moves funds',
    proven: [FAKE_SUITE],
    note: 'only its refusals'
  },
  'fetch-swap-quotes': {
    reason: 'Asks production servers for quotes',
    proven: [unit('fetchSwapQuotes')]
  },
  'approve-swap-quote': {
    reason: 'Needs a quote from production servers',
    proven: [unit('swapApprove')]
  },
  'close-swap-quote': {
    reason: 'Needs a quote from production servers',
    proven: [unit('swapApprove')]
  },
  'swap-quote-get': {
    reason: 'Needs a quote from production servers',
    proven: [FAKE_SUITE],
    note: 'only its refusal'
  },
  'object-delete': needsHandle,
  'object-get': needsHandle,
  'get-payment-protocol-info': {
    reason: "Needs a merchant's payment request",
    proven: [FAKE_SUITE],
    note: 'only its refusal'
  },
  split: {
    reason: 'Guarded with the spending commands',
    proven: [FAKE_SUITE],
    note: 'only an empty list and a refusal, not a split'
  }
}

/** Whether two lists have the same names, in any order. */
export const sameNames = (a: string[], b: string[]): boolean =>
  JSON.stringify([...a].sort()) === JSON.stringify([...b].sort())

/**
 * What is wrong with the list: a command nobody accounts for, one accounted
 * for twice, one the CLI does not have, a note on one its group does not
 * prove, a file that is gone, a group with no row or no file, or one whose
 * claims are not its row.
 */
export function inventoryProblems(
  commands: string[],
  groups: Group[],
  root: string
): string[] {
  const problems: string[] = []
  const claims = new Map<string, string[]>()
  const claim = (command: string, by: string): void => {
    claims.set(command, [...(claims.get(command) ?? []), by])
  }
  for (const [name, row] of Object.entries(OWNERS)) {
    const { proves, refuses = [], notes = {} } = row
    for (const command of [...proves, ...refuses]) claim(command, name)
    for (const command of Object.keys(notes)) {
      if (!proves.includes(command)) {
        problems.push(
          `${name} has a note on ${command}, which it does not prove`
        )
      }
    }
  }
  for (const [command, { proven }] of Object.entries(NOT_RUN)) {
    claim(command, 'NOT_RUN')
    for (const file of proven) {
      if (!fs.existsSync(path.join(root, file))) {
        problems.push(`${command}: ${file} does not exist`)
      }
    }
  }
  for (const command of commands) {
    if (!claims.has(command))
      problems.push(`${command} is accounted for nowhere`)
  }
  for (const [command, by] of claims) {
    if (!commands.includes(command)) {
      problems.push(`${command} (${by.join(', ')}) is no command of the CLI`)
    }
    if (by.length > 1) {
      problems.push(`${command} is accounted for twice: ${by.join(', ')}`)
    }
  }
  for (const name of Object.keys(OWNERS)) {
    if (!groups.some(group => group.name === name)) {
      problems.push(`${name} has no file in groups/`)
    }
  }
  for (const group of groups) {
    const row = OWNERS[group.name]
    if (row == null) problems.push(`${group.name} has no row in OWNERS`)
    else if (
      !sameNames(group.proves, row.proves) ||
      !sameNames(Object.keys(group.refuses), row.refuses ?? [])
    ) {
      problems.push(`${group.name} does not claim exactly its row in OWNERS`)
    }
  }
  return problems
}

/** The table `--list` prints, and README.md holds, in Markdown. */
export function inventoryTable(groups: Group[]): string {
  const rows = new Map<string, string>()
  for (const [name, row] of Object.entries(OWNERS)) {
    const { proves, refuses = [], notes = {} } = row
    for (const command of proves) {
      const note = notes[command]
      rows.set(command, `\`${name}\`${note == null ? '' : ` (${note})`}`)
    }
    for (const command of refuses) {
      const why = groups.find(group => group.name === name)?.refuses[command]
      rows.set(
        command,
        `\`${name}\`, only refused${why == null ? '' : `: ${why}`}`
      )
    }
  }
  for (const [command, { reason, proven, note }] of Object.entries(NOT_RUN)) {
    const files = proven.map(file => `\`${file}\``).join(', ')
    rows.set(
      command,
      `Not run. ${reason}. Proven by ${files}${
        note == null ? '' : ` (${note})`
      }`
    )
  }
  return [
    '| Command | What proves it |',
    '| --- | --- |',
    ...[...rows]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([command, by]) => `| \`${command}\` | ${by} |`)
  ].join('\n')
}
