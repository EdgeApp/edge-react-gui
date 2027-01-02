import { act, type render } from '@testing-library/react-native'
import { View } from 'react-native'
import { FlatList } from 'react-native-gesture-handler'

type Rendered = ReturnType<typeof render>

/**
 * Answers the height of the rows a user created in a `ShareWalletList`, which
 * wait for it out of sight.
 */
export function measureCreated(rendered: Rendered, height: number = 60): void {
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

/**
 * The height that the row around this text has reached in a `ShareWalletList`,
 * or undefined if it does not stretch in.
 */
export function getRowHeight(
  text: ReturnType<Rendered['getByText']>
): number | undefined {
  let node = text.parent
  while (node != null && node.type !== FlatList) {
    const height = node.props.jestAnimatedStyle?.value.height
    if (height != null) return height
    node = node.parent
  }
}
