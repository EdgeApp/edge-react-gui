import * as React from 'react'
import { TouchableOpacity } from 'react-native'

interface Props {
  rightSide?: React.ReactNode
  onPress?: () => void
}

/**
 * Stands in for the real wallet row, which reads far more of the account than
 * a fee scene test needs. Like the real row, it ignores taps when it has no
 * press handler.
 */
export const CreateWalletSelectCryptoRow: React.FC<Props> = props => (
  <TouchableOpacity
    testID="walletRow"
    disabled={props.onPress == null}
    onPress={props.onPress}
  >
    {props.rightSide}
  </TouchableOpacity>
)
