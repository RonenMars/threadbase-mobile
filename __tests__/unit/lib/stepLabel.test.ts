import { stepLabel } from '@/lib/stepLabel'

describe('stepLabel', () => {
  const both = { id: 'review', label: { he: 'סקירה', en: 'Review' } }

  it('uses the label in the app language', () => {
    expect(stepLabel(both, 'he')).toBe('סקירה')
  })

  it('falls back to English for a language the label does not have', () => {
    expect(stepLabel(both, 'ru')).toBe('Review')
  })

  it('uses a plain label in every language', () => {
    expect(stepLabel({ id: 'review', label: 'Second look' }, 'he')).toBe('Second look')
  })

  it.each([
    ['no label', { id: 'review' }],
    ['an empty label', { id: 'review', label: '' }],
    ['no language the app can use', { id: 'review', label: { fr: 'Revue' } }],
  ])('shows the step id with %s', (_name, step) => {
    expect(stepLabel(step, 'ru')).toBe('review')
  })
})
