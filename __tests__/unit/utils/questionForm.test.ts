import {
  firstUnansweredPage,
  isFormComplete,
  reconcileSelections,
  toResponses,
  toggleSelection,
} from '@/utils/questionForm'
import type { QuestionItem } from '@/utils/parseQuestionBlock'

const Q1: QuestionItem = {
  question: 'Language?',
  questionId: 'q1',
  multiSelect: false,
  options: [
    { label: 'TS', optionId: 'a' },
    { label: 'JS', optionId: 'b' },
  ],
}
const Q2: QuestionItem = {
  question: 'Tools?',
  questionId: 'q2',
  multiSelect: true,
  options: [
    { label: 'ESLint', optionId: 'x' },
    { label: 'Prettier', optionId: 'y' },
  ],
}

describe('toggleSelection', () => {
  it('replaces the answer on a single-select', () => {
    expect(toggleSelection({ q1: ['a'] }, Q1, 'b')).toEqual({ q1: ['b'] })
  })

  it('keeps a single-select answer when the same option is tapped again', () => {
    expect(toggleSelection({ q1: ['a'] }, Q1, 'a')).toEqual({ q1: ['a'] })
  })

  it('adds and removes options on a multi-select, in option order', () => {
    const one = toggleSelection({}, Q2, 'y')
    expect(one).toEqual({ q2: ['y'] })
    const two = toggleSelection(one, Q2, 'x')
    expect(two).toEqual({ q2: ['x', 'y'] })
    expect(toggleSelection(two, Q2, 'x')).toEqual({ q2: ['y'] })
  })

  it('drops the key when the last multi-select option is unticked', () => {
    expect(toggleSelection({ q2: ['x'] }, Q2, 'x')).toEqual({})
  })

  it('never mutates the previous selections', () => {
    const prev = { q2: ['x'] }
    toggleSelection(prev, Q2, 'y')
    expect(prev).toEqual({ q2: ['x'] })
  })
})

describe('completion', () => {
  it('is incomplete until every question has an answer', () => {
    expect(isFormComplete([Q1, Q2], {})).toBe(false)
    expect(isFormComplete([Q1, Q2], { q1: ['a'] })).toBe(false)
    expect(isFormComplete([Q1, Q2], { q1: ['a'], q2: [] })).toBe(false)
    expect(isFormComplete([Q1, Q2], { q1: ['a'], q2: ['x'] })).toBe(true)
  })

  it('finds the first unanswered page, and the review page when all are answered', () => {
    expect(firstUnansweredPage([Q1, Q2], {})).toBe(0)
    expect(firstUnansweredPage([Q1, Q2], { q1: ['a'] })).toBe(1)
    expect(firstUnansweredPage([Q1, Q2], { q2: ['x'] })).toBe(0)
    expect(firstUnansweredPage([Q1, Q2], { q1: ['a'], q2: ['x'] })).toBe(2)
  })

  it('builds responses in question order with ids only', () => {
    expect(toResponses([Q1, Q2], { q2: ['x', 'y'], q1: ['b'] })).toEqual([
      { questionId: 'q1', optionIds: ['b'] },
      { questionId: 'q2', optionIds: ['x', 'y'] },
    ])
  })
})

describe('reconcileSelections', () => {
  it('keeps selections whose question and option still exist', () => {
    expect(reconcileSelections({ q1: ['a'], q2: ['x', 'y'] }, [Q1, Q2])).toEqual({ q1: ['a'], q2: ['x', 'y'] })
  })

  it('drops an option that no longer exists and keeps the rest of that question', () => {
    const shrunk: QuestionItem = { ...Q2, options: [Q2.options[0]] }
    expect(reconcileSelections({ q2: ['x', 'y'] }, [Q1, shrunk])).toEqual({ q2: ['x'] })
  })

  it('drops a question that no longer exists', () => {
    expect(reconcileSelections({ q1: ['a'], gone: ['z'] }, [Q1])).toEqual({ q1: ['a'] })
  })

  it('drops a whole answer whose only option vanished', () => {
    const renamed: QuestionItem = { ...Q1, options: [{ label: 'Rust', optionId: 'r' }] }
    expect(reconcileSelections({ q1: ['a'] }, [renamed])).toEqual({})
  })

  it('drops a single-select answer that now holds more than one option', () => {
    expect(reconcileSelections({ q1: ['a', 'b'] }, [Q1])).toEqual({})
  })
})
