import type { QuestionItem } from '@/utils/parseQuestionBlock'

export type FormSelections = Record<string, string[]>

export interface FormResponse {
  questionId: string
  optionIds: string[]
}

// The server drives the terminal's tab order, so options are kept in the order
// the question lists them rather than the order they were tapped.
export function toggleSelection(prev: FormSelections, question: QuestionItem, optionId: string): FormSelections {
  const key = question.questionId
  if (key === undefined) return prev
  if (!question.multiSelect) return { ...prev, [key]: [optionId] }
  const chosen = new Set(prev[key] ?? [])
  if (!chosen.delete(optionId)) chosen.add(optionId)
  const ordered = question.options.flatMap((o) => (o.optionId !== undefined && chosen.has(o.optionId) ? [o.optionId] : []))
  const { [key]: _removed, ...rest } = prev
  return ordered.length > 0 ? { ...rest, [key]: ordered } : rest
}

export function isFormComplete(questions: QuestionItem[], selections: FormSelections): boolean {
  return questions.every((q) => (selections[q.questionId ?? '']?.length ?? 0) > 0)
}

// Index of the first question with no answer, or `questions.length` (the review
// page) when every question has one.
export function firstUnansweredPage(questions: QuestionItem[], selections: FormSelections): number {
  const index = questions.findIndex((q) => (selections[q.questionId ?? '']?.length ?? 0) === 0)
  return index === -1 ? questions.length : index
}

export function toResponses(questions: QuestionItem[], selections: FormSelections): FormResponse[] {
  return questions.flatMap((q) => (q.questionId === undefined ? [] : [{ questionId: q.questionId, optionIds: selections[q.questionId] ?? [] }]))
}

// A new revision keeps an answer only while its question and option ids still
// exist. Ids are opaque, so a surviving label proves nothing.
export function reconcileSelections(prev: FormSelections, questions: QuestionItem[]): FormSelections {
  const next: FormSelections = {}
  for (const q of questions) {
    const key = q.questionId
    if (key === undefined) continue
    const valid = new Set(q.options.flatMap((o) => (o.optionId === undefined ? [] : [o.optionId])))
    const kept = (prev[key] ?? []).filter((id) => valid.has(id))
    if (kept.length === 0 || (!q.multiSelect && kept.length > 1)) continue
    next[key] = kept
  }
  return next
}
