import type { WorldSpec } from '../../../core/worlds'

/**
 * Three accounts, each with an empty Bitcoin wallet named for it, so a screen
 * shows whose it is. Only `pin` has a PIN; the others sign in by password.
 * Their names, passwords and PIN are fixture data: the accounts exist only on
 * test stacks, and no one funds their wallets.
 */
export const world: WorldSpec = {
  accounts: [
    {
      role: 'pin',
      username: 'e2e-three-pin',
      password: 'Three-Pin-Fixture-2026',
      pin: '3690',
      ipValidation: 'bypass',
      wallets: [{ type: 'wallet:bitcoin', name: 'Pin Bitcoin' }]
    },
    {
      role: 'second',
      username: 'e2e-three-second',
      password: 'Three-Second-Fixture-2026',
      ipValidation: 'bypass',
      wallets: [{ type: 'wallet:bitcoin', name: 'Second Bitcoin' }]
    },
    {
      role: 'third',
      username: 'e2e-three-third',
      password: 'Three-Third-Fixture-2026',
      ipValidation: 'bypass',
      wallets: [{ type: 'wallet:bitcoin', name: 'Third Bitcoin' }]
    }
  ]
}
