import React from 'react'
import { Platform } from 'react-native'
import * as LocalAuthentication from 'expo-local-authentication'
import { confirmDangerousChange } from '@/utils/confirmDangerousChange'
import { act, fireEvent, render } from '@testing-library/react-native'
import { DialogHost } from '@/components/dialogs/DialogHost'
import { DialogScope } from '@/components/dialogs/DialogScope'
import { dialog, dialogManager } from '@/services/dialog-manager'
import { useDialogStore } from '@/stores/dialogs'
import '@/test-utils/i18n-setup'

jest.mock('expo-local-authentication', () => ({
  isEnrolledAsync: jest.fn(),
  authenticateAsync: jest.fn(),
}))

let mockBack: (() => void) | undefined
let mockDismiss: (() => void) | undefined

jest.mock('react-native/Libraries/Modal/Modal', () => {
  const React = jest.requireActual('react')
  function Modal({ children, visible, onDismiss, onRequestClose }: {
    children: React.ReactNode
    visible: boolean
    onDismiss?: () => void
    onRequestClose?: () => void
  }) {
    const shown = React.useRef(false)
    React.useEffect(() => {
      if (visible) mockBack = onRequestClose
      if (shown.current && !visible) mockDismiss = onDismiss
      shown.current = visible
    })
    return visible ? children : null
  }
  return { __esModule: true, default: Modal }
})

beforeEach(() => {
  mockBack = undefined
  mockDismiss = undefined
})

it('resolves only the first action after dismissal, then presents the next root prompt', async () => {
  const screen = await render(<DialogHost />)
  const result = jest.fn()
  await act(async () => {
    void dialog.confirm({ title: 'One' }).then(result)
    expect(await dialog.confirm({ title: 'One' })).toBe(false)
    void dialog.alert({ title: 'Two' })
  })
  expect(useDialogStore.getState().queue).toHaveLength(2)
  const button = screen.getByTestId('dialog-action-confirm')
  await act(async () => {
    await fireEvent.press(button)
    await fireEvent.press(button)
  })
  expect(screen.queryByText('Two')).toBeNull()
  expect(result).not.toHaveBeenCalled()
  await act(() => mockDismiss?.())
  expect(result).toHaveBeenCalledTimes(1)
  expect(result).toHaveBeenCalledWith(true)
  expect(screen.getByText('Two')).toBeTruthy()
})

it('gives Back to the inline prompt and holds the root through scope dismissal', async () => {
  const close = jest.fn()
  const tree = (visible: boolean) => (
    <>
      <DialogHost />
      <DialogScope visible={visible} scope="editor" onRequestClose={close} />
    </>
  )
  const screen = await render(tree(true))
  const local = dialogManager.client('editor').dialog
  const result = jest.fn()
  await act(() => {
    void dialog.alert({ title: 'Root' })
    void local.confirm({ title: 'Discard?' }).then(result)
  })
  expect(screen.getByText('Discard?')).toBeTruthy()
  await act(() => mockBack?.())
  expect(result).toHaveBeenCalledWith(false)
  expect(close).not.toHaveBeenCalled()
  await act(() => mockBack?.())
  expect(close).toHaveBeenCalledTimes(1)
  await screen.rerender(tree(false))
  expect(screen.queryByText('Root')).toBeNull()
  await act(() => mockDismiss?.())
  expect(screen.getByText('Root')).toBeTruthy()
})

it('invalidates a pending answer and queued choices when the auth gate unmounts', async () => {
  const screen = await render(<DialogHost />)
  const results = jest.fn()
  await act(() => {
    void dialog.confirm({ title: 'One' }).then(results)
    void dialog.choose({ title: 'Two', actions: [{ id: 'ok', label: 'OK' }] }).then(results)
  })
  await fireEvent.press(screen.getByTestId('dialog-action-confirm'))
  await screen.unmount()
  expect(results.mock.calls).toEqual([[false], [null]])
  expect(useDialogStore.getState().queue).toHaveLength(0)
  expect(await dialog.confirm({ title: 'Locked' })).toBe(false)
})

it('rejects a biometric success arriving after lock and unlock', async () => {
  jest.mocked(LocalAuthentication.isEnrolledAsync).mockResolvedValueOnce(true)
  const auth = Promise.withResolvers<{ success: true }>()
  jest.mocked(LocalAuthentication.authenticateAsync).mockReturnValueOnce(auth.promise)
  const screen = await render(<DialogHost />)
  const result = jest.fn()
  await act(async () => { void confirmDangerousChange('Dangerous').then(result) })
  expect(LocalAuthentication.authenticateAsync).not.toHaveBeenCalled()
  await fireEvent.press(screen.getByTestId('dialog-action-confirm'))
  await act(() => mockDismiss?.())
  expect(LocalAuthentication.authenticateAsync).toHaveBeenCalledTimes(1)
  await screen.unmount()
  await render(<DialogHost />)
  await act(async () => auth.resolve({ success: true }))
  expect(result).toHaveBeenCalledWith(false)
})

it('fails closed when dismissal is never reported', async () => {
  jest.useFakeTimers()
  try {
    const screen = await render(<DialogHost />)
    const result = jest.fn()
    await act(() => { void dialog.confirm({ title: 'Continue?' }).then(result) })
    await fireEvent.press(screen.getByTestId('dialog-action-confirm'))
    await act(() => { jest.advanceTimersByTime(1100) })
    expect(result).toHaveBeenCalledWith(false)
    expect(useDialogStore.getState().queue).toHaveLength(0)
  } finally {
    jest.useRealTimers()
  }
})

it('settles the four-action chooser on Android Back without an onDismiss event', async () => {
  const os = Platform.OS
  Platform.OS = 'android'
  jest.useFakeTimers()
  try {
    const screen = await render(<DialogHost />)
    const result = jest.fn()
    await act(() => {
      void dialog.choose({
        title: 'Attach',
        actions: ['camera', 'library', 'files', 'cancel'].map(id => ({ id, label: id })),
      }).then(result)
    })
    expect(screen.getAllByRole('button')).toHaveLength(4)
    await act(() => mockBack?.())
    await act(() => { jest.advanceTimersByTime(20) })
    expect(result).toHaveBeenCalledWith(null)
  } finally {
    Platform.OS = os
    jest.useRealTimers()
  }
})
