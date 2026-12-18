import { useFocusEffect } from '@react-navigation/native'
import * as React from 'react'

import { useDispatch, useSelector, useStore } from '../types/reactRedux'
import type { LinkPromo, LinkPromoTab } from '../types/types'
import { logEvent, type TrackingEventName } from '../util/tracking'

/**
 * Logs a tracking event once each time the scene gains focus, and once more
 * when a promo link for the scene's tab lands while it is already focused, so
 * the new promo gets its own event. Re-renders log nothing more.
 */
export const useLogEventOnFocus = (
  event: TrackingEventName,
  tab: LinkPromoTab
): void => {
  const dispatch = useDispatch()
  const store = useStore()
  const linkPromo = useSelector(state => state.linkPromo)

  const isFocused = React.useRef(false)
  // The promo the last event carried. Every link stores a fresh object, so
  // identity tells a new link from one already logged:
  const loggedPromo = React.useRef<LinkPromo | null>(null)

  useFocusEffect(
    React.useCallback(() => {
      isFocused.current = true
      loggedPromo.current = store.getState().linkPromo
      dispatch(logEvent(event))
      return () => {
        isFocused.current = false
      }
    }, [dispatch, event, store])
  )

  React.useEffect(() => {
    if (linkPromo == null || linkPromo.tab !== tab) return
    if (!isFocused.current || linkPromo === loggedPromo.current) return
    loggedPromo.current = linkPromo
    dispatch(logEvent(event))
  }, [dispatch, event, linkPromo, tab])
}
