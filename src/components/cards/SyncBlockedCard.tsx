import * as React from 'react'

import { lstrings } from '../../locales/strings'
import { EdgeAnim } from '../common/EdgeAnim'
import { AlertCardUi4 } from './AlertCard'

/**
 * Explains a confirmation disabled by `useSyncBlockedSpend`: the wallet can
 * spend again once it finishes syncing. Scenes mount it only while blocked.
 */
export const SyncBlockedCard: React.FC = () => {
  return (
    <EdgeAnim
      enter={{ type: 'fadeInUp', distance: 60 }}
      exit={{ type: 'fadeOutDown' }}
    >
      <AlertCardUi4
        type="warning"
        title={lstrings.wallet_sync_blocked_title}
        body={lstrings.wallet_sync_blocked_message}
        marginRem={0.5}
      />
    </EdgeAnim>
  )
}
