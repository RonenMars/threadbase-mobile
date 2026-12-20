import React, { useId } from 'react'
import { Pressable } from 'react-native'
import { act, fireEvent, render } from '@testing-library/react-native'
import { ScreenDialogScope, screenDialogScope } from '@/components/dialogs/ScreenDialogScope'
import { useDialog } from '@/hooks/useDialog'
import { dialog as rootDialog } from '@/services/dialog-manager'
import { mountRootDialogScope, openDialogs } from '@/test-utils/dialogs'
import '@/test-utils/i18n-setup'

let mockDismiss: (() => void) | undefined

// The compiler cannot see that `shown` is a ref when React comes from requireActual.
/* eslint-disable react-hooks/immutability */
jest.mock('react-native/Libraries/Modal/Modal', () => {
  const { useEffect, useRef } = jest.requireActual<typeof import('react')>('react')
  function Modal({ children, visible, onDismiss }: {
    children: React.ReactNode
    visible: boolean
    onDismiss?: () => void
  }) {
    const shown = useRef(false)
    useEffect(() => {
      if (shown.current && !visible) mockDismiss = onDismiss
      shown.current = visible
    })
    return visible ? children : null
  }
  return { __esModule: true, default: Modal }
})
/* eslint-enable react-hooks/immutability */

mountRootDialogScope()

beforeEach(() => {
  mockDismiss = undefined
})

function Sheet({ onAnswer }: { onAnswer: (confirmed: boolean) => void }) {
  const scope = useId()
  return (
    <ScreenDialogScope scope={scope}>
      <Asker scope={scope} onAnswer={onAnswer} />
    </ScreenDialogScope>
  )
}

function Asker({ scope, onAnswer }: { scope: string; onAnswer: (confirmed: boolean) => void }) {
  const dialog = useDialog(undefined, screenDialogScope(scope))
  return (
    <Pressable
      testID="ask"
      onPress={() => { void dialog.confirm({ title: 'Pin it?' }).then(onAnswer) }}
    />
  )
}

it('presents the sheet screen\'s prompt from inside the sheet, answering after it dismisses', async () => {
  const onAnswer = jest.fn()
  const screen = await render(<Sheet onAnswer={onAnswer} />)

  await fireEvent.press(screen.getByTestId('ask'))
  expect(screen.getByText('Pin it?')).toBeTruthy()

  await fireEvent.press(screen.getByTestId('dialog-action-confirm'))
  expect(screen.queryByText('Pin it?')).toBeNull()
  expect(onAnswer).not.toHaveBeenCalled()

  await act(() => mockDismiss?.())
  expect(onAnswer).toHaveBeenCalledWith(true)
})

it('leaves root prompts queued behind the sheet', async () => {
  const screen = await render(<Sheet onAnswer={jest.fn()} />)
  await act(async () => { void rootDialog.alert({ title: 'From elsewhere' }) })

  expect(openDialogs()).toHaveLength(1)
  expect(screen.queryByText('From elsewhere')).toBeNull()
})

it('cancels the sheet\'s pending prompt when the sheet goes away', async () => {
  const onAnswer = jest.fn()
  const screen = await render(<Sheet onAnswer={onAnswer} />)
  await fireEvent.press(screen.getByTestId('ask'))

  await screen.unmount()
  await act(async () => {})
  expect(onAnswer).toHaveBeenCalledWith(false)
  expect(openDialogs()).toHaveLength(0)
})
