import type { Meta, StoryObj } from '@storybook/react-native-web-vite'
import { View } from 'react-native'
import { QuestionFormCarousel } from './QuestionFormCarousel'
import type { QuestionBlock } from '@/utils/parseQuestionBlock'

const block: QuestionBlock = {
  source: 'prompt',
  promptId: 'story-prompt',
  promptRevision: 1,
  form: true,
  questions: [
    {
      question: 'Which language should the new service use?',
      header: 'Language',
      questionId: 'q-lang',
      multiSelect: false,
      options: [
        { label: 'TypeScript', optionId: 'o-ts', description: 'Matches the rest of the repo' },
        { label: 'Go', optionId: 'o-go' },
      ],
    },
    {
      question: 'Which checks should run in CI?',
      questionId: 'q-checks',
      multiSelect: true,
      options: [
        { label: 'Lint', optionId: 'o-lint' },
        { label: 'Type check', optionId: 'o-tsc' },
        { label: 'Unit tests', optionId: 'o-unit' },
      ],
    },
  ],
}

const meta: Meta<typeof QuestionFormCarousel> = {
  title: 'Terminal/QuestionFormCarousel',
  component: QuestionFormCarousel,
  decorators: [(Story) => <View style={{ width: 360, padding: 12 }}><Story /></View>],
  args: { block, onSubmit: () => undefined },
}
export default meta

type Story = StoryObj<typeof QuestionFormCarousel>

export const Default: Story = {}
export const Submitting: Story = { args: { busy: true } }
export const NotReady: Story = { args: { verdict: 'form_not_ready' } }
export const PartlyAnswered: Story = { args: { verdict: 'partly_answered' } }
