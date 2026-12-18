import { fireEvent, render, screen } from '@testing-library/react-native'
import React from 'react'
import { InfoModal } from '@/components/shared/InfoModal'

it('closes when the dimmed backdrop is pressed', async () => {
  const onClose = jest.fn()
  await render(<InfoModal visible onClose={onClose} title="Session Info" fields={[]} />)
  await fireEvent.press(screen.getByTestId('info-modal-backdrop'))
  expect(onClose).toHaveBeenCalledTimes(1)
})
