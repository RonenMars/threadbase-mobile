import { mapPromptToBlock, unsupportedPromptShape } from '@/utils/mapPromptToBlock'
import type { Prompt } from '@/types/api'
import type { QuestionBlock } from '@/utils/parseQuestionBlock'

const PROMPT: Prompt = {
  schemaVersion: 1,
  sessionId: 's1',
  promptId: 'prompt-1',
  revision: 1,
  state: 'open',
  intent: 'approval',
  title: 'Approval',
  message: 'Do you want to proceed?',
  detail: 'Bash command\ngit push',
  questions: [
    {
      questionId: 'q-1',
      text: 'Do you want to proceed?',
      header: 'Approval',
      inputMode: 'single',
      options: [
        { optionId: 'opt-yes', label: 'Yes' },
        { optionId: 'opt-no', label: 'No' },
      ],
      allowOther: false,
      secret: 'unknown',
    },
  ],
  answerRequirement: 'unknown',
  expiresAt: null,
  provenance: { source: 'screen', confidence: 'inferred' },
}

describe('mapPromptToBlock', () => {
  it('carries allowOther onto the question and omits it otherwise', () => {
    const open = { ...PROMPT, questions: [{ ...PROMPT.questions[0], allowOther: true }] }
    expect(mapPromptToBlock(open).questions[0].allowOther).toBe(true)
    expect('allowOther' in mapPromptToBlock(PROMPT).questions[0]).toBe(false)
  })

  it('maps a single-select prompt with its ids, revision and approval detail', () => {
    const block = mapPromptToBlock(PROMPT)
    expect(block.source).toBe('prompt')
    expect(block.promptId).toBe('prompt-1')
    expect(block.promptRevision).toBe(1)
    expect(block.unsupportedShape).toBeUndefined()
    expect(block.questions).toHaveLength(1)
    expect(block.questions[0]).toMatchObject({
      question: 'Do you want to proceed?',
      header: 'Approval',
      detail: 'Bash command\ngit push',
      questionId: 'q-1',
      multiSelect: false,
    })
    expect(block.questions[0].options).toEqual([
      { label: 'Yes', optionId: 'opt-yes' },
      { label: 'No', optionId: 'opt-no' },
    ])
  })

  it('carries option description and preview through', () => {
    const prompt: Prompt = {
      ...PROMPT,
      intent: 'question',
      detail: undefined,
      questions: [{
        ...PROMPT.questions[0],
        options: [{ optionId: 'o1', label: 'TypeScript', description: 'Typed', preview: 'ts' }],
      }],
    }
    expect(mapPromptToBlock(prompt).questions[0].options[0]).toEqual({
      label: 'TypeScript', optionId: 'o1', description: 'Typed', preview: 'ts',
    })
    expect(mapPromptToBlock(prompt).questions[0].detail).toBeUndefined()
  })

  // Fail closed (D10): the card must not offer a tap that would need bytes this
  // client cannot produce. No options means no row can be pressed.
  const shapes: [string, Prompt, QuestionBlock['unsupportedShape']][] = [
    ['multi', { ...PROMPT, questions: [{ ...PROMPT.questions[0], inputMode: 'multi' }] }, 'multi'],
    ['text', { ...PROMPT, questions: [{ ...PROMPT.questions[0], inputMode: 'text', options: [] }] }, 'text'],
    ['form', { ...PROMPT, questions: [PROMPT.questions[0], { ...PROMPT.questions[0], questionId: 'q-2' }] }, 'form'],
    ['unknown mode', { ...PROMPT, questions: [{ ...PROMPT.questions[0], inputMode: 'ranked' }] }, 'unknown'],
  ]
  it.each(shapes)('marks a %s prompt unsupported and renders zero options', (_name, prompt, shape) => {
    expect(unsupportedPromptShape(prompt)).toBe(shape)
    const block = mapPromptToBlock(prompt)
    expect(block.unsupportedShape).toBe(shape)
    for (const q of block.questions) expect(q.options).toEqual([])
    expect(block.questions[0].question).toBe('Do you want to proceed?')
  })
})

const FORM: Prompt = {
  ...PROMPT,
  intent: 'question',
  detail: undefined,
  questions: [
    {
      questionId: 'q-lang',
      text: 'Which language?',
      header: 'Language',
      inputMode: 'single',
      options: [
        { optionId: 'o-ts', label: 'TypeScript', description: 'typed' },
        { optionId: 'o-js', label: 'JavaScript' },
      ],
      allowOther: false,
      secret: 'unknown',
    },
    {
      questionId: 'q-tools',
      text: 'Which tools?',
      inputMode: 'multi',
      options: [
        { optionId: 'o-lint', label: 'ESLint' },
        { optionId: 'o-fmt', label: 'Prettier' },
      ],
      allowOther: false,
      secret: 'unknown',
    },
  ],
}

describe('mapPromptToBlock — multi-question form gate', () => {
  it('keeps a form read-only without the multiQuestion capability', () => {
    const block = mapPromptToBlock(FORM)
    expect(block.unsupportedShape).toBe('form')
    expect(block.form).toBeUndefined()
    expect(block.questions.every((q) => q.options.length === 0)).toBe(true)
  })

  it('keeps a form read-only when the capability is explicitly false', () => {
    expect(mapPromptToBlock(FORM, false).unsupportedShape).toBe('form')
  })

  it('opens a form as answerable with the capability: options kept, form marked, no unsupportedShape', () => {
    const block = mapPromptToBlock(FORM, true)
    expect(block.unsupportedShape).toBeUndefined()
    expect(block.form).toBe(true)
    expect(block.promptRevision).toBe(1)
    expect(block.questions.map((q) => q.questionId)).toEqual(['q-lang', 'q-tools'])
    expect(block.questions[0].options).toEqual([
      { label: 'TypeScript', optionId: 'o-ts', description: 'typed' },
      { label: 'JavaScript', optionId: 'o-js' },
    ])
    expect(block.questions[1].multiSelect).toBe(true)
  })

  it('stays read-only when any option carries a preview', () => {
    const withPreview: Prompt = {
      ...FORM,
      questions: [{ ...FORM.questions[0], options: [{ optionId: 'o-ts', label: 'TypeScript', preview: 'const a = 1' }] }, FORM.questions[1]],
    }
    const block = mapPromptToBlock(withPreview, true)
    expect(block.unsupportedShape).toBe('form')
    expect(block.form).toBeUndefined()
  })

  it('stays read-only when any question is free text', () => {
    const withText: Prompt = { ...FORM, questions: [FORM.questions[0], { ...FORM.questions[1], inputMode: 'text', options: [] }] }
    const block = mapPromptToBlock(withText, true)
    expect(block.unsupportedShape).toBe('form')
    expect(block.form).toBeUndefined()
  })

  it('stays read-only when a question has an input mode this build does not know', () => {
    const odd: Prompt = { ...FORM, questions: [FORM.questions[0], { ...FORM.questions[1], inputMode: 'slider' }] }
    expect(mapPromptToBlock(odd, true).form).toBeUndefined()
  })

  it('leaves a one-question single-select on the existing card even with the capability', () => {
    const block = mapPromptToBlock(PROMPT, true)
    expect(block.form).toBeUndefined()
    expect(block.unsupportedShape).toBeUndefined()
  })

  it('opens a one-question multi-select as a form with the capability, and keeps it read-only without', () => {
    const one: Prompt = { ...FORM, questions: [FORM.questions[1]] }
    expect(mapPromptToBlock(one, true).form).toBe(true)
    expect(mapPromptToBlock(one).unsupportedShape).toBe('multi')
  })
})
