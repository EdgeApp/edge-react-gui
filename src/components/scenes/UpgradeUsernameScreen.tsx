import { UpgradeUsernameScreen } from 'edge-login-ui-rn'
import * as React from 'react'

import { markAccountUpgraded } from '../../actions/RequestReviewActions'
import { useHandler } from '../../hooks/useHandler'
import { useDispatch, useSelector } from '../../types/reactRedux'
import type { EdgeAppSceneProps } from '../../types/routerTypes'
import { logActivity } from '../../util/logger'
import { logEvent } from '../../util/tracking'
import { SceneWrapper } from '../common/SceneWrapper'
import { showDevError } from '../services/AirshipInstance'

interface Props extends EdgeAppSceneProps<'upgradeUsername'> {}

export const UpgradeUsernameScene: React.FC<Props> = props => {
  const { navigation } = props
  const account = useSelector(state => state.core.account)
  const context = useSelector(state => state.core.context)
  const dispatch = useDispatch()

  const handleComplete = useHandler(() => {
    if (account.username != null)
      logActivity(`Light account backed up as: ${account.username}`)
    dispatch(markAccountUpgraded()).catch((error: unknown) => {
      showDevError(error)
    })
    navigation.goBack()
  })

  const handleLogEvent = useHandler((event, values) => {
    dispatch(logEvent(event, values))
  })

  return (
    <SceneWrapper hasHeader={false}>
      <UpgradeUsernameScreen
        account={account}
        context={context}
        onComplete={handleComplete}
        onLogEvent={handleLogEvent}
      />
    </SceneWrapper>
  )
}
