import * as React from 'react'
import { Linking } from 'react-native'

import { LoadingSplashScreen } from '../components/progress-indicators/LoadingSplashScreen'
import { CONFIG } from '../config'
import { useAsyncValue } from '../hooks/useAsyncValue'
import { parseDeepLink } from '../util/DeepLinkParser'
import { raceTimeout, TIMED_OUT } from '../util/raceTimeout'
import { ComponentTestScreen } from './ComponentTestScreen'
import type { ComponentFixtureName } from './fixtures'

/** How long a launch waits for its link before it is a normal one. */
export const LAUNCH_LINK_TIMEOUT_MS = 3000

interface Props {
  /** The whole app below the theme: the core, and everything it loads. */
  NormalApp: React.ComponentType
}

/**
 * Chooses what a launch shows. An end-to-end test build launched with
 * `edge://e2e/component?name=…` shows that component alone, and never mounts
 * the normal app. Every other build goes straight to the normal app.
 */
export const ComponentTestGate: React.FC<Props> = props => {
  const { NormalApp } = props
  if (!CONFIG.ENABLE_E2E_STACKS) return <NormalApp />
  return <LaunchLinkGate NormalApp={NormalApp} />
}

const LaunchLinkGate: React.FC<Props> = props => {
  const { NormalApp } = props

  // It never rejects, so there is no error to handle:
  const [fixtureName] = useAsyncValue(readFixtureName)

  if (fixtureName === undefined) return <LoadingSplashScreen />
  if (fixtureName == null) return <NormalApp />
  return <ComponentTestScreen name={fixtureName} />
}

/**
 * The fixture the launch link names, or null for any other launch, one whose
 * link cannot be read or does not parse included.
 */
async function readFixtureName(): Promise<ComponentFixtureName | null> {
  try {
    const url = await raceTimeout(
      Linking.getInitialURL(),
      LAUNCH_LINK_TIMEOUT_MS
    )
    if (url === TIMED_OUT) throw new Error('timed out')
    if (url == null) return null
    const link = parseDeepLink(url)
    return link.type === 'e2eComponent' ? link.name : null
  } catch (error: unknown) {
    console.warn('ComponentTestGate: launch link not used', String(error))
    return null
  }
}
