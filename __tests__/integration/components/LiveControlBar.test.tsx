import { fireEvent, render } from '@testing-library/react-native'
import { ThemeProvider } from '@/contexts/ThemeContext'
import { LiveControlBar } from '@/components/live/LiveControlBar'
import { LIVE_KEYS } from '@/lib/liveControl'

describe('LiveControlBar', () => {
  it('types text without Enter, and clears only once the server took it', async () => {
    const onSendText = jest.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    const onKey = jest.fn()
    const { getByTestId } = await render(
      <ThemeProvider><LiveControlBar keys={[...LIVE_KEYS]} onSendText={onSendText} onKey={onKey} /></ThemeProvider>,
    )
    // A pasted newline becomes a space: Enter is never part of typed text.
    await fireEvent.changeText(getByTestId('live-text-input'), 'run tests\n')
    await fireEvent.press(getByTestId('live-type-button'))
    expect(onSendText).toHaveBeenLastCalledWith('run tests ')
    expect(getByTestId('live-text-input').props.value).toBe('run tests ')
    await fireEvent.press(getByTestId('live-type-button'))
    expect(getByTestId('live-text-input').props.value).toBe('')
    expect(onKey).not.toHaveBeenCalled()
  })

  it('sends Enter only on a long press', async () => {
    const onKey = jest.fn()
    const { getByTestId } = await render(
      <ThemeProvider><LiveControlBar keys={[...LIVE_KEYS]} onSendText={jest.fn()} onKey={onKey} /></ThemeProvider>,
    )
    await fireEvent.press(getByTestId('live-key-enter'))
    expect(onKey).not.toHaveBeenCalled()
    await fireEvent(getByTestId('live-key-enter'), 'longPress')
    expect(onKey).toHaveBeenCalledWith('enter')
    await fireEvent.press(getByTestId('live-key-escape'))
    expect(onKey).toHaveBeenLastCalledWith('escape')
  })

  it('shows only the keys the server allows', async () => {
    const { queryByTestId } = await render(
      <ThemeProvider><LiveControlBar keys={['escape']} onSendText={jest.fn()} onKey={jest.fn()} /></ThemeProvider>,
    )
    expect(queryByTestId('live-key-escape')).not.toBeNull()
    expect(queryByTestId('live-key-enter')).toBeNull()
    expect(queryByTestId('live-key-interrupt')).toBeNull()
  })
})
