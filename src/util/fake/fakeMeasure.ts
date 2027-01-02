import { act, type render } from '@testing-library/react-native'
import { View } from 'react-native'

/**
 * Answers the height of the rows a user created in a `ShareWalletList`, which
 * wait for it out of sight.
 */
export function measureCreated(
  rendered: ReturnType<typeof render>,
  height: number = 60
): void {
  const hidden = rendered
    .UNSAFE_getAllByType(View)
    .filter(view => view.props.accessibilityElementsHidden === true)
  if (hidden.length !== 1) {
    throw new Error(`Found ${hidden.length} created rows to measure, not 1`)
  }
  act(() => {
    hidden[0].props.onLayout({ nativeEvent: { layout: { height } } })
  })
}
