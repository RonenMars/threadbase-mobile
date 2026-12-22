import type { Prompt } from '@/types/api'
import type { QuestionBlock } from '@/utils/parseQuestionBlock'

// Map a provider-neutral `Prompt` into the QuestionBlock the existing card
// renders. Only a single-question, single-select prompt is answerable here;
// anything else fails closed: the block carries `unsupportedShape` and no
// options, so the card cannot offer a tap that would need bytes this client
// must not invent (codex-results D10).
export function unsupportedPromptShape(prompt: Prompt): QuestionBlock['unsupportedShape'] {
  if (prompt.questions.length !== 1) return 'form'
  const mode = prompt.questions[0].inputMode
  if (mode === 'single') return undefined
  if (mode === 'multi' || mode === 'text') return mode
  return 'unknown'
}

// A form the server can drive: every question is single or multi select, no
// option carries a preview, and it is not the one-question single-select the
// existing card already answers. Anything else stays read-only.
function isAnswerableForm(prompt: Prompt): boolean {
  if (prompt.questions.length === 1 && prompt.questions[0].inputMode === 'single') return false
  return prompt.questions.every(
    (q) => (q.inputMode === 'single' || q.inputMode === 'multi') && q.options.every((o) => !o.preview),
  )
}

export function mapPromptToBlock(prompt: Prompt, multiQuestion = false, multiAgent = false): QuestionBlock {
  const form = multiQuestion && isAnswerableForm(prompt)
  const textAnswer = multiAgent && prompt.intent === 'question' && prompt.questions.length === 1 &&
    prompt.questions[0].inputMode === 'text' && prompt.questions[0].allowOther
  const unsupportedShape = form || textAnswer ? undefined : unsupportedPromptShape(prompt)
  return {
    source: 'prompt',
    promptId: prompt.promptId,
    promptRevision: prompt.revision,
    ...(unsupportedShape ? { unsupportedShape } : {}),
    ...(form ? { form } : {}),
    questions: prompt.questions.map((q, index) => ({
      question: q.text,
      ...(q.header ? { header: q.header } : {}),
      // The approval detail block (tool + command) belongs above the first
      // question, exactly where the legacy permission card puts it.
      ...(index === 0 && prompt.detail ? { detail: prompt.detail } : {}),
      questionId: q.questionId,
      multiSelect: q.inputMode === 'multi',
      ...(q.allowOther ? { allowOther: true } : {}),
      options: unsupportedShape
        ? []
        : q.options.map(o => ({
            label: o.label,
            optionId: o.optionId,
            ...(o.description ? { description: o.description } : {}),
            ...(o.preview ? { preview: o.preview } : {}),
          })),
    })),
  }
}
