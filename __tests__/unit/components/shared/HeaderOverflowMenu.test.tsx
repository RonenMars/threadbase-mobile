import React from 'react'
import { Platform } from 'react-native'
import { act, fireEvent, render } from '@testing-library/react-native'
import { Trash } from 'phosphor-react-native'
import { HeaderOverflowMenu } from '@/components/shared/HeaderOverflowMenu'
import { ThemeProvider } from '@/contexts/ThemeContext'

let mockDismiss: (() => void) | undefined

jest.mock('react-native/Libraries/Modal/Modal', () => {
  const React = jest.requireActual('react')
  function Modal({ children, visible, onDismiss }: {
    children: React.ReactNode
    visible: boolean
    onDismiss?: () => void
  }) {
    const shown = React.useRef(false)
    React.useEffect(() => {
      if (shown.current && !visible) mockDismiss = onDismiss
      shown.current = visible
    })
    return visible ? children : null
  }
  return { __esModule: true, default: Modal }
})

const os = Platform.OS

beforeEach(() => {
  mockDismiss = undefined
})

afterEach(() => {
  Platform.OS = os
})

async function openMenu(onPress: () => void) {
  const screen = await render(
    <ThemeProvider>
      <HeaderOverflowMenu
        testID="menu"
        items={[{ key: 'remove', label: 'Remove', icon: Trash, onPress, testID: 'menu-remove' }]}
      />
    </ThemeProvider>,
  )
  await fireEvent.press(screen.getByTestId('menu'))
  return screen
}

it('runs the chosen item only once the menu has finished dismissing', async () => {
  Platform.OS = 'ios'
  const onPress = jest.fn()
  const screen = await openMenu(onPress)

  await fireEvent.press(screen.getByTestId('menu-remove'))
  expect(screen.queryByTestId('menu-remove')).toBeNull()
  expect(onPress).not.toHaveBeenCalled()

  await act(() => mockDismiss?.())
  expect(onPress).toHaveBeenCalledTimes(1)
})

it('runs the item at once on web, inside the press that carries user activation', async () => {
  Platform.OS = 'web'
  const onPress = jest.fn()
  const screen = await openMenu(onPress)

  await fireEvent.press(screen.getByTestId('menu-remove'))
  expect(onPress).toHaveBeenCalledTimes(1)
})
