import { firstStrongDirection, messageLineDirection } from '@/lib/rtl'

describe('firstStrongDirection', () => {
  it('reads Hebrew and Arabic as rtl', () => {
    expect(firstStrongDirection('שלום world')).toBe('rtl')
    expect(firstStrongDirection('مرحبا')).toBe('rtl')
  })

  it('reads Latin and Cyrillic as ltr', () => {
    expect(firstStrongDirection('hello שלום')).toBe('ltr')
    expect(firstStrongDirection('Привет')).toBe('ltr')
  })

  it('skips digits and punctuation to the first letter', () => {
    expect(firstStrongDirection('1. — שלום')).toBe('rtl')
  })

  it('returns null with no letters', () => {
    expect(firstStrongDirection('123 !?')).toBeNull()
  })
})

describe('messageLineDirection', () => {
  it('app follows the app direction regardless of text', () => {
    expect(messageLineDirection('app', 'rtl', 'hello')).toBe('rtl')
  })

  it('ltr and rtl are fixed', () => {
    expect(messageLineDirection('ltr', 'rtl', 'שלום')).toBe('ltr')
    expect(messageLineDirection('rtl', 'ltr', 'hello')).toBe('rtl')
  })

  it('auto follows the text and falls back to the app direction', () => {
    expect(messageLineDirection('auto', 'rtl', 'hello')).toBe('ltr')
    expect(messageLineDirection('auto', 'ltr', 'שלום')).toBe('rtl')
    expect(messageLineDirection('auto', 'rtl', '42')).toBe('rtl')
  })
})
