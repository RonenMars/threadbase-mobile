import { ptyLineFontSize } from '@/components/terminal/TerminalOutput'

describe('ptyLineFontSize', () => {
  it('keeps the base size on narrow panes and before layout', () => {
    expect(ptyLineFontSize(0)).toBe(12)
    expect(ptyLineFontSize(390)).toBe(12)
  })

  it('grows so 120 columns span a wide pane', () => {
    expect(ptyLineFontSize(1100)).toBe(15)
  })

  it('caps the size on very wide panes', () => {
    expect(ptyLineFontSize(3000)).toBe(18)
  })
})
