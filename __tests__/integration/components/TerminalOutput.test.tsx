import React from 'react'
import { StyleSheet } from 'react-native'
import { fireEvent, render } from '@testing-library/react-native'
import { TerminalOutput } from '@/components/terminal/TerminalOutput'
import { mapPermissionToBlock } from '@/utils/mapPermissionToBlock'
import type { QuestionBlock } from '@/utils/parseQuestionBlock'
import i18n from '@/test-utils/i18n-setup'
import { ANSI_PALETTE, THEMES, type Theme } from '@/constants/theme'
import type { TerminalRun } from '@/services/virtual-terminal'

const mockTheme: { current: Theme } = { current: THEMES.dark }

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => mockTheme.current,
}))

describe('TerminalOutput – rendering', () => {
  it('renders provided lines', async () => {
    const { getByText } = await render(
      <TerminalOutput lines={['hello world', 'second line']} isStreaming={false} />
    )
    expect(getByText('hello world')).toBeTruthy()
    expect(getByText('second line')).toBeTruthy()
  })

  it('renders empty state without crash', async () => {
    await render(<TerminalOutput lines={[]} isStreaming={false} />)
  })

  it('lets list controls take the first tap while the keyboard is up', async () => {
    const { getByTestId } = await render(<TerminalOutput lines={['hello world']} isStreaming={false} />)
    expect(getByTestId('terminal-output-list').props.keyboardShouldPersistTaps).toBe('handled')
  })

  it('pins PTY lines to LTR while the chrome follows the selected language', async () => {
    await i18n.changeLanguage('he')
    const { getByText, getByTestId } = await render(
      <TerminalOutput lines={['❯ npm run build']} isStreaming={false} />
    )
    expect(StyleSheet.flatten(getByTestId('terminal-output').props.style).direction).toBeUndefined()
    expect(StyleSheet.flatten(getByTestId('terminal-line-row').props.style)).toEqual(
      expect.objectContaining({ direction: 'ltr' }),
    )
    expect(StyleSheet.flatten(getByText('❯ npm run build').props.style)).toEqual(
      expect.objectContaining({ direction: 'ltr', writingDirection: 'ltr' }),
    )
    await i18n.changeLanguage('en')
  })

  it('styles user transcript lines (❯-prefixed) with the accent colour', async () => {
    const { getByText } = await render(
      <TerminalOutput lines={['❯ Howdy', 'plain output']} isStreaming={false} />
    )
    const userLine = getByText('❯ Howdy')
    const flat = StyleSheet.flatten(userLine.props.style)
    expect(flat.color).toBe('#58a6ff')
    expect(flat.fontWeight).toBe('700')
    const plainLine = getByText('plain output')
    expect(StyleSheet.flatten(plainLine.props.style).color).toBe('#e6edf3')
  })
})

describe('TerminalOutput – ANSI stripping', () => {
  it('strips ANSI colour codes from lines', async () => {
    const { getByText } = await render(
      <TerminalOutput lines={['\x1b[32mGreen text\x1b[0m']} isStreaming={false} />
    )
    expect(getByText('Green text')).toBeTruthy()
  })

  it('strips bold/dim ANSI codes', async () => {
    const { getByText } = await render(
      <TerminalOutput lines={['\x1b[1mBold text\x1b[0m']} isStreaming={false} />
    )
    expect(getByText('Bold text')).toBeTruthy()
  })

  it('strips cursor movement codes', async () => {
    const { getByText } = await render(
      <TerminalOutput lines={['\x1b[2Kclean line']} isStreaming={false} />
    )
    expect(getByText('clean line')).toBeTruthy()
  })
})

describe('TerminalOutput – streaming indicator', () => {
  it('renders without crash when isStreaming=true', async () => {
    await render(<TerminalOutput lines={[]} isStreaming={true} />)
  })

  it('renders without crash when isStreaming=false', async () => {
    await render(<TerminalOutput lines={[]} isStreaming={false} />)
  })
})

describe('TerminalOutput – controls', () => {
  it('renders jump-to-bottom button', async () => {
    const { getByLabelText } = await render(
      <TerminalOutput lines={['line']} isStreaming={false} />
    )
    expect(getByLabelText('Scroll to bottom')).toBeTruthy()
  })

  it('renders jump-to-top button', async () => {
    const { getByLabelText } = await render(
      <TerminalOutput lines={['line']} isStreaming={false} />
    )
    expect(getByLabelText('Scroll to top')).toBeTruthy()
  })
})

describe('TerminalOutput – ground-truth user ownership', () => {
  const USER = '#58a6ff'
  const PLAIN = '#e6edf3'
  type TextNode = ReturnType<Awaited<ReturnType<typeof render>>['getByText']>
  const colorOf = (node: TextNode) => StyleSheet.flatten(node.props.style).color

  it('styles only ❯ lines confirmed by userMessageTexts', async () => {
    const { getByText } = await render(
      <TerminalOutput
        lines={['❯ real prompt', '❯ agent echo', 'plain output']}
        isStreaming={false}
        userMessageTexts={new Set(['real prompt'])}
      />
    )
    expect(colorOf(getByText('❯ real prompt'))).toBe(USER)
    // A ❯ line NOT in the set is agent-owned once ground truth is present.
    expect(colorOf(getByText('❯ agent echo'))).toBe(PLAIN)
    expect(colorOf(getByText('plain output'))).toBe(PLAIN)
  })

  it('falls back to the ❯ heuristic when the set is empty (old streamer)', async () => {
    const { getByText } = await render(
      <TerminalOutput
        lines={['❯ anything']}
        isStreaming={false}
        userMessageTexts={new Set()}
      />
    )
    expect(colorOf(getByText('❯ anything'))).toBe(USER)
  })
})

describe('TerminalOutput – wrapped prompt collapsing', () => {
  it('collapses a wrapped user prompt into one highlighted row', async () => {
    const wrappedLines = [
      '❯ this is a long prompt that got',
      'wrapped across multiple',
      'terminal rows',
    ]
    const userMessageTexts = new Set([
      'this is a long prompt that got wrapped across multiple terminal rows',
    ])

    const { queryByText } = await render(
      <TerminalOutput
        lines={wrappedLines}
        isStreaming={false}
        userMessageTexts={userMessageTexts}
      />
    )

    expect(
      queryByText('❯ this is a long prompt that got wrapped across multiple terminal rows')
    ).toBeTruthy()
    expect(queryByText('wrapped across multiple')).toBeNull()
  })

  it('highlights a collapsed prompt whose ground-truth text spans several lines', async () => {
    const text = 'summarise the diff\n\n- list the risks\n- list the tests'
    const { getByText } = await render(
      <TerminalOutput
        lines={['❯ summarise the diff', '', '  - list the risks', '  - list the tests', '⏺ Working.']}
        isStreaming={false}
        userMessageTexts={new Set([text])}
      />
    )
    expect(StyleSheet.flatten(getByText(`❯ ${text}`).props.style).color).toBe('#58a6ff')
  })
})

describe('TerminalOutput – row testIDs', () => {
  it('renders LineRow with testID for each line', async () => {
    const { queryAllByTestId } = await render(
      <TerminalOutput lines={['hello', 'world']} isStreaming={false} />
    )
    expect(queryAllByTestId('terminal-line-row')).toHaveLength(2)
  })
})

describe('TerminalOutput – resumed scrollback notice', () => {
  it('does not render the notice without onViewResumedConversation', async () => {
    const { queryByTestId } = await render(
      <TerminalOutput lines={[]} isStreaming={false} />
    )
    expect(queryByTestId('terminal-resumed-scrollback-notice')).toBeNull()
  })

  it('renders the split view/search/history links when the callback is set', async () => {
    const onView = jest.fn()
    const onSearch = jest.fn()
    const { getByTestId, getByText } = await render(
      <TerminalOutput
        lines={['startup']}
        isStreaming={false}
        onViewResumedConversation={onView}
        onSearchResumedConversation={onSearch}
      />
    )
    expect(getByTestId('terminal-resumed-scrollback-notice')).toBeTruthy()
    expect(getByText("Earlier output isn't available for a resumed session.")).toBeTruthy()
    expect(getByText('View')).toBeTruthy()
    expect(getByText('search')).toBeTruthy()
    expect(getByText('the conversation history →')).toBeTruthy()
  })

  it('invokes onViewResumedConversation from View and history tail', async () => {
    const onView = jest.fn()
    const onSearch = jest.fn()
    const { getByTestId } = await render(
      <TerminalOutput
        lines={[]}
        isStreaming={false}
        onViewResumedConversation={onView}
        onSearchResumedConversation={onSearch}
      />
    )
    await fireEvent.press(getByTestId('terminal-resumed-history-view'))
    await fireEvent.press(getByTestId('terminal-resumed-history-tail'))
    expect(onView).toHaveBeenCalledTimes(2)
    expect(onSearch).not.toHaveBeenCalled()
  })

  it('invokes onSearchResumedConversation from search', async () => {
    const onView = jest.fn()
    const onSearch = jest.fn()
    const { getByTestId } = await render(
      <TerminalOutput
        lines={[]}
        isStreaming={false}
        onViewResumedConversation={onView}
        onSearchResumedConversation={onSearch}
      />
    )
    await fireEvent.press(getByTestId('terminal-resumed-history-search'))
    expect(onSearch).toHaveBeenCalledTimes(1)
    expect(onView).not.toHaveBeenCalled()
  })
})

describe('TerminalOutput – resume first paint', () => {
  it('keeps prompt lines visible when the composer unlocks after wake', async () => {
    const lines = ['hello from pty', 'prompt ready']
    const { getByText, rerender } = await render(
      <TerminalOutput lines={lines} isStreaming={false} disabled />,
    )
    expect(getByText('hello from pty')).toBeTruthy()
    rerender(
      <TerminalOutput lines={lines} isStreaming={false} disabled={false} />,
    )
    expect(getByText('hello from pty')).toBeTruthy()
    expect(getByText('prompt ready')).toBeTruthy()
  })
})

// The Terminal tab renders its own QuestionCard through a handler duplicated
// from ThinkingBubble. Both were fixed together in #803 — the chat copy has
// tests, this one did not, so deleting the local clear here used to leave the
// whole suite green.
describe('TerminalOutput – answering a question', () => {
  const gate: QuestionBlock = {
    source: 'permission',
    questions: [{
      question: 'Do you want to proceed?',
      multiSelect: false,
      options: [{ label: 'Yes' }, { label: 'No' }],
    }],
    permissionIndices: [1, 2],
  }

  const structured: QuestionBlock = {
    source: 'structured',
    toolUseId: 't1',
    questions: [{
      question: 'Which one?',
      multiSelect: false,
      options: [{ label: 'A' }, { label: 'B' }],
    }],
  }

  it('hands a tapped gate option to the answer route by position, and does not dismiss the card', async () => {
    const onAnswerPermission = jest.fn()
    const onCancelQuestion = jest.fn()
    const { getByLabelText } = await render(
      <TerminalOutput
        lines={[]}
        isStreaming={false}
        activeQuestion={gate}
        onSendKeys={jest.fn()}
        onAnswerPermission={onAnswerPermission}
        onCancelQuestion={onCancelQuestion}
      />
    )

    await fireEvent.press(getByLabelText('Yes'))
    // Position in the options array, not the on-screen number — the server owns
    // that mapping now, and getting it wrong writes the wrong bytes AND stops
    // the gate recognising the answer, so nothing ever closes it.
    expect(onAnswerPermission).toHaveBeenCalledWith(0, undefined)
    // The card outlives the tap: it moves only once the answer has been taken.
    expect(onCancelQuestion).not.toHaveBeenCalled()
    expect(getByLabelText('Yes')).toBeTruthy()
  })

  it('hands on the note typed beside a gate option', async () => {
    const onAnswerPermission = jest.fn()
    const block = mapPermissionToBlock('Is this spec right?', [
      { index: 1, label: 'Approve' },
      { index: 2, label: 'Request changes', acceptsNote: true },
    ], undefined, undefined, 'ck-1', 'gate-1')
    const view = await render(
      <TerminalOutput lines={[]} isStreaming={false} activeQuestion={block} onSendKeys={jest.fn()} onAnswerPermission={onAnswerPermission} />
    )
    await fireEvent.press(view.getByLabelText('Request changes'))
    await fireEvent.changeText(view.getByTestId('question-note-input'), 'shorter')
    await fireEvent.press(view.getByLabelText('Send'))
    expect(onAnswerPermission.mock.calls).toEqual([[1, 'shorter']])
  })

  it('answers a structured question without dismissing the card', async () => {
    const onAnswer = jest.fn()
    const onCancelQuestion = jest.fn()
    const { getByLabelText } = await render(
      <TerminalOutput
        lines={[]}
        isStreaming={false}
        activeQuestion={structured}
        onSendKeys={jest.fn()}
        onAnswer={onAnswer}
        onCancelQuestion={onCancelQuestion}
      />
    )

    await fireEvent.press(getByLabelText('B'))
    expect(onAnswer).toHaveBeenCalledWith('t1', { 'Which one?': 'B' })
    expect(onCancelQuestion).not.toHaveBeenCalled()
  })

  it('answers a multi-select structured question with every checked label', async () => {
    const onAnswer = jest.fn()
    const multi: QuestionBlock = { ...structured, questions: [{ ...structured.questions[0], multiSelect: true }] }
    const { getByLabelText, getByRole } = await render(
      <TerminalOutput
        lines={[]}
        isStreaming={false}
        activeQuestion={multi}
        onSendKeys={jest.fn()}
        onAnswer={onAnswer}
      />
    )

    await fireEvent.press(getByLabelText('B'))
    await fireEvent.press(getByLabelText('A'))
    await fireEvent.press(getByRole('button', { name: 'Submit' }))
    expect(onAnswer).toHaveBeenCalledWith('t1', { 'Which one?': ['A', 'B'] })
  })

  // The block carrying nothing for the tapped option used to be decided here,
  // by permissionAnswerKeys returning null. The position is still well defined,
  // so the component reports it and the answer route decides there is nothing
  // to send — see useSessionActions.answerPermission.
  it('still reports the tapped position when the gate carries no keys', async () => {
    const onAnswerPermission = jest.fn()
    const onSendKeys = jest.fn()
    const { getByLabelText } = await render(
      <TerminalOutput
        lines={[]}
        isStreaming={false}
        activeQuestion={{ ...gate, permissionIndices: undefined }}
        onSendKeys={onSendKeys}
        onAnswerPermission={onAnswerPermission}
      />
    )

    await fireEvent.press(getByLabelText('Yes'))
    expect(onAnswerPermission).toHaveBeenCalledWith(0, undefined)
    expect(onSendKeys).not.toHaveBeenCalled()
    expect(getByLabelText('Yes')).toBeTruthy()
  })
})

describe('TerminalOutput – Codex trust quit', () => {
  it('leaves the session after a scraped No, quit tap', async () => {
    const onSessionQuit = jest.fn()
    const onSendKeys = jest.fn()
    const { getByLabelText } = await render(
      <TerminalOutput
        lines={[
          'Do you trust the contents of this directory?',
          '> 1. Yes, continue',
          '2. No, quit',
        ]}
        isStreaming={false}
        onSendKeys={onSendKeys}
        onSessionQuit={onSessionQuit}
      />,
    )
    await fireEvent.press(getByLabelText('No, quit'))
    expect(onSendKeys).toHaveBeenCalled()
    expect(onSessionQuit).toHaveBeenCalledTimes(1)
  })

  it('stays on the session after Yes, continue', async () => {
    const onSessionQuit = jest.fn()
    const { getByLabelText } = await render(
      <TerminalOutput
        lines={[
          'Do you trust the contents of this directory?',
          '> 1. Yes, continue',
          '2. No, quit',
        ]}
        isStreaming={false}
        onSendKeys={jest.fn()}
        onSessionQuit={onSessionQuit}
      />,
    )
    await fireEvent.press(getByLabelText('Yes, continue'))
    expect(onSessionQuit).not.toHaveBeenCalled()
  })
})

describe('TerminalOutput – theming', () => {
  afterEach(() => {
    mockTheme.current = THEMES.dark
  })

  it.each(Object.entries(THEMES))('follows the %s palette', async (_id, theme) => {
    mockTheme.current = theme
    const { getByText, getByTestId } = await render(
      <TerminalOutput lines={['❯ Howdy', 'plain output']} isStreaming={false} />
    )
    const container = StyleSheet.flatten(getByTestId('terminal-output').props.style)
    expect(container.backgroundColor).toBe(theme.bg.primary)
    expect(container.borderColor).toBe(theme.bg.card)
    expect(StyleSheet.flatten(getByText('❯ Howdy').props.style).color).toBe(theme.text.accent)
    expect(StyleSheet.flatten(getByText('plain output').props.style).color).toBe(theme.text.primary)
  })
})

describe('TerminalOutput – SGR spans', () => {
  const dark = THEMES.dark

  function spans(line: string, runs: TerminalRun[]) {
    return render(
      <TerminalOutput lines={[line]} lineStyles={new Map([[line, runs]])} isStreaming={false} />,
    )
  }

  it('renders one nested span per run, keeping the row text intact', async () => {
    mockTheme.current = dark
    const { getByText, getByTestId } = await spans('red plain', [
      { text: 'red', style: { fg: 1, bold: true } },
      { text: ' plain', style: {} },
    ])
    expect(getByTestId('terminal-line-row')).toBeTruthy()
    expect(getByText('red plain')).toBeTruthy()
    const red = StyleSheet.flatten(getByText('red').props.style)
    expect(red).toEqual({ color: ANSI_PALETTE.dark[1], fontWeight: '700' })
    expect(getByText('plain').props.style).toBeUndefined()
  })

  it('maps palette slots by colour mode and passes hex colours through', async () => {
    mockTheme.current = THEMES.light
    const { getByText } = await spans('ab', [
      { text: 'a', style: { fg: 12, bg: '#102030' } },
      { text: 'b', style: { fg: '#ff0000', italic: true, underline: true } },
    ])
    expect(StyleSheet.flatten(getByText('a').props.style)).toEqual({
      color: ANSI_PALETTE.light[12],
      backgroundColor: '#102030',
    })
    expect(StyleSheet.flatten(getByText('b').props.style)).toEqual({
      color: '#ff0000',
      fontStyle: 'italic',
      textDecorationLine: 'underline',
    })
    mockTheme.current = dark
  })

  it('swaps foreground and background for inverse, using theme defaults when unset', async () => {
    mockTheme.current = dark
    const { getByText } = await spans('ab', [
      { text: 'a', style: { inverse: true } },
      { text: 'b', style: { inverse: true, fg: 2 } },
    ])
    expect(StyleSheet.flatten(getByText('a').props.style)).toEqual({
      color: dark.bg.primary,
      backgroundColor: dark.text.primary,
    })
    expect(StyleSheet.flatten(getByText('b').props.style)).toEqual({
      color: dark.bg.primary,
      backgroundColor: ANSI_PALETTE.dark[2],
    })
  })

  it('dims by fading the resolved foreground', async () => {
    mockTheme.current = dark
    const { getByText } = await spans('ab', [
      { text: 'a', style: { dim: true } },
      { text: 'b', style: { dim: true, fg: '#112233' } },
    ])
    expect(StyleSheet.flatten(getByText('a').props.style).color).toBe(`${dark.text.primary}99`)
    expect(StyleSheet.flatten(getByText('b').props.style).color).toBe('#11223399')
  })

  it('renders a row without runs as plain text', async () => {
    mockTheme.current = dark
    const { getByText } = await render(
      <TerminalOutput lines={['plain']} lineStyles={new Map()} isStreaming={false} />,
    )
    expect(getByText('plain').props.children).toBe('plain')
  })
})
