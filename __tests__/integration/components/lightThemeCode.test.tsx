import React from 'react'
import { StyleSheet } from 'react-native'
import { render } from '@testing-library/react-native'
import { THEMES, type Theme } from '@/constants/theme'
import { CodeBlock } from '@/components/conversation/CodeBlock'
import { TerminalMarkdown } from '@/components/terminal/TerminalMarkdown'
import { parseMarkdown } from '@/lib/markdown'

const mockTheme: { current: Theme } = { current: THEMES.dark }
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => mockTheme.current,
  useIsGlass: () => false,
  ThemeProvider: ({ children }: { children: React.ReactNode }) => children,
}))

afterEach(() => {
  mockTheme.current = THEMES.dark
})

it('keeps the dark code palette out of a light theme', async () => {
  mockTheme.current = THEMES.light
  const { toJSON } = await render(<CodeBlock code="const a = 1" language="tsx" />)
  expect(JSON.stringify(toJSON())).not.toMatch(/#1E1E1E|#9CDCFE/i)
})

it('draws terminal markdown in the theme text colour', async () => {
  mockTheme.current = THEMES.light
  const { getByText } = await render(<TerminalMarkdown blocks={parseMarkdown('plain')} />)
  expect(StyleSheet.flatten(getByText('plain').props.style).color).toBe(THEMES.light.text.primary)
})

it('tints diff lines with the theme success and danger colours', async () => {
  mockTheme.current = THEMES.light
  const { getByText } = await render(<CodeBlock code={'+added\n-removed'} language="diff" />)
  const bg = (text: string) => {
    let node = getByText(text).parent
    while (node && !StyleSheet.flatten(node.props.style)?.backgroundColor) node = node.parent
    return node ? StyleSheet.flatten(node.props.style).backgroundColor : undefined
  }
  expect(bg('+added')).toBe(`${THEMES.light.text.success}2e`)
  expect(bg('-removed')).toBe(`${THEMES.light.text.danger}2e`)
})
