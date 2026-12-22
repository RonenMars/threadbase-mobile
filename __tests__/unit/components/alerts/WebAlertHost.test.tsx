import { act, fireEvent } from '@testing-library/react-native'
import { Alert, Linking } from 'react-native'
import { WebAlertHost } from '@/components/alerts/WebAlertHost.web'
import { renderWithI18n } from '@/test-utils/render'

describe('WebAlertHost', () => {
  it('shows the alert and runs only the pressed button, then closes', async () => {
    const onCancel = jest.fn()
    const onConfirm = jest.fn()
    const { getByText, queryByTestId } = await renderWithI18n(<WebAlertHost />)
    expect(queryByTestId('web-alert')).toBeNull()

    await act(() =>
      Alert.alert('Terminate?', 'The process stops.', [
        { text: 'Keep', style: 'cancel', onPress: onCancel },
        { text: 'Terminate', style: 'destructive', onPress: onConfirm },
      ]),
    )
    getByText('Terminate?')
    getByText('The process stops.')

    await fireEvent.press(getByText('Terminate'))
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(onCancel).not.toHaveBeenCalled()
    expect(queryByTestId('web-alert')).toBeNull()
  })

  it('gives a button-less alert an OK button', async () => {
    const { getByText, queryByTestId } = await renderWithI18n(<WebAlertHost />)
    await act(() => Alert.alert('Copied'))

    await fireEvent.press(getByText('OK'))
    expect(queryByTestId('web-alert')).toBeNull()
  })

  it('shows queued alerts one at a time, in order', async () => {
    const { getByText, queryByText } = await renderWithI18n(<WebAlertHost />)
    await act(() => {
      Alert.alert('First')
      Alert.alert('Second')
    })
    getByText('First')
    expect(queryByText('Second')).toBeNull()

    await fireEvent.press(getByText('OK'))
    getByText('Second')
    await fireEvent.press(getByText('OK'))
  })

  it('treats a backdrop press as the cancel button', async () => {
    const onCancel = jest.fn()
    const { getByLabelText, queryByTestId } = await renderWithI18n(<WebAlertHost />)
    await act(() =>
      Alert.alert('Leave?', undefined, [
        { text: 'Stay', style: 'cancel', onPress: onCancel },
        { text: 'Leave' },
      ]),
    )

    // The dialog's backdrop carries the generic "Cancel" label.
    await fireEvent.press(getByLabelText('Cancel', { includeHiddenElements: true }))
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(queryByTestId('web-alert')).toBeNull()
  })

  it('has no backdrop dismiss when every button is an action', async () => {
    const { getByText, queryByLabelText } = await renderWithI18n(<WebAlertHost />)
    await act(() => Alert.alert('Pick one', undefined, [{ text: 'Allow' }, { text: 'Deny' }]))

    expect(queryByLabelText('Cancel', { includeHiddenElements: true })).toBeNull()
    await fireEvent.press(getByText('Deny'))
  })

  it('answers Linking.openSettings with a pointer to the browser site settings', async () => {
    const { getByText, queryByTestId } = await renderWithI18n(<WebAlertHost />)
    await act(() => Linking.openSettings())

    getByText("Change this in your browser's site settings.")
    await fireEvent.press(getByText('OK'))
    expect(queryByTestId('web-alert')).toBeNull()
  })
})
