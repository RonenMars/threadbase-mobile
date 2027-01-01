import React from 'react'
import { render, fireEvent } from '@testing-library/react-native'
import { StyleSheet } from 'react-native'
import * as Haptics from 'expo-haptics'
import { QuestionCard } from '@/components/terminal/QuestionCard'
import { mapPermissionToBlock } from '@/utils/mapPermissionToBlock'
import type { QuestionBlock } from '@/utils/parseQuestionBlock'
import { THEMES, type Theme } from '@/constants/theme'

const mockTheme: { current: Theme } = { current: THEMES.dark }

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => mockTheme.current,
}))

const BASE_BLOCK: QuestionBlock = {
  source: 'structured',
  toolUseId: 't1',
  questions: [{
    question: 'Add fallback to ConversationCache?',
    header: 'Fallback',
    multiSelect: false,
    options: [
      { label: 'both (Recommended)', description: 'first' },
      { label: 'indicator only' },
      { label: 'discriminator only' },
      { label: 'Nothing.' },
    ],
  }],
}

const optionLabels = BASE_BLOCK.questions[0].options.map(o => o.label)

describe('QuestionCard', () => {
  it('renders the question text', async () => {
    const { getByText } = await render(<QuestionCard block={BASE_BLOCK} onSelect={jest.fn()} />)
    expect(getByText('Add fallback to ConversationCache?')).toBeTruthy()
  })

  it('renders all option labels', async () => {
    const { getByText } = await render(<QuestionCard block={BASE_BLOCK} onSelect={jest.fn()} />)
    for (const label of optionLabels) {
      expect(getByText(label)).toBeTruthy()
    }
  })

  it('renders the correct number of option rows', async () => {
    const { getAllByRole } = await render(<QuestionCard block={BASE_BLOCK} onSelect={jest.fn()} />)
    expect(getAllByRole('button').length).toBe(optionLabels.length)
  })

  it('calls onSelect with (questionIndex, optionIndex) when an option is pressed', async () => {
    const onSelect = jest.fn()
    const { getAllByRole } = await render(<QuestionCard block={BASE_BLOCK} onSelect={onSelect} />)
    await fireEvent.press(getAllByRole('button')[2])
    expect(onSelect).toHaveBeenCalledWith(0, 2)
  })

  it('triggers haptic feedback on press', async () => {
    const { getAllByRole } = await render(<QuestionCard block={BASE_BLOCK} onSelect={jest.fn()} />)
    await fireEvent.press(getAllByRole('button')[0])
    expect(Haptics.impactAsync).toHaveBeenCalledWith(Haptics.ImpactFeedbackStyle.Light)
  })

  it('uses each option label as its accessibilityLabel', async () => {
    const { getAllByRole } = await render(<QuestionCard block={BASE_BLOCK} onSelect={jest.fn()} />)
    expect(getAllByRole('button')[1].props.accessibilityLabel).toBe('indicator only')
  })

  it('renders the header and option descriptions', async () => {
    const { getByText } = await render(<QuestionCard block={BASE_BLOCK} onSelect={jest.fn()} />)
    expect(getByText('Fallback')).toBeTruthy()
    expect(getByText('first')).toBeTruthy()
  })

  it('renders a preview block when present', async () => {
    const block: QuestionBlock = {
      ...BASE_BLOCK,
      questions: [{
        ...BASE_BLOCK.questions[0],
        options: [{ label: 'A', description: 'd', preview: 'L1\nL2' }, { label: 'B', description: 'd2' }],
      }],
    }
    const { getByText } = await render(<QuestionCard block={block} onSelect={jest.fn()} />)
    expect(getByText(/L1/)).toBeTruthy()
  })

  it('renders the permission-gate `detail` block above the question', async () => {
    const block: QuestionBlock = {
      source: 'permission',
      permissionIndices: [1, 2],
      questions: [{
        question: 'Do you want to proceed?',
        detail: 'Bash command\ngit push origin main\nPush the merge commit to origin/main',
        multiSelect: false,
        options: [{ label: 'Yes' }, { label: 'No' }],
      }],
    }
    const { getByText } = await render(<QuestionCard block={block} onSelect={jest.fn()} />)
    expect(getByText(/git push origin main/)).toBeTruthy()
    expect(getByText('Do you want to proceed?')).toBeTruthy()
  })

  it('renders a single option correctly', async () => {
    const block: QuestionBlock = {
      source: 'structured',
      toolUseId: 't2',
      questions: [{ question: 'Confirm?', multiSelect: false, options: [{ label: 'Yes' }] }],
    }
    const { getByText } = await render(<QuestionCard block={block} onSelect={jest.fn()} />)
    expect(getByText('Confirm?')).toBeTruthy()
    expect(getByText('Yes')).toBeTruthy()
  })

  it('does not render a Cancel button when onCancel is not provided', async () => {
    const { queryByText } = await render(<QuestionCard block={BASE_BLOCK} onSelect={jest.fn()} />)
    expect(queryByText('Cancel')).toBeNull()
  })

  it('renders a Cancel button when onCancel is provided', async () => {
    const { getByText } = await render(
      <QuestionCard block={BASE_BLOCK} onSelect={jest.fn()} onCancel={jest.fn()} />
    )
    expect(getByText('Cancel')).toBeTruthy()
  })

  it('calls onCancel when the Cancel button is pressed', async () => {
    const onCancel = jest.fn()
    const { getByText } = await render(
      <QuestionCard block={BASE_BLOCK} onSelect={jest.fn()} onCancel={onCancel} />
    )
    await fireEvent.press(getByText('Cancel'))
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  // The streamer answers a multi-select question with a toggle sequence for the
  // chosen labels, so the card collects several options and submits them once.
  describe('a multi-select structured question', () => {
    const MULTI_BLOCK: QuestionBlock = {
      ...BASE_BLOCK,
      questions: [{ ...BASE_BLOCK.questions[0], multiSelect: true }],
    }
    const renderMulti = async (props: Partial<React.ComponentProps<typeof QuestionCard>> = {}) => {
      const onSelect = jest.fn()
      const onSubmitMulti = jest.fn()
      const utils = await render(<QuestionCard block={MULTI_BLOCK} onSelect={onSelect} onSubmitMulti={onSubmitMulti} {...props} />)
      return { onSelect, onSubmitMulti, ...utils }
    }

    it('renders one unchecked checkbox per option', async () => {
      const { getAllByRole } = await renderMulti()
      const boxes = getAllByRole('checkbox')
      expect(boxes).toHaveLength(optionLabels.length)
      for (const box of boxes) expect(box).not.toBeChecked()
    })

    it('toggles an option on and off without answering', async () => {
      const { getAllByRole, onSelect, onSubmitMulti } = await renderMulti()
      await fireEvent.press(getAllByRole('checkbox')[1])
      expect(getAllByRole('checkbox')[1]).toBeChecked()
      await fireEvent.press(getAllByRole('checkbox')[1])
      expect(getAllByRole('checkbox')[1]).not.toBeChecked()
      expect(onSelect).not.toHaveBeenCalled()
      expect(onSubmitMulti).not.toHaveBeenCalled()
    })

    it('disables Submit until something is chosen', async () => {
      const { getByRole, getAllByRole, onSubmitMulti } = await renderMulti()
      expect(getByRole('button', { name: 'Submit' })).toBeDisabled()
      await fireEvent.press(getByRole('button', { name: 'Submit' }))
      expect(onSubmitMulti).not.toHaveBeenCalled()
      await fireEvent.press(getAllByRole('checkbox')[0])
      expect(getByRole('button', { name: 'Submit' })).toBeEnabled()
    })

    it('submits every chosen option once, in on-screen order', async () => {
      const { getByRole, getAllByRole, onSubmitMulti, onSelect } = await renderMulti()
      await fireEvent.press(getAllByRole('checkbox')[3])
      await fireEvent.press(getAllByRole('checkbox')[0])
      await fireEvent.press(getAllByRole('checkbox')[2])
      await fireEvent.press(getAllByRole('checkbox')[2])
      await fireEvent.press(getByRole('button', { name: 'Submit' }))
      expect(onSubmitMulti).toHaveBeenCalledTimes(1)
      expect(onSubmitMulti).toHaveBeenCalledWith(0, [0, 3])
      expect(onSelect).not.toHaveBeenCalled()
    })

    it('keeps the choices after submitting so a refused answer can be retried', async () => {
      const { getByRole, getAllByRole } = await renderMulti()
      await fireEvent.press(getAllByRole('checkbox')[1])
      await fireEvent.press(getByRole('button', { name: 'Submit' }))
      expect(getAllByRole('checkbox')[1]).toBeChecked()
    })

    it.each([['busy'], ['ghost']] as const)('locks the rows and Submit while %s', async (flag) => {
      const { getByRole, getAllByRole, onSubmitMulti } = await renderMulti({ [flag]: true })
      await fireEvent.press(getAllByRole('checkbox')[0])
      expect(getAllByRole('checkbox')[0]).not.toBeChecked()
      expect(getByRole('button', { name: 'Submit' })).toBeDisabled()
      await fireEvent.press(getByRole('button', { name: 'Submit' }))
      expect(onSubmitMulti).not.toHaveBeenCalled()
    })

    it('disables Submit once a pending answer locks a card that already has choices', async () => {
      const { getByRole, getAllByRole, rerender, onSelect, onSubmitMulti } = await renderMulti()
      await fireEvent.press(getAllByRole('checkbox')[0])
      await rerender(<QuestionCard block={MULTI_BLOCK} onSelect={onSelect} onSubmitMulti={onSubmitMulti} busy />)
      expect(getByRole('button', { name: 'Submit' })).toBeDisabled()
      await fireEvent.press(getByRole('button', { name: 'Submit' }))
      expect(onSubmitMulti).not.toHaveBeenCalled()
    })

    it('does not offer the terminal-only escape rows a screen-read card appends', async () => {
      const screenRead: QuestionBlock = {
        ...MULTI_BLOCK,
        questions: [{
          ...MULTI_BLOCK.questions[0],
          options: [{ label: 'Alpha' }, { label: 'Beta' }, { label: 'Type something.' }, { label: 'Chat about this' }],
        }],
      }
      const { getAllByRole, queryByText, getByRole, onSubmitMulti } = await renderMulti({ block: screenRead })
      expect(getAllByRole('checkbox')).toHaveLength(2)
      expect(queryByText('Type something.')).toBeNull()
      expect(queryByText('Chat about this')).toBeNull()
      await fireEvent.press(getAllByRole('checkbox')[1])
      await fireEvent.press(getByRole('button', { name: 'Submit' }))
      expect(onSubmitMulti).toHaveBeenCalledWith(0, [1])
    })

    it('drops the choices when the next prompt arrives', async () => {
      const { getAllByRole, getByRole, rerender } = await renderMulti()
      await fireEvent.press(getAllByRole('checkbox')[0])
      const next: QuestionBlock = {
        ...MULTI_BLOCK,
        questions: [{ ...MULTI_BLOCK.questions[0], question: 'Which others?', options: [{ label: 'X' }, { label: 'Y' }] }],
      }
      await rerender(<QuestionCard block={next} onSelect={jest.fn()} onSubmitMulti={jest.fn()} />)
      for (const box of getAllByRole('checkbox')) expect(box).not.toBeChecked()
      expect(getByRole('button', { name: 'Submit' })).toBeDisabled()
    })

    it('keeps the Cancel button working', async () => {
      const onCancel = jest.fn()
      const { getByText } = await renderMulti({ onCancel })
      await fireEvent.press(getByText('Cancel'))
      expect(onCancel).toHaveBeenCalledTimes(1)
    })

    it('shows no terminal line when the form is answerable', async () => {
      const { queryByTestId } = await renderMulti()
      expect(queryByTestId('question-card-unsupported')).toBeNull()
    })

    // The screen could not read the checkbox marker, so the streamer refuses
    // the answer (unsupported_prompt_shape): offering a form would only fail.
    it('stays read-only with the terminal line when the checkbox marker was unreadable', async () => {
      const unverified: QuestionBlock = {
        ...MULTI_BLOCK,
        questions: [{ ...MULTI_BLOCK.questions[0], multiSelectUnverified: true }],
      }
      const { queryAllByRole, queryByText, getByText, getByTestId, onSelect, onSubmitMulti } = await renderMulti({ block: unverified })
      expect(queryAllByRole('checkbox')).toHaveLength(0)
      expect(queryAllByRole('button')).toHaveLength(0)
      expect(queryByText('Submit')).toBeNull()
      expect(getByTestId('question-card-unsupported')).toBeTruthy()
      await fireEvent.press(getByText('indicator only'))
      expect(onSelect).not.toHaveBeenCalled()
      expect(onSubmitMulti).not.toHaveBeenCalled()
    })

    it('leaves a single-select structured question answerable on the first tap, with no checkboxes or Submit', async () => {
      const onSelect = jest.fn()
      const { getAllByRole, queryAllByRole, queryByText } = await render(<QuestionCard block={BASE_BLOCK} onSelect={onSelect} onSubmitMulti={jest.fn()} />)
      expect(queryAllByRole('checkbox')).toHaveLength(0)
      expect(queryByText('Submit')).toBeNull()
      await fireEvent.press(getAllByRole('button')[1])
      expect(onSelect).toHaveBeenCalledWith(0, 1)
    })

    it('does not apply to a permission gate that carries multiSelect', async () => {
      const gate: QuestionBlock = { source: 'permission', permissionIndices: [1, 2], questions: [{ question: 'Proceed?', multiSelect: true, options: [{ label: 'Yes' }, { label: 'No' }] }] }
      const onSelect = jest.fn()
      const { getAllByRole, queryAllByRole } = await render(<QuestionCard block={gate} onSelect={onSelect} onSubmitMulti={jest.fn()} />)
      expect(queryAllByRole('checkbox')).toHaveLength(0)
      await fireEvent.press(getAllByRole('button')[0])
      expect(onSelect).toHaveBeenCalledWith(0, 0)
    })

    it('keeps an unsupported multi-select prompt card fail-closed', async () => {
      const prompt: QuestionBlock = { source: 'prompt', unsupportedShape: 'multi', questions: [{ question: 'Pick?', multiSelect: true, options: [] }] }
      const { queryAllByRole, getByTestId } = await render(<QuestionCard block={prompt} onSelect={jest.fn()} onSubmitMulti={jest.fn()} />)
      expect(queryAllByRole('checkbox')).toHaveLength(0)
      expect(getByTestId('question-card-unsupported')).toBeTruthy()
    })
  })

  // The card holds its slot in the tree, so the next prompt re-renders this
  // same instance rather than mounting a fresh one — the previous answer's
  // highlight used to ride along onto a question it was never given for.
  it('drops the previous prompt selection when a new prompt arrives', async () => {
    const { getAllByRole, getByText, rerender } = await render(
      <QuestionCard block={BASE_BLOCK} onSelect={jest.fn()} />
    )
    await fireEvent.press(getAllByRole('button')[1])
    expect(getByText('indicator only')).toHaveStyle({ fontWeight: '500' })

    const next: QuestionBlock = {
      ...BASE_BLOCK,
      questions: [{
        ...BASE_BLOCK.questions[0],
        question: 'Do you want to proceed?',
        options: [{ label: 'Yes' }, { label: 'Yes, and don’t ask again' }, { label: 'No' }],
      }],
    }
    await rerender(<QuestionCard block={next} onSelect={jest.fn()} />)
    expect(getByText('Yes, and don’t ask again')).not.toHaveStyle({ fontWeight: '500' })
  })

  // The streamer re-broadcasts a gate whenever the terminal cursor moves, which
  // is a brand-new block object holding the same prompt. That must not read as
  // a new prompt and undo the tap the user already made.
  it('keeps the selection when the same prompt repaints', async () => {
    const gate: QuestionBlock = {
      source: 'permission',
      questions: [{
        question: 'Do you want to proceed?',
        multiSelect: false,
        options: [{ label: 'Yes' }, { label: 'No' }],
      }],
      permissionIndices: [1, 2],
      selectedIndex: 0,
    }
    const { getAllByRole, getByText, rerender } = await render(
      <QuestionCard block={gate} onSelect={jest.fn()} />
    )
    await fireEvent.press(getAllByRole('button')[1])
    expect(getByText('No')).toHaveStyle({ fontWeight: '500' })

    await rerender(<QuestionCard block={{ ...gate, selectedIndex: 1 }} onSelect={jest.fn()} />)
    expect(getByText('No')).toHaveStyle({ fontWeight: '500' })
  })
  describe('a permission gate that names its cursor row', () => {
    const gate = mapPermissionToBlock(
      'Do you trust the files in this folder?',
      [{ index: 1, label: 'Yes, I trust this folder' }, { index: 2, label: 'No, exit' }],
      2
    )

    it('shows the cursor row as selected before any tap', async () => {
      const { getAllByRole } = await render(<QuestionCard block={gate} onSelect={jest.fn()} />)
      const rows = getAllByRole('button')
      expect(rows[1].props.accessibilityState).toEqual(expect.objectContaining({ selected: true }))
      expect(rows[0].props.accessibilityState).toEqual(expect.objectContaining({ selected: false }))
    })

    it('still sends the tapped row, not the cursor row', async () => {
      const onSelect = jest.fn()
      const { getAllByRole } = await render(<QuestionCard block={gate} onSelect={onSelect} />)
      await fireEvent.press(getAllByRole('button')[0])
      expect(onSelect).toHaveBeenCalledWith(0, 0)
    })

    it('lets a tap replace the cursor row and keeps it through a repaint that moves the cursor', async () => {
      const three = mapPermissionToBlock(
        'Allow this command?',
        [{ index: 1, label: 'Yes' }, { index: 2, label: 'Yes, always' }, { index: 3, label: 'No' }],
        2
      )
      const { getAllByRole, rerender } = await render(<QuestionCard block={three} onSelect={jest.fn()} />)
      await fireEvent.press(getAllByRole('button')[0])
      await rerender(<QuestionCard block={{ ...three, selectedIndex: 2 }} onSelect={jest.fn()} />)
      const rows = getAllByRole('button')
      expect(rows[0].props.accessibilityState).toEqual(expect.objectContaining({ selected: true }))
      expect(rows[2].props.accessibilityState).toEqual(expect.objectContaining({ selected: false }))
    })

    it('seeds the cursor row again for a different prompt', async () => {
      const next = mapPermissionToBlock('Allow this command?', [{ index: 1, label: 'Yes' }, { index: 2, label: 'No' }], 1)
      const { getAllByRole, rerender } = await render(<QuestionCard block={gate} onSelect={jest.fn()} />)
      await fireEvent.press(getAllByRole('button')[0])
      await rerender(<QuestionCard block={next} onSelect={jest.fn()} />)
      expect(getAllByRole('button')[0].props.accessibilityState).toEqual(expect.objectContaining({ selected: true }))
    })
  })

  // A row only cancels a travelling touch once Pressability has measured its
  // responder region, and that measure is async — under test it never resolves,
  // which is exactly the device case this guard exists for: `onResponderMove`
  // early-returns on the null region and the lift commits the answer whatever
  // distance the finger covered. Drive the responder handlers directly so the
  // press runs through that unmeasured path rather than through fireEvent.press.
  describe('a touch that travels does not answer', () => {
    function touchAt(pageY: number) {
      return {
        nativeEvent: {
          pageY,
          pageX: 20,
          locationX: 20,
          locationY: 10,
          identifier: 1,
          target: 1,
          timestamp: Date.now(),
          touches: [],
          changedTouches: [],
        },
        dispatchConfig: { registrationName: 'onResponderGrant' },
        persist: () => {},
        currentTarget: 1,
        target: 1,
      }
    }

    async function dragOnFirstOption(fromY: number, toY: number, onSelect: jest.Mock) {
      const { getAllByRole } = await render(<QuestionCard block={BASE_BLOCK} onSelect={onSelect} />)
      const row = getAllByRole('button')[0]
      await fireEvent(row, 'responderGrant', touchAt(fromY))
      await fireEvent(row, 'responderMove', touchAt(toY))
      await fireEvent(row, 'responderRelease', touchAt(toY))
    }

    it('answers when the finger barely moves', async () => {
      const onSelect = jest.fn()
      await dragOnFirstOption(400, 404, onSelect)
      expect(onSelect).toHaveBeenCalledWith(0, 0)
    })

    it('does not answer when the finger is dragged down the card', async () => {
      const onSelect = jest.fn()
      await dragOnFirstOption(400, 490, onSelect)
      expect(onSelect).not.toHaveBeenCalled()
    })
  })
})

// Claude paints "Type something." and "Chat about this" under the model's
// options. A server that answers both (GET /api/info questionOther) gets the
// app's own rows; the host passes the two callbacks only then. A screen card
// already lists both rows (marked terminalRow), a JSONL card lists neither.
describe('QuestionCard — the terminal-only rows', () => {
  const SCREEN_BLOCK: QuestionBlock = {
    ...BASE_BLOCK,
    toolUseId: 'screen:1',
    questions: [{
      ...BASE_BLOCK.questions[0],
      options: [
        { label: 'Alpha' },
        { label: 'Beta' },
        { label: 'Type something.', terminalRow: 'other' },
        { label: 'Chat about this', terminalRow: 'chat' },
      ],
    }],
  }

  async function renderRows(over: Partial<React.ComponentProps<typeof QuestionCard>> = {}) {
    const props = {
      block: BASE_BLOCK,
      onSelect: jest.fn(),
      onSubmitOther: jest.fn(),
      onChatAbout: jest.fn(),
      ...over,
    }
    const utils = await render(<QuestionCard {...props} />)
    return { ...utils, ...props }
  }

  it('adds both rows to a structured card that lists neither', async () => {
    const { getByLabelText } = await renderRows()
    expect(getByLabelText('Type something.')).toBeTruthy()
    expect(getByLabelText('Chat about this')).toBeTruthy()
  })

  it('shows each row once on a screen card that already lists them', async () => {
    const { getAllByText, getAllByRole } = await renderRows({ block: SCREEN_BLOCK })
    expect(getAllByText('Type something.')).toHaveLength(1)
    expect(getAllByText('Chat about this')).toHaveLength(1)
    expect(getAllByRole('button')).toHaveLength(4)
  })

  // Gate off: an older server declines the whole question on either row, so
  // a screen card's own copies are hidden too.
  it('hides both rows when the host does not offer them', async () => {
    const { queryByText, getAllByRole } = await render(<QuestionCard block={SCREEN_BLOCK} onSelect={jest.fn()} />)
    expect(queryByText('Type something.')).toBeNull()
    expect(queryByText('Chat about this')).toBeNull()
    expect(getAllByRole('button')).toHaveLength(2)
  })

  it('recognises the rows by their marker, not their text', async () => {
    const marked: QuestionBlock = {
      ...SCREEN_BLOCK,
      questions: [{ ...SCREEN_BLOCK.questions[0], options: [{ label: 'Alpha' }, { label: 'Write it yourself', terminalRow: 'other' }] }],
    }
    const { queryByText } = await render(<QuestionCard block={marked} onSelect={jest.fn()} />)
    expect(queryByText('Write it yourself')).toBeNull()
  })

  it('keeps the real option indexes on a screen card', async () => {
    const { getByLabelText, onSelect } = await renderRows({ block: SCREEN_BLOCK })
    await fireEvent.press(getByLabelText('Beta'))
    expect(onSelect).toHaveBeenCalledWith(0, 1)
  })

  it.each([
    ['multi-select', { ...BASE_BLOCK, questions: [{ ...BASE_BLOCK.questions[0], multiSelect: true }] }],
    ['multi-question', { ...BASE_BLOCK, unsupportedShape: true, questions: [BASE_BLOCK.questions[0], { ...BASE_BLOCK.questions[0], question: 'Second?' }] }],
    ['two questions', { ...BASE_BLOCK, questions: [BASE_BLOCK.questions[0], { ...BASE_BLOCK.questions[0], question: 'Second?' }] }],
    ['unsupported-shape', { ...BASE_BLOCK, unsupportedShape: 'unknown' }],
  ] as [string, QuestionBlock][])('offers neither row on a %s card', async (_name, block) => {
    const { queryByLabelText } = await renderRows({ block })
    expect(queryByLabelText('Type something.')).toBeNull()
    expect(queryByLabelText('Chat about this')).toBeNull()
  })

  // The scraped card answers with raw keys, so its rows stay what they were.
  it('leaves a card the terminal scrape built as it was', async () => {
    const { getAllByText, getByLabelText, queryByTestId, onSelect } = await renderRows({ block: { ...SCREEN_BLOCK, source: 'pty', toolUseId: undefined } })
    expect(getAllByText('Type something.')).toHaveLength(1)
    await fireEvent.press(getByLabelText('Type something.'))
    expect(onSelect).toHaveBeenCalledWith(0, 2)
    expect(queryByTestId('question-other-input')).toBeNull()
  })

  describe('"Type something."', () => {
    it('opens an input instead of sending', async () => {
      const { getByLabelText, getByTestId, onSelect, onSubmitOther } = await renderRows()
      await fireEvent.press(getByLabelText('Type something.'))
      expect(getByTestId('question-other-input')).toBeTruthy()
      expect(onSelect).not.toHaveBeenCalled()
      expect(onSubmitOther).not.toHaveBeenCalled()
    })

    it('enables Send only for text that is not whitespace', async () => {
      const { getByLabelText, getByTestId, getByRole, onSubmitOther } = await renderRows()
      await fireEvent.press(getByLabelText('Type something.'))
      expect(getByRole('button', { name: 'Send' })).toBeDisabled()
      await fireEvent.changeText(getByTestId('question-other-input'), '   \n ')
      await fireEvent.press(getByRole('button', { name: 'Send' }))
      expect(onSubmitOther).not.toHaveBeenCalled()
      await fireEvent.changeText(getByTestId('question-other-input'), 'use a map\nnot a list')
      expect(getByRole('button', { name: 'Send' })).not.toBeDisabled()
    })

    it('sends the text as typed', async () => {
      const { getByLabelText, getByTestId, getByRole, onSubmitOther } = await renderRows()
      await fireEvent.press(getByLabelText('Type something.'))
      await fireEvent.changeText(getByTestId('question-other-input'), ' use a map\nnot a list ')
      await fireEvent.press(getByRole('button', { name: 'Send' }))
      expect(onSubmitOther).toHaveBeenCalledWith(0, ' use a map\nnot a list ')
    })

    it('sends another option immediately and discards the draft', async () => {
      const { getByLabelText, getByTestId, queryByTestId, onSelect, onSubmitOther } = await renderRows()
      await fireEvent.press(getByLabelText('Type something.'))
      await fireEvent.changeText(getByTestId('question-other-input'), 'draft')
      await fireEvent.press(getByLabelText('indicator only'))
      expect(onSelect).toHaveBeenCalledWith(0, 1)
      expect(queryByTestId('question-other-input')).toBeNull()
      await fireEvent.press(getByLabelText('Type something.'))
      expect(getByTestId('question-other-input').props.value).toBe('')
      expect(onSubmitOther).not.toHaveBeenCalled()
    })

    it.each(['the row again', 'Back'])('collapses on %s', async (target) => {
      const { getByLabelText, getByTestId, queryByTestId } = await renderRows()
      await fireEvent.press(getByLabelText('Type something.'))
      expect(getByTestId('question-other-input')).toBeTruthy()
      await fireEvent.press(getByLabelText(target === 'Back' ? 'Back' : 'Type something.'))
      expect(queryByTestId('question-other-input')).toBeNull()
    })

    it('locks Send while the answer is in flight', async () => {
      const { getByLabelText, getByTestId, getByRole, rerender, onSelect, onSubmitOther, onChatAbout } = await renderRows()
      await fireEvent.press(getByLabelText('Type something.'))
      await fireEvent.changeText(getByTestId('question-other-input'), 'mine')
      await rerender(<QuestionCard block={BASE_BLOCK} onSelect={onSelect} onSubmitOther={onSubmitOther} onChatAbout={onChatAbout} busy />)
      expect(getByRole('button', { name: 'Send' })).toBeDisabled()
      await fireEvent.press(getByRole('button', { name: 'Send' }))
      expect(onSubmitOther).not.toHaveBeenCalled()
    })

    // A refused or failed answer leaves the same prompt up and unlocks it: the
    // repaint must not lose what the user typed.
    it('keeps the text when the card unlocks after a failed answer', async () => {
      const { getByLabelText, getByTestId, rerender, onSelect, onSubmitOther, onChatAbout } = await renderRows()
      await fireEvent.press(getByLabelText('Type something.'))
      await fireEvent.changeText(getByTestId('question-other-input'), 'mine')
      const props = { onSelect, onSubmitOther, onChatAbout }
      await rerender(<QuestionCard block={BASE_BLOCK} {...props} busy />)
      await rerender(<QuestionCard block={{ ...BASE_BLOCK }} {...props} />)
      expect(getByTestId('question-other-input').props.value).toBe('mine')
      expect(getByTestId('question-other-input').props.editable).not.toBe(false)
    })

    it('drops the draft when the next prompt arrives', async () => {
      const { getByLabelText, getByTestId, queryByTestId, rerender, onSelect, onSubmitOther, onChatAbout } = await renderRows()
      await fireEvent.press(getByLabelText('Type something.'))
      await fireEvent.changeText(getByTestId('question-other-input'), 'mine')
      const next: QuestionBlock = { ...BASE_BLOCK, questions: [{ ...BASE_BLOCK.questions[0], question: 'Another?' }] }
      await rerender(<QuestionCard block={next} onSelect={onSelect} onSubmitOther={onSubmitOther} onChatAbout={onChatAbout} />)
      expect(queryByTestId('question-other-input')).toBeNull()
    })
  })

  describe('"Chat about this"', () => {
    it('sends at once through its own callback', async () => {
      const { getByLabelText, onSelect, onChatAbout } = await renderRows({ block: SCREEN_BLOCK })
      await fireEvent.press(getByLabelText('Chat about this'))
      expect(onChatAbout).toHaveBeenCalledWith(0)
      expect(onSelect).not.toHaveBeenCalled()
    })

    it('does nothing while the card is locked', async () => {
      const { getByLabelText, onChatAbout } = await renderRows({ ghost: true })
      await fireEvent.press(getByLabelText('Chat about this'))
      expect(onChatAbout).not.toHaveBeenCalled()
    })
  })
})

describe('QuestionCard theming', () => {
  afterEach(() => {
    mockTheme.current = THEMES.dark
  })

  it.each(Object.entries(THEMES))('follows the %s palette', async (_id, theme) => {
    mockTheme.current = theme
    const { getByTestId, getByText } = await render(<QuestionCard block={BASE_BLOCK} onSelect={jest.fn()} />)

    const container = StyleSheet.flatten(getByTestId('question-card').props.style)
    expect(container.backgroundColor).toBe(theme.bg.primary)
    expect(container.borderTopColor).toBe(theme.bg.card)
    expect(StyleSheet.flatten(getByText('Add fallback to ConversationCache?').props.style).color).toBe(theme.text.primary)
    expect(StyleSheet.flatten(getByText('Fallback').props.style).color).toBe(theme.text.accent)
  })
})

describe('QuestionCard multi-question form', () => {
  const FORM_BLOCK: QuestionBlock = {
    source: 'prompt',
    promptId: 'p1',
    promptRevision: 2,
    form: true,
    questions: [
      { question: 'Which language?', questionId: 'q1', multiSelect: false, options: [{ label: 'TS', optionId: 'a' }] },
      { question: 'Which tools?', questionId: 'q2', multiSelect: true, options: [{ label: 'ESLint', optionId: 'x' }] },
    ],
  }

  it('draws the carousel and submits every answer once', async () => {
    const onSubmitForm = jest.fn()
    const { getByTestId, queryByTestId } = await render(
      <QuestionCard block={FORM_BLOCK} onSelect={jest.fn()} onSubmitForm={onSubmitForm} />,
    )
    expect(getByTestId('question-form')).toBeTruthy()
    expect(queryByTestId('question-card-unsupported')).toBeNull()
    await fireEvent.press(getByTestId('question-form-option-q1-a'))
    await fireEvent.press(getByTestId('question-form-option-q2-x'))
    await fireEvent.press(getByTestId('question-form-submit'))
    expect(onSubmitForm).toHaveBeenCalledWith([
      { questionId: 'q1', optionIds: ['a'] },
      { questionId: 'q2', optionIds: ['x'] },
    ])
  })

  it('offers close and Cancel on a form, and both dismiss it', async () => {
    const onCancel = jest.fn()
    const { getAllByLabelText } = await render(
      <QuestionCard block={FORM_BLOCK} onSelect={jest.fn()} onSubmitForm={jest.fn()} onCancel={onCancel} />,
    )
    const cancels = getAllByLabelText('Cancel')
    expect(cancels).toHaveLength(2)
    await fireEvent.press(cancels[0])
    await fireEvent.press(cancels[1])
    expect(onCancel).toHaveBeenCalledTimes(2)
  })

  it('offers no Cancel on a form without a handler or once the answer is taken', async () => {
    const none = await render(<QuestionCard block={FORM_BLOCK} onSelect={jest.fn()} onSubmitForm={jest.fn()} />)
    expect(none.queryAllByLabelText('Cancel')).toHaveLength(0)
    const ghost = await render(<QuestionCard block={FORM_BLOCK} onSelect={jest.fn()} onSubmitForm={jest.fn()} onCancel={jest.fn()} ghost />)
    expect(ghost.queryAllByLabelText('Cancel')).toHaveLength(0)
  })

  it('locks the carousel once the answer is taken (ghost)', async () => {
    const { getByTestId } = await render(
      <QuestionCard block={FORM_BLOCK} onSelect={jest.fn()} onSubmitForm={jest.fn()} ghost />,
    )
    expect(getByTestId('question-form-option-q1-a').props.accessibilityState.disabled).toBe(true)
  })

  it('keeps the read-only note for a form the server cannot drive', async () => {
    const { getByTestId, queryByTestId } = await render(
      <QuestionCard
        block={{ ...FORM_BLOCK, form: undefined, unsupportedShape: 'form' }}
        onSelect={jest.fn()}
        onSubmitForm={jest.fn()}
      />,
    )
    expect(queryByTestId('question-form')).toBeNull()
    expect(getByTestId('question-card-unsupported')).toBeTruthy()
  })
})

describe('QuestionCard – an option that accepts a note', () => {
  const block = mapPermissionToBlock('Is this spec right?', [
    { index: 1, label: 'Approve' },
    { index: 2, label: 'Request changes', acceptsNote: true },
  ], undefined, undefined, 'ck-1', 'gate-1')

  it('opens a note field and sends the option with the text (AE10)', async () => {
    const onSelect = jest.fn()
    const view = await render(<QuestionCard block={block} onSelect={onSelect} />)
    expect(view.queryByTestId('question-note-input')).toBeNull()
    await fireEvent.press(view.getByLabelText('Request changes'))
    expect(onSelect).not.toHaveBeenCalled()
    expect(view.getByLabelText('Request changes').props.accessibilityState.selected).toBe(true)
    await fireEvent.changeText(view.getByTestId('question-note-input'), ' shorter ')
    await fireEvent.press(view.getByLabelText('Send'))
    expect(onSelect.mock.calls).toEqual([[0, 1, 'shorter']])
  })

  it('keeps the typed note when its option is tapped again', async () => {
    const view = await render(<QuestionCard block={block} onSelect={jest.fn()} />)
    await fireEvent.press(view.getByText('Request changes'))
    await fireEvent.changeText(view.getByTestId('question-note-input'), 'shorter')
    await fireEvent.press(view.getByText('Request changes'))
    expect(view.getByTestId('question-note-input').props.value).toBe('shorter')
  })

  it('sends the option alone when the note is left empty', async () => {
    const onSelect = jest.fn()
    const view = await render(<QuestionCard block={block} onSelect={onSelect} />)
    await fireEvent.press(view.getByLabelText('Request changes'))
    await fireEvent.changeText(view.getByTestId('question-note-input'), '  ')
    await fireEvent.press(view.getByLabelText('Send'))
    expect(onSelect.mock.calls).toEqual([[0, 1]])
  })

  it('sends an option without a note at once, also while the note field is open', async () => {
    const onSelect = jest.fn()
    const view = await render(<QuestionCard block={block} onSelect={onSelect} />)
    await fireEvent.press(view.getByLabelText('Request changes'))
    await fireEvent.changeText(view.getByTestId('question-note-input'), 'shorter')
    await fireEvent.press(view.getByLabelText('Approve'))
    expect(onSelect.mock.calls).toEqual([[0, 0]])
    expect(view.queryByTestId('question-note-input')).toBeNull()
  })

  it('goes back to the options without sending', async () => {
    const onSelect = jest.fn()
    const view = await render(<QuestionCard block={block} onSelect={onSelect} />)
    await fireEvent.press(view.getByLabelText('Request changes'))
    await fireEvent.press(view.getByLabelText('Back'))
    expect(view.queryByTestId('question-note-input')).toBeNull()
    expect(view.getByLabelText('Request changes').props.accessibilityState.selected).toBe(false)
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('closes the note field when another question takes the card over', async () => {
    const view = await render(<QuestionCard block={block} onSelect={jest.fn()} />)
    await fireEvent.press(view.getByLabelText('Request changes'))
    await view.rerender(<QuestionCard block={mapPermissionToBlock('Is this plan right?', [
      { index: 1, label: 'Approve' },
      { index: 2, label: 'Request changes', acceptsNote: true },
    ], undefined)} onSelect={jest.fn()} />)
    expect(view.queryByTestId('question-note-input')).toBeNull()
  })

  it('locks the field while the answer is on its way and keeps the text', async () => {
    const onSelect = jest.fn()
    const view = await render(<QuestionCard block={block} onSelect={onSelect} />)
    await fireEvent.press(view.getByLabelText('Request changes'))
    await fireEvent.changeText(view.getByTestId('question-note-input'), 'shorter')
    await view.rerender(<QuestionCard block={block} onSelect={onSelect} busy />)
    expect(view.getByTestId('question-note-input').props.editable).toBe(false)
    expect(view.getByTestId('question-note-input').props.value).toBe('shorter')
    await fireEvent.press(view.getByLabelText('Send'))
    expect(onSelect).not.toHaveBeenCalled()
  })
})
