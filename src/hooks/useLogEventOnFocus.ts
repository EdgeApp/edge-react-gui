import { useFocusEffect } from '@react-navigation/native'
import * as React from 'react'

import { useDispatch } from '../types/reactRedux'
import { logEvent, type TrackingEventName } from '../util/tracking'

/**
 * Logs a tracking event once each time the scene gains focus. Re-renders
 * while the scene stays focused log nothing more.
 */
export const useLogEventOnFocus = (event: TrackingEventName): void => {
  const dispatch = useDispatch()
  useFocusEffect(
    React.useCallback(() => {
      dispatch(logEvent(event))
    }, [dispatch, event])
  )
}
