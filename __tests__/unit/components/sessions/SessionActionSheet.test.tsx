import React from 'react'
import { Platform, StyleSheet } from 'react-native'
import { Power } from 'phosphor-react-native'
import { fireEvent, render } from '@testing-library/react-native'
import { SessionActionSheet } from '@/components/sessions/SessionActionSheet'

const originalOS = Platform.OS
afterEach(() => {
  Platform.OS = originalOS
})

async function sheet(anchor?: { x: number; y: number; width: number; height: number }) {
  const onClose = jest.fn()
  const onPress = jest.fn()
  const view = await render(
    <SessionActionSheet
      visible
      title="Fix the bug"
      meta="Claude · Needs you · mac"
      items={[{ key: 'terminate', label: 'Terminate', icon: Power, onPress, testID: 'item-terminate' }]}
      anchor={anchor}
      onClose={onClose}
    />,
  )
  return { onClose, onPress, view }
}

describe('SessionActionSheet', () => {
  it('opens a popover at the ⋮ button on web', async () => {
    Platform.OS = 'web'
    const { onClose, onPress, view } = await sheet({ x: 400, y: 120, width: 24, height: 24 })

    expect(view.queryByTestId('session-action-sheet')).toBeNull()
    const style = StyleSheet.flatten(view.getByTestId('session-action-popover').props.style)
    expect(style.top).toBe(148)

    await fireEvent.press(view.getByTestId('item-terminate'))
    expect(onClose).toHaveBeenCalled()
    expect(onPress).toHaveBeenCalled()
  })

  it('keeps the bottom sheet on web without an anchor (long press)', async () => {
    Platform.OS = 'web'
    const { view } = await sheet()
    expect(view.getByTestId('session-action-sheet')).toBeTruthy()
    expect(view.queryByTestId('session-action-popover')).toBeNull()
  })

  it('keeps the bottom sheet on native even with an anchor', async () => {
    Platform.OS = 'ios'
    const { view } = await sheet({ x: 400, y: 120, width: 24, height: 24 })
    expect(view.getByTestId('session-action-sheet')).toBeTruthy()
  })
})
