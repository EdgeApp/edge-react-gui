import { ErrorBoundary } from '@sentry/react-native'
import { LoginUiProvider } from 'edge-login-ui-rn'
import * as React from 'react'
import BootSplash from 'react-native-bootsplash'
import {
  KeyboardAwareScrollView,
  KeyboardProvider
} from 'react-native-keyboard-controller'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

import { DotsBackground } from '../components/common/DotsBackground'
import { SectionHeader } from '../components/common/SectionHeader'
import { LoadingSplashScreen } from '../components/progress-indicators/LoadingSplashScreen'
import { CrashScene } from '../components/scenes/CrashScene'
import { useTheme } from '../components/services/ThemeContext'
import { type ComponentFixtureName, componentFixtures } from './fixtures'

interface Props {
  name: ComponentFixtureName
}

/**
 * One fixture by itself, with no core, login or account behind it.
 * `LoginUiProvider` is here only so the login UI's components wear the app's
 * theme, as users see them.
 */
export const ComponentTestScreen: React.FC<Props> = props => {
  const { name } = props
  const theme = useTheme()
  const insets = useSafeAreaInsets()
  const Fixture = componentFixtures[name]
  const contentStyle = React.useMemo(
    () => ({
      paddingTop: insets.top,
      paddingBottom: insets.bottom,
      paddingLeft: insets.left,
      paddingRight: insets.right
    }),
    [insets.top, insets.bottom, insets.left, insets.right]
  )

  return (
    <LoginUiProvider
      // @ts-expect-error - the app's Theme is a superset of login-ui's,
      // and the provider merges it over its own defaults at runtime.
      themeOverride={theme}
    >
      <KeyboardProvider statusBarTranslucent>
        <DotsBackground />
        {/* A fixture that crashes shows its crash, not a stuck splash: */}
        <ErrorBoundary
          fallback={
            <>
              <CrashScene />
              <SplashHider />
            </>
          }
        >
          <React.Suspense fallback={<LoadingSplashScreen />}>
            <KeyboardAwareScrollView
              bottomOffset={theme.rem(2.75)}
              contentContainerStyle={contentStyle}
              keyboardShouldPersistTaps="handled"
            >
              {/* `componentTitleOf` in e2e/core/componentLink.ts looks for it: */}
              <SectionHeader leftTitle={`Component test: ${name}`} />
              <Fixture />
            </KeyboardAwareScrollView>
            <SplashHider />
          </React.Suspense>
        </ErrorBoundary>
      </KeyboardProvider>
    </LoginUiProvider>
  )
}

/**
 * Hides the native splash. It sits beside the fixture, inside the `Suspense`,
 * so its effect runs only once the fixture has loaded and mounted, or beside
 * the crash screen of a fixture that could not.
 */
const SplashHider: React.FC = () => {
  React.useEffect(() => {
    BootSplash.hide({ fade: true }).catch((error: unknown) => {
      console.warn('ComponentTestScreen: splash not hidden', String(error))
    })
  }, [])
  return null
}
