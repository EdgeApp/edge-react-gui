import {
  asMaybeWalletShareNoAnswerError,
  type EdgeAccount,
  type EdgeWalletShareDetails
} from 'edge-core-js'
import * as React from 'react'
import { ActivityIndicator, View } from 'react-native'
import type { AirshipBridge } from 'react-native-airship'
import Animated, { ReduceMotion } from 'react-native-reanimated'
import { sprintf } from 'sprintf-js'

import { useHandler } from '../../hooks/useHandler'
import { lstrings } from '../../locales/strings'
import { config } from '../../theme/appConfig'
import { ModalButtons } from '../buttons/ModalButtons'
import { AnimatedHeight } from '../common/AnimatedHeight'
import { FadeOnChange } from '../common/FadeOnChange'
import { showError } from '../services/AirshipInstance'
import { cacheStyles, type Theme, useTheme } from '../services/ThemeContext'
import { CLOSE_BUTTON_PADDING, SharePartyText } from '../text/SharePartyText'
import { Paragraph } from '../themed/EdgeText'
import { ModalTitle } from '../themed/ModalParts'
import { EdgeModal } from './EdgeModal'

/** What a request asks for, once we know that we can share it. */
export interface WalletShareTarget {
  kind: 'currency' | 'storage'
  lobbyId: string
  walletType: string
}

interface Props {
  /** Resolves to what the other device wants, or undefined if we cannot. */
  bridge: AirshipBridge<WalletShareTarget | undefined>
  account: EdgeAccount
  lobbyId: string
  /** Who is asking, '' when they gave no name. */
  counterpartyName: string
}

type Status = 'connecting' | 'noAnswer' | 'unsupported' | 'invalid'

/**
 * Asks the other device which wallets it wants, since its link does not say.
 */
export const WalletShareConnectModal: React.FC<Props> = props => {
  const { bridge, account, lobbyId, counterpartyName } = props
  const theme = useTheme()
  const styles = getStyles(theme)

  const [status, setStatus] = React.useState<Status>('connecting')

  // Once the sheet is closed, nobody waits for an answer:
  const isClosed = React.useRef(false)
  const close = (target?: WalletShareTarget): void => {
    isClosed.current = true
    bridge.resolve(target)
  }

  const handleDetails = useHandler((details: EdgeWalletShareDetails) => {
    if (isClosed.current) return
    const { kind, lobbyId, walletType } = details
    switch (kind) {
      case 'currency':
      case 'storage':
        close({ kind, lobbyId, walletType })
        break
      case 'unsupported':
        setStatus('unsupported')
        break
      case 'malformed':
      case 'reserved':
        setStatus('invalid')
        break
    }
  })
  const handleError = useHandler((error: unknown) => {
    if (isClosed.current) return
    if (asMaybeWalletShareNoAnswerError(error) != null) {
      setStatus('noAnswer')
      return
    }
    showError(error)
    close()
  })

  React.useEffect(() => {
    if (status !== 'connecting') return
    account.fetchWalletShareDetails(lobbyId).then(handleDetails, handleError)
  }, [account, handleDetails, handleError, lobbyId, status])

  const handleCancel = useHandler(() => {
    close()
  })
  // This returns no promise, which would swap the label for a spinner:
  const handleRetry = useHandler(() => {
    setStatus('connecting')
  })

  return (
    <EdgeModal
      bridge={bridge}
      title={
        <ModalTitle paddingRem={CLOSE_BUTTON_PADDING}>
          <SharePartyText
            template={lstrings.wallet_share_connect_title_1s}
            name={counterpartyName}
            fallbackTemplate={lstrings.wallet_share_connect_title}
          />
        </ModalTitle>
      }
      onCancel={handleCancel}
    >
      <AnimatedHeight reduceMotion={ReduceMotion.Never}>
        <FadeOnChange value={status} shouldFade={isOther}>
          {(status, { pointerEvents, style }) => (
            <Animated.View pointerEvents={pointerEvents} style={style}>
              {status === 'connecting' ? (
                <View style={styles.waiting}>
                  <ActivityIndicator color={theme.iconTappable} size="large" />
                  <Paragraph center>
                    {lstrings.wallet_share_connect_waiting}
                  </Paragraph>
                </View>
              ) : (
                <>
                  <Paragraph>{getMessage(status)}</Paragraph>
                  <ModalButtons
                    primary={
                      status === 'noAnswer'
                        ? {
                            label: lstrings.wallet_share_connect_retry,
                            onPress: handleRetry
                          }
                        : { label: lstrings.string_ok, onPress: handleCancel }
                    }
                  />
                </>
              )}
            </Animated.View>
          )}
        </FadeOnChange>
      </AnimatedHeight>
    </EdgeModal>
  )
}

const isOther = (a: Status, b: Status): boolean => a !== b

const getMessage = (status: Exclude<Status, 'connecting'>): string => {
  switch (status) {
    case 'noAnswer':
      return lstrings.wallet_share_connect_no_answer
    case 'unsupported':
      return sprintf(
        lstrings.wallet_share_connect_unsupported_1s,
        config.appName
      )
    case 'invalid':
      return lstrings.wallet_share_invalid_link
  }
}

const getStyles = cacheStyles((theme: Theme) => ({
  waiting: {
    alignItems: 'center',
    paddingVertical: theme.rem(1)
  }
}))
