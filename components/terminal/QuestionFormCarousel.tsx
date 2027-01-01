import React, { useEffect, useRef, useState } from 'react'
import {
  View,
  Text,
  ScrollView,
  type ScrollViewInstance,
  TouchableOpacity,
  StyleSheet,
  useWindowDimensions,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native'
import * as Haptics from 'expo-haptics'
import { CheckSquare, Square } from 'phosphor-react-native'
import { useTranslation } from 'react-i18next'
import { spacing, type Theme } from '@/constants/theme'
import { useThemedStyles } from '@/hooks/useThemedStyles'
import type { RtlStyleKit } from '@/lib/rtl'
import type { QuestionBlock, QuestionItem } from '@/utils/parseQuestionBlock'
import {
  firstUnansweredPage,
  isFormComplete,
  reconcileSelections,
  toResponses,
  toggleSelection,
  type FormResponse,
  type FormSelections,
} from '@/utils/questionForm'

export type FormVerdict = 'form_not_ready' | 'partly_answered'

interface Props {
  block: QuestionBlock
  /** Every question's answer, as ids, in one call. */
  onSubmit: (responses: FormResponse[]) => void
  /** The one request is in flight: nothing can change under it. */
  busy?: boolean
  verdict?: FormVerdict | null
  /** Full-screen presentation: larger question and option text, like the single-question card. */
  large?: boolean
}

const questionTitle = (q: QuestionItem) => q.header ?? q.question

const chosenLabels = (q: QuestionItem, selections: FormSelections) => {
  const chosen = selections[q.questionId ?? ''] ?? []
  return q.options.filter((o) => o.optionId !== undefined && chosen.includes(o.optionId)).map((o) => o.label)
}

export function QuestionFormCarousel({ block, onSubmit, busy = false, verdict = null, large = false }: Props) {
  const { t } = useTranslation('common')
  const { styles, theme } = useThemedStyles(makeStyles)
  const { questions, promptId, promptRevision } = block
  const reviewPage = questions.length
  const partlyAnswered = verdict === 'partly_answered'
  const locked = busy || partlyAnswered

  const [selections, setSelections] = useState<FormSelections>({})
  const [page, setPage] = useState(0)
  const { width: windowWidth } = useWindowDimensions()
  const [width, setWidth] = useState(windowWidth)
  const scroller = useRef<ScrollViewInstance>(null)

  useEffect(() => {
    scroller.current?.scrollTo({ x: page * width, animated: true })
  }, [page, width])

  // Selections belong to a prompt. A new revision of the same prompt keeps the
  // answers whose ids still exist; only when one was lost does the user land
  // on the first question that needs an answer again.
  const [seen, setSeen] = useState({ promptId, promptRevision })
  if (seen.promptId !== promptId) {
    setSeen({ promptId, promptRevision })
    setSelections({})
    setPage(0)
  } else if (seen.promptRevision !== promptRevision) {
    setSeen({ promptId, promptRevision })
    const kept = reconcileSelections(selections, questions)
    setSelections(kept)
    if (Object.values(selections).flat().length !== Object.values(kept).flat().length) {
      setPage(firstUnansweredPage(questions, kept))
    }
  }

  const onSettled = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (width <= 0) return
    setPage(Math.min(reviewPage, Math.max(0, Math.round(e.nativeEvent.contentOffset.x / width))))
  }
  const onLayout = (e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width)

  const choose = (q: QuestionItem, index: number, optionId: string) => {
    if (locked) return
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)
    setSelections((prev) => toggleSelection(prev, q, optionId))
    // A single-select answer is final, so it moves on; the last one lands on the review page.
    // A multi-select has no "done" tap of its own, so it waits for Next.
    if (!q.multiSelect) setPage(index + 1)
  }

  const complete = isFormComplete(questions, selections)
  const submit = () => onSubmit(toResponses(questions, selections))

  const backDisabled = locked || page === 0
  const nextDisabled = locked || page === reviewPage
  const submitDisabled = locked || !complete
  const notReady = verdict === 'form_not_ready'
  const submitLabel = notReady ? t('question.formRetry') : t('question.submit')

  return (
    <View testID="question-form">
      <View
        testID="question-form-dots"
        style={styles.dots}
        accessibilityValue={{ min: 1, max: reviewPage + 1, now: page + 1 }}
      >
        {questions.map((q, i) => {
          const answered = (selections[q.questionId ?? '']?.length ?? 0) > 0
          const label = answered
            ? t('question.formDotAnswered', { number: i + 1 })
            : t('question.formDotUnanswered', { number: i + 1 })
          return (
            <View
              key={q.questionId ?? i}
              testID={`question-form-dot-${i}`}
              accessible
              accessibilityLabel={label}
              style={[styles.dot, answered && styles.dotAnswered, page === i && styles.dotCurrent]}
            />
          )
        })}
      </View>
      <ScrollView
        ref={scroller}
        testID="question-form-pager"
        horizontal
        pagingEnabled
        scrollEnabled={!locked}
        showsHorizontalScrollIndicator={false}
        onLayout={onLayout}
        onMomentumScrollEnd={onSettled}
      >
        {questions.map((q, i) => (
          <View key={q.questionId ?? i} testID={`question-form-page-${i}`} style={{ width }}>
            <Text testID={`question-form-title-${i}`} style={[styles.title, large && styles.titleLarge]}>
              {questionTitle(q)}
            </Text>
            {q.header !== undefined && <Text style={[styles.question, large && styles.questionLarge]}>{q.question}</Text>}
            {q.options.map((o) => {
              const optionId = o.optionId ?? ''
              const checked = (selections[q.questionId ?? ''] ?? []).includes(optionId)
              return (
                <TouchableOpacity
                  key={optionId}
                  testID={`question-form-option-${q.questionId}-${optionId}`}
                  accessibilityRole={q.multiSelect ? 'checkbox' : 'radio'}
                  accessibilityState={{ checked, disabled: locked }}
                  accessibilityLabel={o.label}
                  disabled={locked}
                  onPress={() => choose(q, i, optionId)}
                  style={[styles.option, checked && styles.optionSelected]}
                >
                  {q.multiSelect ? (
                    checked ? (
                      <CheckSquare size={16} color={theme.text.accent} weight="fill" />
                    ) : (
                      <Square size={16} color={theme.text.secondary} />
                    )
                  ) : (
                    <View style={[styles.radioOuter, checked && styles.radioOuterSelected]}>
                      {checked && <View style={styles.radioInner} />}
                    </View>
                  )}
                  <View style={styles.optionBody}>
                    <Text style={[styles.optionText, large && styles.optionTextLarge, checked && styles.optionTextSelected]}>{o.label}</Text>
                    {o.description !== undefined && <Text style={styles.optionDescription}>{o.description}</Text>}
                  </View>
                </TouchableOpacity>
              )
            })}
          </View>
        ))}
        <View testID="question-form-page-review" style={{ width }}>
          <Text style={styles.title}>{t('question.formReview')}</Text>
          {questions.map((q, i) => {
            const labels = chosenLabels(q, selections)
            const answer = labels.length > 0 ? labels.join(', ') : t('question.formNotAnswered')
            return (
              <TouchableOpacity
                key={q.questionId ?? i}
                testID={`question-form-review-${i}`}
                accessibilityRole="button"
                accessibilityLabel={t('question.formEditAnswer', { question: questionTitle(q) })}
                disabled={locked}
                onPress={() => setPage(i)}
                style={styles.reviewRow}
              >
                <Text style={styles.reviewQuestion}>{questionTitle(q)}</Text>
                <Text testID={`question-form-review-answer-${i}`} style={styles.reviewAnswer}>
                  {answer}
                </Text>
              </TouchableOpacity>
            )
          })}
          {notReady && (
            <Text testID="question-form-not-ready" style={styles.notice}>
              {t('question.formNotReady')}
            </Text>
          )}
          {partlyAnswered && (
            <Text testID="question-form-partly-answered" style={styles.notice}>
              {t('question.formPartlyAnswered')}
            </Text>
          )}
          {!partlyAnswered && (
            <TouchableOpacity
              testID={notReady ? 'question-form-retry' : 'question-form-submit'}
              accessibilityRole="button"
              accessibilityState={{ disabled: submitDisabled }}
              accessibilityLabel={submitLabel}
              disabled={submitDisabled}
              onPress={submit}
              style={[styles.submitButton, submitDisabled && styles.submitButtonDisabled]}
            >
              <Text style={styles.submitText}>{submitLabel}</Text>
            </TouchableOpacity>
          )}
        </View>
      </ScrollView>
      <View style={styles.nav}>
        <TouchableOpacity
          testID="question-form-back"
          accessibilityRole="button"
          accessibilityState={{ disabled: backDisabled }}
          accessibilityLabel={t('button.back')}
          disabled={backDisabled}
          onPress={() => setPage(page - 1)}
          style={[styles.navButton, backDisabled && styles.navButtonDisabled]}
        >
          <Text style={styles.navText}>{t('button.back')}</Text>
        </TouchableOpacity>
        <TouchableOpacity
          testID="question-form-next"
          accessibilityRole="button"
          accessibilityState={{ disabled: nextDisabled }}
          accessibilityLabel={t('question.formNext')}
          disabled={nextDisabled}
          onPress={() => setPage(page + 1)}
          style={[styles.navButton, nextDisabled && styles.navButtonDisabled]}
        >
          <Text style={styles.navText}>{t('question.formNext')}</Text>
        </TouchableOpacity>
      </View>
    </View>
  )
}

const makeStyles = (theme: Theme, rtl: RtlStyleKit) =>
  StyleSheet.create({
    dots: { flexDirection: 'row', justifyContent: 'center', gap: 6, paddingBottom: spacing.sm },
    dot: { width: 8, height: 8, borderRadius: 4, borderWidth: 1, borderColor: theme.text.secondary },
    dotAnswered: { backgroundColor: theme.text.accent, borderColor: theme.text.accent },
    dotCurrent: { width: 10, height: 10, borderRadius: 5 },
    title: {
      color: theme.text.primary,
      fontSize: 13,
      fontWeight: '600',
      lineHeight: 18,
      marginBottom: spacing.sm,
      ...rtl.copy,
    },
    titleLarge: { fontSize: 17, lineHeight: 24 },
    questionLarge: { fontSize: 15, lineHeight: 21 },
    optionTextLarge: { fontSize: 15, lineHeight: 21 },
    question: { color: theme.text.secondary, fontSize: 13, lineHeight: 18, marginBottom: spacing.sm, ...rtl.copy },
    option: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      paddingVertical: 8,
      paddingHorizontal: spacing.sm,
      borderRadius: 8,
      marginBottom: 4,
      gap: 10,
    },
    optionSelected: { backgroundColor: `${theme.text.accent}1f` },
    radioOuter: {
      width: 16,
      height: 16,
      borderRadius: 8,
      borderWidth: 1.5,
      borderColor: theme.text.secondary,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
      marginTop: 1,
    },
    radioOuterSelected: { borderColor: theme.text.accent },
    radioInner: { width: 8, height: 8, borderRadius: 4, backgroundColor: theme.text.accent },
    optionBody: { flex: 1, flexShrink: 1, minWidth: 0 },
    optionText: { color: theme.text.secondary, fontSize: 13, lineHeight: 18, ...rtl.copy },
    optionTextSelected: { color: theme.text.primary, fontWeight: '500' },
    optionDescription: { color: theme.status.idle, fontSize: 12, lineHeight: 16, marginTop: 2 },
    reviewRow: { paddingVertical: 8, paddingHorizontal: spacing.sm, borderRadius: 8, marginBottom: 4 },
    reviewQuestion: { color: theme.text.secondary, fontSize: 12, lineHeight: 16, ...rtl.copy },
    reviewAnswer: { color: theme.text.primary, fontSize: 13, fontWeight: '500', lineHeight: 18, ...rtl.copy },
    notice: { color: theme.text.warning, fontSize: 12, lineHeight: 16, marginVertical: spacing.sm, ...rtl.copy },
    submitButton: { alignItems: 'center', paddingVertical: 10, marginTop: 4, borderRadius: 8, backgroundColor: '#1f6feb' },
    submitButtonDisabled: { opacity: 0.4 },
    submitText: { color: '#ffffff', fontSize: 13, fontWeight: '600', ...rtl.copy },
    nav: { flexDirection: 'row', justifyContent: 'space-between', marginTop: spacing.sm },
    navButton: { paddingVertical: 8, paddingHorizontal: spacing.md },
    navButtonDisabled: { opacity: 0.4 },
    navText: { color: theme.text.accent, fontSize: 13, fontWeight: '600', ...rtl.copy },
  })
