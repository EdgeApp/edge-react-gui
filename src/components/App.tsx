import '@ethersproject/shims'

import { ErrorBoundary, type Scope, wrap } from '@sentry/react-native'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import * as React from 'react'
import { StyleSheet } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { ReducedMotionConfig, ReduceMotion } from 'react-native-reanimated'
import { SafeAreaProvider } from 'react-native-safe-area-context'

import { useHandler } from '../hooks/useHandler'
import { ComponentTestGate } from '../testing/ComponentTestGate'
import { getTestAnimationsMode } from '../util/testAnimations'
import { CrashScene } from './scenes/CrashScene'
import { EdgeCoreManager } from './services/EdgeCoreManager'
import { QuickActionsManager } from './services/QuickActionsManager'
import { StatusBarManager } from './services/StatusBarManager'
import { ThemeProvider } from './services/ThemeContext'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 2,
      refetchOnWindowFocus: false
    }
  }
})

// Automated UI runs finish Reanimated loops (shimmers, chart pulses) after
// one cycle so the screen can settle between steps:
const testAnimationsMode = getTestAnimationsMode()

const MainApp: React.FC = () => {
  const handleBeforeCapture = useHandler((scope: Scope) => {
    scope.setLevel('fatal')
    scope.setTag('handled', false)
  })

  return (
    <QueryClientProvider client={queryClient}>
      <SafeAreaProvider>
        <ThemeProvider>
          <GestureHandlerRootView style={StyleSheet.absoluteFill}>
            {testAnimationsMode == null ? null : (
              <ReducedMotionConfig mode={ReduceMotion.Always} />
            )}
            <ErrorBoundary
              beforeCapture={handleBeforeCapture}
              fallback={<CrashScene />}
            >
              <StatusBarManager />
              <QuickActionsManager />
              <ComponentTestGate NormalApp={EdgeCoreManager} />
            </ErrorBoundary>
          </GestureHandlerRootView>
        </ThemeProvider>
      </SafeAreaProvider>
    </QueryClientProvider>
  )
}

export const App = wrap(MainApp)
