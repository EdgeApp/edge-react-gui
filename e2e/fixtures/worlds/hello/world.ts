import type { WorldSpec } from '../../../core/worlds'

/**
 * One account with an empty Bitcoin and an empty Ethereum wallet.
 * Its username, password and PIN are fixture data: the account exists only
 * on test stacks, and no one funds its wallets.
 */
export const world: WorldSpec = {
  accounts: [
    {
      role: 'user',
      username: 'e2e-hello-user',
      password: 'Hello-Fixture-Pass-2026',
      pin: '2580',
      ipValidation: 'bypass',
      wallets: [
        { type: 'wallet:bitcoin', name: 'My Bitcoin' },
        { type: 'wallet:ethereum', name: 'My Ethereum' }
      ]
    }
  ]
}
