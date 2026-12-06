import React from 'react'
import { Alert } from 'react-native'
import { act, render } from '@testing-library/react-native'
import { useModalWatchdog } from '@/lib/modalWatchdog'

type Handlers = ReturnType<typeof useModalWatchdog>

function Probe({ visible, onHandlers, watchDismiss }: { visible: boolean; onHandlers: (h: Handlers) => void; watchDismiss?: boolean }) {
  onHandlers(useModalWatchdog('Probe', visible, { watchDismiss }))
  return null
}

describe('useModalWatchdog', () => {
  let alertSpy: jest.SpyInstance
  let warnSpy: jest.SpyInstance
  let handlers: Handlers

  beforeEach(() => {
    jest.useFakeTimers()
    // Press OK as a user would, so the module's one-alert-at-a-time guard resets between tests.
    alertSpy = jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => { buttons?.[0]?.onPress?.() })
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => {
    jest.useRealTimers()
    alertSpy.mockRestore()
    warnSpy.mockRestore()
  })

  const capture = (h: Handlers) => { handlers = h }

  it('reports a modal asked to open that never reports showing', async () => {
    const screen = await render(<Probe visible={false} onHandlers={capture} />)
    await screen.rerender(<Probe visible onHandlers={capture} />)
    await act(async () => { jest.advanceTimersByTime(3000) })

    expect(alertSpy).toHaveBeenCalledTimes(1)
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('never reported showing'))
  })

  it('stays quiet when the modal reports showing, then dismissing', async () => {
    const screen = await render(<Probe visible={false} onHandlers={capture} />)
    await screen.rerender(<Probe visible onHandlers={capture} />)
    await act(async () => { handlers.onShow() })
    await act(async () => { jest.advanceTimersByTime(3000) })

    await screen.rerender(<Probe visible={false} onHandlers={capture} />)
    await act(async () => { handlers.onDismiss() })
    await act(async () => { jest.advanceTimersByTime(3000) })

    expect(alertSpy).not.toHaveBeenCalled()
  })

  it('reports a modal asked to close that never reports dismissing', async () => {
    const screen = await render(<Probe visible onHandlers={capture} />)
    await act(async () => { handlers.onShow() })
    await screen.rerender(<Probe visible={false} onHandlers={capture} />)
    await act(async () => { jest.advanceTimersByTime(3000) })

    expect(alertSpy).toHaveBeenCalledTimes(1)
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('never reported dismissing'))
  })

  it('does not watch dismissal when told the modal unmounts instead', async () => {
    const screen = await render(<Probe visible watchDismiss={false} onHandlers={capture} />)
    await act(async () => { handlers.onShow() })
    await screen.rerender(<Probe visible={false} watchDismiss={false} onHandlers={capture} />)
    await act(async () => { jest.advanceTimersByTime(3000) })

    expect(alertSpy).not.toHaveBeenCalled()
  })
})
