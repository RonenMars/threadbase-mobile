import { StyleSheet } from 'react-native'
import { AttemptCard } from '@/components/conversation/AttemptCard'
import { RunEndedRow } from '@/components/conversation/RunEndedRow'
import { RunStepStrip } from '@/components/conversation/RunStepStrip'
import conversationAr from '@/locales/ar/conversation.json'
import i18n from '@/test-utils/i18n-setup'
import { renderWithI18n } from '@/test-utils/render'
import type { LiveRunState } from '@/types/api'

const HEBREW = 'סקירת קוד'
const run: LiveRunState = {
  turnId: 't1',
  stale: false,
  flow: { name: 'build-feature' },
  steps: [{ id: 'review', label: HEBREW, kind: 'check' }],
  attempts: [],
  overruled: [],
}

describe('the parts of a run', () => {
  afterEach(() => i18n.changeLanguage('en'))

  it('lays a step name out in its own direction, whatever the app language', async () => {
    const card = await renderWithI18n(
      <AttemptCard attempt={{ step: 'review', attempt: 1, status: 'done' }} label={HEBREW} sentBackBy={HEBREW} />,
    )
    expect(StyleSheet.flatten(card.getByText(`${HEBREW} · attempt 1`).props.style).writingDirection).toBe('rtl')

    const strip = await renderWithI18n(<RunStepStrip run={run} />)
    expect(StyleSheet.flatten(strip.getByText(HEBREW).props.style).writingDirection).toBe('rtl')
  })

  it('joins the overruled steps with the separator of the app language', async () => {
    i18n.addResourceBundle('ar', 'conversation', conversationAr)
    await i18n.changeLanguage('ar')
    const view = await renderWithI18n(<RunEndedRow ending="finished" overruled={['a', 'b']} onRerun={jest.fn()} />)
    expect(view.getByText(/a، b/)).toBeTruthy()
  })
})
