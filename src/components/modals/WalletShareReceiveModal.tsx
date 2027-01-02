import type { EdgePendingWalletShare } from 'edge-core-js'
import * as React from 'react'
import { ActivityIndicator, View } from 'react-native'
import type { AirshipBridge } from 'react-native-airship'

import { useHandler } from '../../hooks/useHandler'
import { useWatch } from '../../hooks/useWatch'
import { lstrings } from '../../locales/strings'
import { useSelector } from '../../types/reactRedux'
import { isShareClosedError } from '../../util/walletShareErrors'
import { AnimatedHeight } from '../common/AnimatedHeight'
import { CrossFade } from '../common/CrossFade'
import {
  DEFAULT_ANIMATION_DURATION_MS,
  EdgeAnim,
  fadeOut
} from '../common/EdgeAnim'
import { EdgeTouchableOpacity } from '../common/EdgeTouchableOpacity'
import { showError } from '../services/AirshipInstance'
import { cacheStyles, type Theme, useTheme } from '../services/ThemeContext'
import { CLOSE_BUTTON_PADDING, SharePartyText } from '../text/SharePartyText'
import { EdgeText, Paragraph } from '../themed/EdgeText'
import { ModalTitle } from '../themed/ModalParts'
import { QrCode } from '../themed/QrCode'
import { EdgeModal } from './EdgeModal'

interface Props {
  /**
   * Resolves to the received wallet ids, `editNickname` to rename and start
   * over, or undefined if nothing arrived.
   */
  bridge: AirshipBridge<string[] | 'editNickname' | undefined>
  pending: EdgePendingWalletShare
  /**
   * Show the lobby link as a QR while waiting. False for the accept-offer
   * flow, where the other side already has the link and we only wait.
   */
  showQr?: boolean
  /** The name this device is receiving under, shown so it can be fixed. */
  nickname: string
  onEditNickname: () => void
}

/**
 * Waits on a pending share from the receiving side. Shows the QR until the
 * sharer picks it up, then a spinner until the keys land.
 */
export const WalletShareReceiveModal: React.FC<Props> = props => {
  const { bridge, pending, showQr = true, nickname, onEditNickname } = props
  const theme = useTheme()
  const styles = getStyles(theme)

  const isLoggedIn = useSelector(state => state.core.account.loggedIn)
  const state = useWatch(pending, 'state')
  const receivedWalletIds = useWatch(pending, 'receivedWalletIds')

  React.useEffect(() => {
    switch (state) {
      case 'done':
        bridge.resolve(receivedWalletIds ?? [])
        break
      case 'error':
        // A logout ends the share too, but the login screen is no place for it:
        if (isLoggedIn) showError(pending.error)
        bridge.resolve(undefined)
        break
      case 'closed':
        // Only our own cancel closes a share, so there is nothing to report:
        bridge.resolve(undefined)
        break
      case 'pending':
      case 'started':
        break
    }
  }, [bridge, isLoggedIn, pending, receivedWalletIds, state])

  // A logout takes every sheet away, whatever the share is doing:
  React.useEffect(
    () =>
      bridge.on('clear', () => {
        bridge.resolve(undefined)
      }),
    [bridge]
  )

  const handleCancel = useHandler(() => {
    // Core closes the share at once, and the effect above closes the sheet.
    // If the keys are already being saved it refuses instead, so the sheet
    // stays to show how the share ends. Any other failure is the server's, and
    // the share is over on this side whether or not that hears it:
    pending.cancelRequest().then(
      () => {
        bridge.resolve(undefined)
      },
      (error: unknown) => {
        if (!isShareClosedError(error)) bridge.resolve(undefined)
      }
    )
  })

  const waiting = state !== 'pending' || !showQr

  return (
    <EdgeModal
      bridge={bridge}
      title={
        <ModalTitle paddingRem={CLOSE_BUTTON_PADDING}>
          <SharePartyText
            template={lstrings.wallet_share_receive_title_1s}
            name={nickname}
            fallbackTemplate={lstrings.wallet_share_receive_title}
          />
        </ModalTitle>
      }
      onCancel={handleCancel}
    >
      <AnimatedHeight>
        <View style={styles.statusContainer}>
          <CrossFade
            activeKey={waiting ? 'spinner' : 'qr'}
            duration={DEFAULT_ANIMATION_DURATION_MS}
          >
            <View key="qr" style={styles.centered}>
              <QrCode data={pending.uri} marginRem={0.5} />
            </View>
            <View key="spinner" style={styles.centered}>
              <ActivityIndicator color={theme.iconTappable} size="large" />
              <Paragraph center>
                {lstrings.wallet_share_receive_waiting}
              </Paragraph>
            </View>
          </CrossFade>
        </View>
        {waiting ? null : (
          <EdgeAnim exit={fadeOut}>
            <View style={styles.nicknameContainer}>
              <EdgeTouchableOpacity
                accessibilityHint={lstrings.wallet_share_nickname_title}
                onPress={onEditNickname}
                testID="walletShareReceiveNickname"
              >
                <EdgeText style={styles.nickname}>{nickname}</EdgeText>
              </EdgeTouchableOpacity>
            </View>
            <Paragraph center>
              {lstrings.wallet_share_receive_instructions}
            </Paragraph>
          </EdgeAnim>
        )}
      </AnimatedHeight>
    </EdgeModal>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  statusContainer: {
    // QrCode sizes itself from its container's height:
    height: theme.rem(16)
  },
  centered: {
    alignItems: 'center',
    flex: 1,
    justifyContent: 'center'
  },
  nicknameContainer: {
    alignItems: 'center',
    marginBottom: theme.rem(0.5)
  },
  nickname: {
    color: theme.textLink,
    fontFamily: theme.fontFaceMedium
  }
}))
