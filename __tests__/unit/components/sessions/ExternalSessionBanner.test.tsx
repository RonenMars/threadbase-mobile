/**
 * The banner shown on a session the streamer discovered but does not own.
 *
 * Take-over is destructive — the server SIGTERMs the process in the user's
 * terminal — so these are weighted toward the confirmation being real: a tap
 * alone must not act, and a cancel must leave the session alone.
 */
import { fireEvent } from '@testing-library/react-native'
import { ExternalSessionBanner } from '@/components/sessions/ExternalSessionBanner'
import { renderWithI18n } from '@/test-utils/render'
import { answerDialog, currentDialog, mountRootDialogScope } from '@/test-utils/dialogs'

describe('ExternalSessionBanner', () => {
  mountRootDialogScope()

  it('says the session was launched outside Threadbase', async () => {
    const { getByText } = await renderWithI18n(<ExternalSessionBanner onTakeOver={jest.fn()} />)

    expect(getByText('Launched outside Threadbase')).toBeTruthy()
    expect(getByText("Streaming output only — prompts can't be answered from here.")).toBeTruthy()
  })

  // The whole safety property: the tap opens a question, it does not act.
  it('does not take over on the tap alone', async () => {
    const onTakeOver = jest.fn()
    const { getByTestId } = await renderWithI18n(
      <ExternalSessionBanner onTakeOver={onTakeOver} />,
    )

    await fireEvent.press(getByTestId('external-session-take-over'))

    expect(currentDialog()).toBeDefined()
    expect(onTakeOver).not.toHaveBeenCalled()
  })

  it('takes over once the confirmation is accepted', async () => {
    const onTakeOver = jest.fn()
    const { getByTestId } = await renderWithI18n(
      <ExternalSessionBanner onTakeOver={onTakeOver} />,
    )

    await fireEvent.press(getByTestId('external-session-take-over'))
    expect(currentDialog()?.actions.find((a) => a.id === 'confirm')?.variant).toBe('destructive')
    await answerDialog('confirm')

    expect(onTakeOver).toHaveBeenCalledTimes(1)
  })

  it('leaves the session alone when the confirmation is cancelled or dismissed', async () => {
    const onTakeOver = jest.fn()
    const { getByTestId } = await renderWithI18n(
      <ExternalSessionBanner onTakeOver={onTakeOver} />,
    )

    await fireEvent.press(getByTestId('external-session-take-over'))
    await answerDialog('cancel')
    await fireEvent.press(getByTestId('external-session-take-over'))
    await answerDialog(null)

    expect(onTakeOver).not.toHaveBeenCalled()
  })

  it('does not take over after the banner is gone', async () => {
    const onTakeOver = jest.fn()
    const { getByTestId, unmount } = await renderWithI18n(
      <ExternalSessionBanner onTakeOver={onTakeOver} />,
    )

    await fireEvent.press(getByTestId('external-session-take-over'))
    await unmount()

    expect(currentDialog()).toBeUndefined()
    expect(onTakeOver).not.toHaveBeenCalled()
  })

  // The confirmation has to name what is destroyed. "Restart" would read as
  // harmless; the process being killed is the one in the user's terminal.
  it('warns that the terminal process is stopped', async () => {
    const { getByTestId } = await renderWithI18n(<ExternalSessionBanner onTakeOver={jest.fn()} />)

    await fireEvent.press(getByTestId('external-session-take-over'))

    expect(currentDialog()?.message ?? '').toMatch(/terminal/i)
  })

  it('cannot be tapped twice while the take-over is in flight', async () => {
    const onTakeOver = jest.fn()
    const { getByTestId } = await renderWithI18n(
      <ExternalSessionBanner onTakeOver={onTakeOver} isTakingOver />,
    )

    await fireEvent.press(getByTestId('external-session-take-over'))

    expect(currentDialog()).toBeUndefined()
    expect(onTakeOver).not.toHaveBeenCalled()
  })
})
