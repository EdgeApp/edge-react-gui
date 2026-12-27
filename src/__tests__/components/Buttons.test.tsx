import { describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, render } from '@testing-library/react-native'
import type { Mock } from 'jest-mock' // Import Mock type from jest-mock if needed
import * as React from 'react'
import { View } from 'react-native'
import FastImage from 'react-native-fast-image'

import { ButtonsView } from '../../components/buttons/ButtonsView'
import { EdgeButton } from '../../components/buttons/EdgeButton'
import { EdgeText } from '../../components/themed/EdgeText'
import { FakeProviders } from '../../util/fake/FakeProviders'

const testIconUri =
  'https://content.edge.app/currencyIconsV3/bitcoin/bitcoin.png'

describe('Buttons', () => {
  it('should render simple loose buttons', () => {
    const rendered = render(
      <FakeProviders>
        <EdgeButton label="Primary" type="primary" />
        <EdgeButton label="Secondary" type="secondary" />
        <EdgeButton label="Tertiary" type="tertiary" />
        <EdgeButton label="Primary (mini)" type="primary" mini />
        <EdgeButton label="Secondary (mini)" type="secondary" mini />
        <EdgeButton label="Tertiary (mini)" type="tertiary" mini />
      </FakeProviders>
    )
    expect(rendered.toJSON()).toMatchSnapshot()
  })

  it('should render spinning buttons', () => {
    const rendered = render(
      <FakeProviders>
        <EdgeButton label="Primary" type="primary" spinner />
        <EdgeButton label="Secondary" type="secondary" spinner />
        <EdgeButton label="Tertiary" type="tertiary" spinner />
        <EdgeButton label="Primary (mini)" type="primary" mini spinner />
        <EdgeButton label="Secondary (mini)" type="secondary" mini spinner />
        <EdgeButton label="Tertiary (mini)" type="tertiary" mini spinner />
      </FakeProviders>
    )
    expect(rendered.toJSON()).toMatchSnapshot()
  })

  it('should render with child icons', () => {
    const icon = <FastImage source={{ uri: testIconUri }} />

    const rendered = render(
      <FakeProviders>
        <EdgeButton label="Primary" type="primary">
          {icon}
        </EdgeButton>
        <EdgeButton label="Secondary" type="secondary">
          {icon}
        </EdgeButton>
        <EdgeButton label="Tertiary" type="tertiary">
          {icon}
        </EdgeButton>
        <EdgeButton label="Primary (mini)" type="primary" mini>
          {icon}
        </EdgeButton>
        <EdgeButton label="Secondary (mini)" type="secondary" mini>
          {icon}
        </EdgeButton>
        <EdgeButton label="Tertiary (mini)" type="tertiary" mini>
          {icon}
        </EdgeButton>

        <EdgeButton label="Primary" type="primary" spinner>
          {icon}
        </EdgeButton>
        <EdgeButton label="Secondary" type="secondary" spinner>
          {icon}
        </EdgeButton>
        <EdgeButton label="Tertiary" type="tertiary" spinner>
          {icon}
        </EdgeButton>
        <EdgeButton label="Primary (mini)" type="primary" mini spinner>
          {icon}
        </EdgeButton>
        <EdgeButton label="Secondary (mini)" type="secondary" mini spinner>
          {icon}
        </EdgeButton>
        <EdgeButton label="Tertiary (mini)" type="tertiary" mini spinner>
          {icon}
        </EdgeButton>
      </FakeProviders>
    )
    expect(rendered.toJSON()).toMatchSnapshot()
  })

  it('should handle press events', async () => {
    const mockOnPress: Mock<() => void | Promise<void>> = jest.fn()

    // Press enabled
    const rendered = render(
      <FakeProviders>
        <EdgeButton testID="button" onPress={mockOnPress}>
          <EdgeText>Press Me</EdgeText>
        </EdgeButton>
      </FakeProviders>
    )

    const node = rendered.getByTestId('button')
    fireEvent.press(node)
    expect(mockOnPress).toHaveBeenCalled()
  })

  it('should ignore presses when disabled', () => {
    const mockOnPress: Mock<() => void> = jest.fn()
    const rendered = render(
      <FakeProviders>
        <EdgeButton testID="button" disabled onPress={mockOnPress} />
      </FakeProviders>
    )

    fireEvent.press(rendered.getByTestId('button'))
    expect(mockOnPress).not.toHaveBeenCalled()
  })

  it('should call only onDisabledPress when disabled', () => {
    const mockOnPress: Mock<() => void> = jest.fn()
    const mockOnDisabledPress: Mock<() => void> = jest.fn()
    const rendered = render(
      <FakeProviders>
        <EdgeButton
          testID="button"
          disabled
          onDisabledPress={mockOnDisabledPress}
          onPress={mockOnPress}
        />
      </FakeProviders>
    )

    fireEvent.press(rendered.getByTestId('button'))
    expect(mockOnDisabledPress).toHaveBeenCalledTimes(1)
    expect(mockOnPress).not.toHaveBeenCalled()
  })

  it('should take disabled presses in the margin on Android', () => {
    const mockOnDisabledPress: Mock<() => void> = jest.fn()
    const rendered = render(
      <FakeProviders>
        <EdgeButton
          testID="button"
          disabled
          layout="column"
          onDisabledPress={mockOnDisabledPress}
        />
      </FakeProviders>
    )

    // Android skips the button's own hitSlop while it is announced as disabled,
    // so a native child has to cover the same area:
    const button = rendered.getByTestId('button')
    const [touchArea] = button.findAll(
      node =>
        node !== button &&
        typeof node.type === 'string' &&
        node.props.hitSlop != null
    )
    expect(touchArea.props.hitSlop).toEqual(button.props.hitSlop)
    expect(touchArea.props.collapsable).toBe(false)

    fireEvent.press(touchArea)
    expect(mockOnDisabledPress).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['disabled', true, undefined, true],
    ['disabled with onDisabledPress', true, () => {}, true],
    ['enabled with onDisabledPress', false, () => {}, false]
  ])(
    'should announce its state when %s',
    (_name, disabled, onDisabledPress, expected) => {
      const rendered = render(
        <FakeProviders>
          <EdgeButton
            testID="button"
            disabled={disabled}
            onDisabledPress={onDisabledPress}
            onPress={() => {}}
          />
        </FakeProviders>
      )
      const { accessibilityState } = rendered.getByTestId('button').props
      expect(accessibilityState.disabled).toBe(expected)
    }
  )

  it('should ignore disabled presses while onPress is running', async () => {
    let finishPress = (): void => {}
    const handlePress = async (): Promise<void> => {
      await new Promise<void>(resolve => {
        finishPress = resolve
      })
    }
    const mockOnDisabledPress: Mock<() => void> = jest.fn()
    const renderButton = (disabled: boolean): React.ReactElement => (
      <FakeProviders>
        <EdgeButton
          testID="button"
          disabled={disabled}
          onDisabledPress={mockOnDisabledPress}
          onPress={handlePress}
        />
      </FakeProviders>
    )
    const rendered = render(renderButton(false))
    fireEvent.press(rendered.getByTestId('button'))
    rendered.rerender(renderButton(true))

    fireEvent.press(rendered.getByTestId('button'))
    expect(mockOnDisabledPress).not.toHaveBeenCalled()

    await act(async () => {
      finishPress()
    })
    fireEvent.press(rendered.getByTestId('button'))
    expect(mockOnDisabledPress).toHaveBeenCalledTimes(1)
  })

  it('should call only onPress when enabled', () => {
    const mockOnPress: Mock<() => void> = jest.fn()
    const mockOnDisabledPress: Mock<() => void> = jest.fn()
    const rendered = render(
      <FakeProviders>
        <EdgeButton
          testID="button"
          onDisabledPress={mockOnDisabledPress}
          onPress={mockOnPress}
        />
      </FakeProviders>
    )

    fireEvent.press(rendered.getByTestId('button'))
    expect(mockOnPress).toHaveBeenCalledTimes(1)
    expect(mockOnDisabledPress).not.toHaveBeenCalled()
  })

  it('should render in a ButtonsView in a column layout with 1 buttons', () => {
    const rendered = render(
      <FakeProviders>
        <ButtonsView
          primary={{ label: 'Primary', onPress: () => {} }}
          secondary={{ label: 'Secondary', onPress: () => {} }}
        />
      </FakeProviders>
    )
    expect(rendered.toJSON()).toMatchSnapshot()
  })

  it('should render in a ButtonsView in a column layout with 2 buttons', () => {
    const rendered = render(
      <FakeProviders>
        <ButtonsView
          primary={{ label: 'Primary', onPress: () => {} }}
          secondary={{ label: 'Secondary', onPress: () => {} }}
        />
      </FakeProviders>
    )
    expect(rendered.toJSON()).toMatchSnapshot()
  })

  it('should render in a ButtonsView in a column layout with 3 buttons', () => {
    const rendered = render(
      <FakeProviders>
        <ButtonsView
          primary={{ label: 'Primary', onPress: () => {} }}
          secondary={{ label: 'Secondary', onPress: () => {} }}
          tertiary={{ label: 'Tertiary', onPress: () => {} }}
        />
      </FakeProviders>
    )
    expect(rendered.toJSON()).toMatchSnapshot()
  })

  it('should render in a ButtonsView in a row layout with 1 buttons', () => {
    const rendered = render(
      <FakeProviders>
        <ButtonsView
          primary={{ label: 'Primary', onPress: () => {} }}
          secondary={{ label: 'Secondary', onPress: () => {} }}
          layout="row"
        />
      </FakeProviders>
    )
    expect(rendered.toJSON()).toMatchSnapshot()
  })

  it('should render in a ButtonsView in a row layout with 2 buttons', () => {
    const rendered = render(
      <FakeProviders>
        <ButtonsView
          primary={{ label: 'Primary', onPress: () => {} }}
          secondary={{ label: 'Secondary', onPress: () => {} }}
          layout="row"
        />
      </FakeProviders>
    )
    expect(rendered.toJSON()).toMatchSnapshot()
  })

  it('should render in a ButtonsView in a row layout with 3 buttons', () => {
    const rendered = render(
      <FakeProviders>
        <ButtonsView
          primary={{ label: 'Primary', onPress: () => {} }}
          secondary={{ label: 'Secondary', onPress: () => {} }}
          tertiary={{ label: 'Tertiary', onPress: () => {} }}
          layout="row"
        />
      </FakeProviders>
    )
    expect(rendered.toJSON()).toMatchSnapshot()
  })

  it('should render in a ButtonsView in a column layout in a flex:1 View', () => {
    const rendered = render(
      <FakeProviders>
        <View style={{ flex: 1 }}>
          <ButtonsView
            primary={{ label: 'Primary', onPress: () => {} }}
            secondary={{ label: 'Secondary', onPress: () => {} }}
            tertiary={{ label: 'Tertiary', onPress: () => {} }}
            layout="column"
          />
          <ButtonsView
            primary={{ label: 'Primary', onPress: () => {} }}
            layout="column"
          />
        </View>
      </FakeProviders>
    )
    expect(rendered.toJSON()).toMatchSnapshot()
  })

  it('should render in a ButtonsView in a row layout in a flex:1 View', () => {
    const rendered = render(
      <FakeProviders>
        <View style={{ flex: 1 }}>
          <ButtonsView
            primary={{ label: 'Primary', onPress: () => {} }}
            secondary={{ label: 'Secondary', onPress: () => {} }}
            tertiary={{ label: 'Tertiary', onPress: () => {} }}
            layout="row"
          />
          <ButtonsView
            primary={{ label: 'Primary', onPress: () => {} }}
            layout="row"
          />
        </View>
      </FakeProviders>
    )
    expect(rendered.toJSON()).toMatchSnapshot()
  })
})
