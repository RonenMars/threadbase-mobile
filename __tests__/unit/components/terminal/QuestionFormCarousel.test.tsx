import React from 'react'
import { render, fireEvent } from '@testing-library/react-native'
import { QuestionFormCarousel } from '@/components/terminal/QuestionFormCarousel'
import type { QuestionBlock } from '@/utils/parseQuestionBlock'

const BLOCK: QuestionBlock = {
  source: 'prompt',
  promptId: 'p1',
  promptRevision: 1,
  form: true,
  questions: [
    {
      question: 'Which language?',
      header: 'Language',
      questionId: 'q1',
      multiSelect: false,
      options: [
        { label: 'TypeScript', optionId: 'a', description: 'typed' },
        { label: 'JavaScript', optionId: 'b' },
      ],
    },
    {
      question: 'Which tools?',
      questionId: 'q2',
      multiSelect: true,
      options: [
        { label: 'ESLint', optionId: 'x' },
        { label: 'Prettier', optionId: 'y' },
      ],
    },
  ],
}

type Props = Partial<React.ComponentProps<typeof QuestionFormCarousel>>

async function setup(props: Props = {}) {
  const onSubmit = jest.fn()
  const utils = await render(<QuestionFormCarousel block={BLOCK} onSubmit={onSubmit} {...props} />)
  const rerenderWith = (next: Props) =>
    utils.rerender(<QuestionFormCarousel block={BLOCK} onSubmit={onSubmit} {...next} />)
  return { onSubmit, rerenderWith, ...utils }
}

const page = (utils: Awaited<ReturnType<typeof setup>>) =>
  utils.getByTestId('question-form-dots').props.accessibilityValue.now - 1

const answerAll = async (u: Awaited<ReturnType<typeof setup>>) => {
  await fireEvent.press(u.getByTestId('question-form-option-q1-b'))
  await fireEvent.press(u.getByTestId('question-form-option-q2-x'))
  await fireEvent.press(u.getByTestId('question-form-option-q2-y'))
}

describe('QuestionFormCarousel — pages', () => {
  it('renders one page per question plus a review page, titled by header with the question text', async () => {
    const u = await setup()
    expect(u.getByTestId('question-form-page-0')).toBeTruthy()
    expect(u.getByTestId('question-form-page-1')).toBeTruthy()
    expect(u.getByTestId('question-form-page-review')).toBeTruthy()
    expect(u.getByTestId('question-form-title-0').props.children).toBe('Language')
    expect(u.getByText('Which language?')).toBeTruthy()
    expect(u.getByTestId('question-form-title-1').props.children).toBe('Which tools?')
  })

  it('shows option descriptions as secondary text', async () => {
    const u = await setup()
    expect(u.getByText('typed')).toBeTruthy()
  })

  it('renders single-select options as radios and multi-select options as checkboxes', async () => {
    const u = await setup()
    expect(u.getByTestId('question-form-option-q1-a').props.accessibilityRole).toBe('radio')
    expect(u.getByTestId('question-form-option-q2-x').props.accessibilityRole).toBe('checkbox')
  })

  it('selecting on a single-select replaces the choice; on a multi-select it toggles', async () => {
    const u = await setup()
    await fireEvent.press(u.getByTestId('question-form-option-q1-a'))
    await fireEvent.press(u.getByTestId('question-form-option-q1-b'))
    expect(u.getByTestId('question-form-option-q1-a').props.accessibilityState.checked).toBe(false)
    expect(u.getByTestId('question-form-option-q1-b').props.accessibilityState.checked).toBe(true)
    await fireEvent.press(u.getByTestId('question-form-option-q2-x'))
    await fireEvent.press(u.getByTestId('question-form-option-q2-y'))
    await fireEvent.press(u.getByTestId('question-form-option-q2-x'))
    expect(u.getByTestId('question-form-option-q2-x').props.accessibilityState.checked).toBe(false)
    expect(u.getByTestId('question-form-option-q2-y').props.accessibilityState.checked).toBe(true)
  })
})

describe('QuestionFormCarousel — navigation', () => {
  it('moves with Next and Back, and Back is unavailable on the first page', async () => {
    const u = await setup()
    expect(page(u)).toBe(0)
    expect(u.getByTestId('question-form-back').props.accessibilityState.disabled).toBe(true)
    await fireEvent.press(u.getByTestId('question-form-next'))
    expect(page(u)).toBe(1)
    await fireEvent.press(u.getByTestId('question-form-next'))
    expect(page(u)).toBe(2)
    await fireEvent.press(u.getByTestId('question-form-back'))
    expect(page(u)).toBe(1)
  })

  it('moves on a swipe, read from the settled scroll offset', async () => {
    const u = await setup()
    const pager = u.getByTestId('question-form-pager')
    await fireEvent(pager, 'layout', { nativeEvent: { layout: { width: 300, height: 400, x: 0, y: 0 } } })
    await fireEvent(pager, 'momentumScrollEnd', { nativeEvent: { contentOffset: { x: 300, y: 0 } } })
    expect(page(u)).toBe(1)
    await fireEvent(pager, 'momentumScrollEnd', { nativeEvent: { contentOffset: { x: 600, y: 0 } } })
    expect(page(u)).toBe(2)
  })

  it('marks each dot answered or unanswered in its accessibility label', async () => {
    const u = await setup()
    expect(u.getByTestId('question-form-dot-0').props.accessibilityLabel).toBe('Question 1, not answered')
    await fireEvent.press(u.getByTestId('question-form-option-q1-a'))
    expect(u.getByTestId('question-form-dot-0').props.accessibilityLabel).toBe('Question 1, answered')
    expect(u.getByTestId('question-form-dot-1').props.accessibilityLabel).toBe('Question 2, not answered')
  })
})

describe('QuestionFormCarousel — advancing on answer', () => {
  it('a single-select answer moves to the next question with no other tap', async () => {
    const u = await setup()
    expect(page(u)).toBe(0)
    await fireEvent.press(u.getByTestId('question-form-option-q1-a'))
    expect(page(u)).toBe(1)
  })

  it('a multi-select answer stays put; Next moves on', async () => {
    const u = await setup()
    await fireEvent.press(u.getByTestId('question-form-next'))
    await fireEvent.press(u.getByTestId('question-form-option-q2-x'))
    await fireEvent.press(u.getByTestId('question-form-option-q2-y'))
    expect(page(u)).toBe(1)
    await fireEvent.press(u.getByTestId('question-form-next'))
    expect(page(u)).toBe(2)
  })

  it('answering the last question single-select lands on the review page with Submit', async () => {
    const single: QuestionBlock = {
      ...BLOCK,
      questions: [BLOCK.questions[0], { ...BLOCK.questions[1], multiSelect: false }],
    }
    const u = await setup({ block: single })
    await fireEvent.press(u.getByTestId('question-form-option-q1-a'))
    await fireEvent.press(u.getByTestId('question-form-option-q2-x'))
    expect(page(u)).toBe(2)
    expect(u.getByTestId('question-form-submit').props.accessibilityState.disabled).toBe(false)
  })

  it('does not advance while locked', async () => {
    const u = await setup({ busy: true })
    await fireEvent.press(u.getByTestId('question-form-option-q1-a'))
    expect(page(u)).toBe(0)
  })
})

describe('QuestionFormCarousel — review and submit', () => {
  it('disables Submit until every question is answered', async () => {
    const u = await setup()
    expect(u.getByTestId('question-form-submit').props.accessibilityState.disabled).toBe(true)
    await fireEvent.press(u.getByTestId('question-form-option-q1-a'))
    expect(u.getByTestId('question-form-submit').props.accessibilityState.disabled).toBe(true)
    await fireEvent.press(u.getByTestId('question-form-option-q2-x'))
    expect(u.getByTestId('question-form-submit').props.accessibilityState.disabled).toBe(false)
  })

  it('lists each question with its chosen answers on the review page', async () => {
    const u = await setup()
    await answerAll(u)
    expect(u.getByTestId('question-form-review-answer-0').props.children).toBe('JavaScript')
    expect(u.getByTestId('question-form-review-answer-1').props.children).toBe('ESLint, Prettier')
  })

  it('shows "Not answered" for a blank question on the review page', async () => {
    const u = await setup()
    expect(u.getByTestId('question-form-review-answer-0').props.children).toBe('Not answered')
  })

  it('jumps back to a question when its answer is tapped on the review page', async () => {
    const u = await setup()
    await answerAll(u)
    await fireEvent.press(u.getByTestId('question-form-next'))
    await fireEvent.press(u.getByTestId('question-form-next'))
    expect(page(u)).toBe(2)
    await fireEvent.press(u.getByTestId('question-form-review-1'))
    expect(page(u)).toBe(1)
  })

  it('submits every answer once, as ids in question order', async () => {
    const u = await setup()
    await answerAll(u)
    await fireEvent.press(u.getByTestId('question-form-submit'))
    expect(u.onSubmit).toHaveBeenCalledTimes(1)
    expect(u.onSubmit).toHaveBeenCalledWith([
      { questionId: 'q1', optionIds: ['b'] },
      { questionId: 'q2', optionIds: ['x', 'y'] },
    ])
  })

  it('does not submit while incomplete', async () => {
    const u = await setup()
    await fireEvent.press(u.getByTestId('question-form-option-q1-a'))
    await fireEvent.press(u.getByTestId('question-form-submit'))
    expect(u.onSubmit).not.toHaveBeenCalled()
  })
})

describe('QuestionFormCarousel — locked while submitting', () => {
  it('disables options, navigation and Submit while busy, and keeps the selections', async () => {
    const u = await setup()
    await answerAll(u)
    await u.rerenderWith({ busy: true })
    expect(u.getByTestId('question-form-option-q1-b').props.accessibilityState.disabled).toBe(true)
    expect(u.getByTestId('question-form-next').props.accessibilityState.disabled).toBe(true)
    expect(u.getByTestId('question-form-back').props.accessibilityState.disabled).toBe(true)
    expect(u.getByTestId('question-form-submit').props.accessibilityState.disabled).toBe(true)
    await fireEvent.press(u.getByTestId('question-form-option-q1-a'))
    expect(u.getByTestId('question-form-option-q1-b').props.accessibilityState.checked).toBe(true)
    await u.rerenderWith({ busy: false })
    expect(u.getByTestId('question-form-option-q2-y').props.accessibilityState.checked).toBe(true)
  })

  it('survives a new block object for the same prompt and revision with nothing reset', async () => {
    const u = await setup()
    await answerAll(u)
    expect(page(u)).toBe(1)
    await u.rerenderWith({ busy: true, block: { ...BLOCK, questions: BLOCK.questions.map((q) => ({ ...q })) } })
    expect(page(u)).toBe(1)
    expect(u.getByTestId('question-form-option-q2-x').props.accessibilityState.checked).toBe(true)
  })
})

describe('QuestionFormCarousel — verdicts', () => {
  it('form_not_ready: says nothing was sent and offers a manual Try again that resends the same answers', async () => {
    const u = await setup()
    await answerAll(u)
    await u.rerenderWith({ verdict: 'form_not_ready' })
    expect(u.getByTestId('question-form-not-ready')).toBeTruthy()
    expect(u.onSubmit).not.toHaveBeenCalled()
    await fireEvent.press(u.getByTestId('question-form-retry'))
    expect(u.onSubmit).toHaveBeenCalledTimes(1)
    expect(u.onSubmit).toHaveBeenCalledWith([
      { questionId: 'q1', optionIds: ['b'] },
      { questionId: 'q2', optionIds: ['x', 'y'] },
    ])
  })

  it('partly_answered: offers no second send and locks every control', async () => {
    const u = await setup()
    await answerAll(u)
    await u.rerenderWith({ verdict: 'partly_answered' })
    expect(u.queryByTestId('question-form-submit')).toBeNull()
    expect(u.queryByTestId('question-form-retry')).toBeNull()
    expect(u.getByTestId('question-form-option-q1-a').props.accessibilityState.disabled).toBe(true)
    await fireEvent.press(u.getByTestId('question-form-option-q1-a'))
    expect(u.onSubmit).not.toHaveBeenCalled()
  })
})

describe('QuestionFormCarousel — revision changes', () => {
  const revised = (over: (q: QuestionBlock['questions']) => QuestionBlock['questions'], revision = 2): QuestionBlock => ({
    ...BLOCK,
    promptRevision: revision,
    questions: over(BLOCK.questions),
  })

  it('keeps selections whose ids survive and drops the rest, then returns to the first unanswered page', async () => {
    const u = await setup()
    await fireEvent.press(u.getByTestId('question-form-option-q1-a'))
    await fireEvent.press(u.getByTestId('question-form-next'))
    await fireEvent.press(u.getByTestId('question-form-option-q2-x'))
    await fireEvent.press(u.getByTestId('question-form-option-q2-y'))
    await fireEvent.press(u.getByTestId('question-form-next'))
    expect(page(u)).toBe(2)
    await u.rerenderWith({
      block: revised((qs) => [
        { ...qs[0], options: [{ label: 'Rust', optionId: 'r' }] },
        { ...qs[1], options: [qs[1].options[0]] },
      ]),
    })
    expect(page(u)).toBe(0)
    expect(u.getByTestId('question-form-option-q2-x').props.accessibilityState.checked).toBe(true)
    expect(u.queryByTestId('question-form-option-q2-y')).toBeNull()
    expect(u.getByTestId('question-form-option-q1-r').props.accessibilityState.checked).toBe(false)
  })

  it('stays where it is when a new revision leaves every answer valid', async () => {
    const u = await setup()
    await answerAll(u)
    expect(page(u)).toBe(1)
    await u.rerenderWith({ block: revised((qs) => qs) })
    expect(page(u)).toBe(1)
  })

  it('starts empty for a different prompt', async () => {
    const u = await setup()
    await answerAll(u)
    await u.rerenderWith({ block: { ...BLOCK, promptId: 'p2' } })
    expect(u.getByTestId('question-form-option-q1-b').props.accessibilityState.checked).toBe(false)
    expect(page(u)).toBe(0)
  })
})
