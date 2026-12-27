import { act } from 'react'
import renderer from 'react-test-renderer'
import { MessagePreview, openSearchTerm, pickMatch } from '@/components/sessions/shared/MessagePreview'

type Json = null | string | { children?: Json[] | null }

function collectText(node: Json): string {
  if (node == null) return ''
  if (typeof node === 'string') return node
  if (Array.isArray(node)) return node.map(collectText).join('')
  if (!node.children) return ''
  return node.children.map(collectText).join('')
}

function rendered(element: React.ReactElement): string {
  let tree: renderer.ReactTestRenderer | null = null
  act(() => {
    tree = renderer.create(element)
  })
  return collectText(tree!.toJSON() as unknown as Json)
}

/**
 * Text of the emphasised spans only. Highlighted parts are nested <Text> nodes
 * inside the outer preview <Text>; plain parts are bare strings.
 */
function highlighted(element: React.ReactElement): string[] {
  let tree: renderer.ReactTestRenderer | null = null
  act(() => {
    tree = renderer.create(element)
  })
  const root = tree!.toJSON() as { children?: unknown[] } | null
  return (root?.children ?? [])
    .filter((c): c is { children?: Json[] } => typeof c === 'object' && c != null)
    .map((c) => collectText(c as Json))
}

describe('MessagePreview', () => {
  it('renders firstMessage when mode is "first"', () => {
    const out = rendered(
      <MessagePreview mode="first" firstMessage={{ text: 'fix the metro path resolution' }} />,
    )
    expect(out).toContain('fix the metro path resolution')
  })

  it('renders lastMessage when mode is "last"', () => {
    const out = rendered(
      <MessagePreview mode="last" lastMessage={{ text: "I've updated metro.config.js" }} />,
    )
    expect(out).toContain("I've updated metro.config.js")
  })

  it('auto: short conversation prefers firstMessage', () => {
    const out = rendered(
      <MessagePreview
        mode="auto"
        messageCount={2}
        firstMessage={{ text: 'first' }}
        lastMessage={{ text: 'last' }}
      />,
    )
    expect(out).toBe('first')
  })

  it('auto: long conversation prefers lastMessage', () => {
    const out = rendered(
      <MessagePreview
        mode="auto"
        messageCount={50}
        firstMessage={{ text: 'first' }}
        lastMessage={{ text: 'last' }}
      />,
    )
    expect(out).toBe('last')
  })

  it('falls back to preview when first/last missing', () => {
    const out = rendered(<MessagePreview preview="summary from the server" />)
    expect(out).toBe('summary from the server')
  })

  it('falls back to lastOutput as the lowest tier', () => {
    const out = rendered(<MessagePreview lastOutput="zsh: command not found" />)
    expect(out).toBe('zsh: command not found')
  })

  it('strips terminal control codes from lastOutput and renders nothing when only codes are left', () => {
    expect(rendered(<MessagePreview lastOutput={'\x1b[31mzsh: command not found\x1b[0m\x1b[?25l'} />)).toBe('zsh: command not found')
    expect(rendered(<MessagePreview lastOutput={'\x1b[?25l \n'} />)).toBe('')
  })

  it('drops a first-message preview that only restates the row title', () => {
    const text = rendered(
      <MessagePreview
        mode="first"
        firstMessage={{ text: '# Implement ws v1' }}
        rowTitle="Implement ws v1"
      />,
    )
    expect(text).toBe('')
  })

  it('drops a truncated preview that is a prefix of the row title', () => {
    const long = 'Does the currently running session resume into the terminal view after a reconnect, and if so why does it lose scroll position'
    const text = rendered(<MessagePreview mode="first" firstMessage={{ text: long }} rowTitle={long} />)
    expect(text).toBe('')
  })

  it('keeps a preview that says something the title does not', () => {
    const text = rendered(
      <MessagePreview mode="last" lastMessage={{ text: 'Found three stalls over 9s.' }} rowTitle="Report slow requests" />,
    )
    expect(text).toBe('Found three stalls over 9s.')
  })

  it('returns null when nothing to render', () => {
    let r: renderer.ReactTestRenderer | null = null
    act(() => {
      r = renderer.create(<MessagePreview />)
    })
    expect(r!.toJSON()).toBeNull()
  })

  it('returns null when mode is "none" even with data', () => {
    let r: renderer.ReactTestRenderer | null = null
    act(() => {
      r = renderer.create(
        <MessagePreview mode="none" firstMessage={{ text: 'x' }} preview="y" lastOutput="z" />,
      )
    })
    expect(r!.toJSON()).toBeNull()
  })

  it('truncates with an ellipsis when text exceeds maxChars', () => {
    const long = 'a'.repeat(120)
    const out = rendered(<MessagePreview firstMessage={{ text: long }} maxChars={20} />)
    expect(out.length).toBeLessThanOrEqual(20)
    expect(out.endsWith('…')).toBe(true)
  })

  it('collapses internal whitespace and strips newlines', () => {
    const out = rendered(
      <MessagePreview firstMessage={{ text: 'line one\n\n  line   two\nline three' }} />,
    )
    expect(out).toBe('line one line two line three')
  })

  it('highlights case-insensitive search matches', () => {
    let tree: renderer.ReactTestRenderer | null = null
    act(() => {
      tree = renderer.create(
        <MessagePreview firstMessage={{ text: 'fix the Metro bundler crash' }} highlight="metro" />,
      )
    })
    const json = JSON.stringify(tree!.toJSON())
    expect(json).toContain('Metro') // original case preserved
    expect(
      rendered(
        <MessagePreview firstMessage={{ text: 'fix the Metro bundler crash' }} highlight="metro" />,
      ),
    ).toBe('fix the Metro bundler crash')
  })

  describe('search matches', () => {
    it('renders the content snippet in place of first/last/preview', () => {
      const out = rendered(
        <MessagePreview
          lastMessage={{ text: 'generic tail message' }}
          preview="server summary"
          matches={[{ field: 'content', snippet: 'reconnect timeout was not cleared', highlights: [{ start: 10, end: 17 }] }]}
        />,
      )
      expect(out).toBe('reconnect timeout was not cleared')
    })

    it('emphasises the given ranges, not the query length', () => {
      // FTS ranges follow token boundaries: searching "timeout" hits "timeoutMs".
      const parts = highlighted(
        <MessagePreview
          highlight="timeout"
          matches={[{ field: 'content', snippet: 'cleared the timeoutMs handle', highlights: [{ start: 12, end: 21 }] }]}
        />,
      )
      expect(parts).toEqual(['timeoutMs'])
    })

    it('renders every range in one snippet', () => {
      const parts = highlighted(
        <MessagePreview
          matches={[{
            field: 'content',
            snippet: '…socket close then socket reopen…',
            highlights: [{ start: 1, end: 7 }, { start: 19, end: 25 }],
          }]}
        />,
      )
      expect(parts).toEqual(['socket', 'socket'])
    })

    it('emphasises the corrected word the streamer found, not the typo that was typed', () => {
      const parts = highlighted(
        <MessagePreview
          highlight="recnonect"
          matches={[{ field: 'content', snippet: 'the reconnect timeout was not cleared', highlights: [{ start: 4, end: 13 }] }]}
        />,
      )
      expect(parts).toEqual(['reconnect'])
    })

    it('renders a metadata hit plain when highlights are absent', () => {
      const el = (
        <MessagePreview matches={[{ field: 'gitBranch', snippet: 'feat/reconnect-timeout' }]} />
      )
      expect(rendered(el)).toBe('feat/reconnect-timeout')
      expect(highlighted(el)).toEqual([])
    })

    it('prefers the content match over a metadata match listed first', () => {
      const out = rendered(
        <MessagePreview
          matches={[
            { field: 'projectName', snippet: 'tb-mobile' },
            { field: 'content', snippet: 'the body hit', highlights: [{ start: 4, end: 8 }] },
          ]}
        />,
      )
      expect(out).toBe('the body hit')
    })

    it('collapses newlines inside a snippet without shifting offsets', () => {
      const el = (
        <MessagePreview
          matches={[{ field: 'content', snippet: 'first line\n\n  socket   closed', highlights: [{ start: 14, end: 20 }] }]}
        />
      )
      expect(rendered(el)).toBe('first line socket closed')
      expect(highlighted(el)).toEqual(['socket'])
    })

    it('drops out-of-range, inverted and overlapping ranges but keeps the snippet', () => {
      const el = (
        <MessagePreview
          matches={[{
            field: 'content',
            snippet: 'socket closed',
            highlights: [
              { start: 0, end: 6 },
              { start: 3, end: 9 },
              { start: 99, end: 120 },
              { start: 8, end: 2 },
            ],
          }]}
        />
      )
      expect(rendered(el)).toBe('socket closed')
      expect(highlighted(el)).toEqual(['socket'])
    })

    it('clamps a range that runs past the end of the snippet', () => {
      const parts = highlighted(
        <MessagePreview matches={[{ field: 'content', snippet: 'socket', highlights: [{ start: 0, end: 99 }] }]} />,
      )
      expect(parts).toEqual(['socket'])
    })

    it('falls back to the normal preview when no match is usable', () => {
      const out = rendered(
        <MessagePreview
          preview="server summary"
          matches={[{ field: 'content', snippet: '   ' }]}
        />,
      )
      expect(out).toBe('server summary')
    })

    it('skips a metadata match that only repeats the row title', () => {
      // No session name, so the title falls back to the project path and a
      // projectName hit would print the same string twice.
      const out = rendered(
        <MessagePreview
          rowTitle="tmux/plugins/tmux-ai-necromancer"
          preview="the actual first message"
          matches={[{ field: 'projectName', snippet: 'tmux/plugins/tmux-ai-necromancer' }]}
        />,
      )
      expect(out).toBe('the actual first message')
    })

    it('keeps a metadata match that names a field the title does not show', () => {
      const out = rendered(
        <MessagePreview
          rowTitle="tmux/plugins/tmux-ai-necromancer"
          preview="the actual first message"
          matches={[{ field: 'toolNames', snippet: 'Bash Read Edit' }]}
        />,
      )
      expect(out).toBe('Bash Read Edit')
    })

    it('keeps a content match even when it matches the title', () => {
      const out = rendered(
        <MessagePreview
          rowTitle="socket"
          matches={[{ field: 'content', snippet: 'socket', highlights: [{ start: 0, end: 6 }] }]}
        />,
      )
      expect(out).toBe('socket')
    })

    it('emphasises the query when a snippet carries no ranges', () => {
      // The `preview` last-resort field, and any streamer older than 1.62.0.
      const el = (
        <MessagePreview
          highlight="tmux"
          matches={[{ field: 'preview', snippet: 'Move the tmux-ai-necromancer plugin out of dotfiles' }]}
        />
      )
      expect(rendered(el)).toBe('Move the tmux-ai-necromancer plugin out of dotfiles')
      expect(highlighted(el)).toEqual(['tmux'])
    })

    it('trusts wire ranges over the query when both are available', () => {
      const parts = highlighted(
        <MessagePreview
          highlight="tmux"
          matches={[{ field: 'content', snippet: 'tmux and tmux', highlights: [{ start: 9, end: 13 }] }]}
        />,
      )
      expect(parts).toEqual(['tmux'])
    })

    it('mode "none" suppresses the snippet too', () => {
      let r: renderer.ReactTestRenderer | null = null
      act(() => {
        r = renderer.create(
          <MessagePreview mode="none" matches={[{ field: 'content', snippet: 'body hit' }]} />,
        )
      })
      expect(r!.toJSON()).toBeNull()
    })
  })
})

/**
 * The merged conversation card (app/index.tsx) calls pickMatch to decide whether
 * a row is a search hit. Its generic path renders one truncated line, so the
 * card only swaps in MessagePreview when there is really a snippet to show.
 */
describe('pickMatch', () => {
  it('returns null when there is nothing usable to render', () => {
    expect(pickMatch(undefined)).toBeNull()
    expect(pickMatch(null)).toBeNull()
    expect(pickMatch([])).toBeNull()
    expect(pickMatch([{ field: 'content', snippet: '   ' }])).toBeNull()
  })

  it('prefers a content hit over a metadata hit listed first', () => {
    const picked = pickMatch([
      { field: 'projectName', snippet: 'tb-mobile' },
      { field: 'content', snippet: 'the body hit' },
    ])
    expect(picked?.field).toBe('content')
  })

  it('still returns a metadata hit when that is all there is', () => {
    expect(pickMatch([{ field: 'gitBranch', snippet: 'feat/x' }])?.field).toBe('gitBranch')
  })
})

describe('openSearchTerm', () => {
  const hit = (snippet: string, start: number, end: number) => [
    { field: 'content', snippet, highlights: [{ start, end }] },
  ]

  it('opens with the found word when the typed word is a typo', () => {
    expect(openSearchTerm('recnonect', hit('the reconnect timeout was not cleared', 4, 13))).toBe('reconnect')
  })

  it('keeps the typed text when the snippet contains it', () => {
    expect(openSearchTerm('reconnect', hit('the reconnect timeout', 4, 13))).toBe('reconnect')
  })

  it('keeps the typed text when only the letter case differs', () => {
    expect(openSearchTerm('RECONNECT', hit('the Reconnect timeout', 4, 13))).toBe('RECONNECT')
  })

  it('keeps a partial word as typed', () => {
    expect(openSearchTerm('reconn', hit('the reconnect timeout', 4, 13))).toBe('reconn')
  })

  it('keeps several typed words as typed', () => {
    expect(openSearchTerm('recnonect timeout', hit('the reconnect timeout', 4, 13))).toBe('recnonect timeout')
  })

  it('trims the typed text before comparing', () => {
    expect(openSearchTerm('  recnonect  ', hit('the reconnect timeout', 4, 13))).toBe('reconnect')
  })

  it('takes the first highlighted range in the snippet, not in the list', () => {
    const matches = [{
      field: 'content',
      snippet: 'the reconnect then the reconnect again',
      highlights: [{ start: 22, end: 31 }, { start: 4, end: 13 }],
    }]
    expect(openSearchTerm('recnonect', matches)).toBe('reconnect')
  })

  it('uses each row\'s own word', () => {
    expect(openSearchTerm('recnonect', hit('a reconnect here', 2, 11))).toBe('reconnect')
    expect(openSearchTerm('recnonect', hit('a reconnects here', 2, 12))).toBe('reconnects')
  })

  it('keeps the typed text when the row has no matches (older streamer)', () => {
    expect(openSearchTerm('recnonect', undefined)).toBe('recnonect')
    expect(openSearchTerm('recnonect', [])).toBe('recnonect')
  })

  it('keeps the typed text when the content match has no ranges', () => {
    expect(openSearchTerm('recnonect', [{ field: 'content', snippet: 'the reconnect timeout' }])).toBe('recnonect')
    expect(openSearchTerm('recnonect', [{ field: 'content', snippet: 'the reconnect timeout', highlights: [] }])).toBe('recnonect')
  })

  it.each([
    ['out of bounds', 40, 50],
    ['inverted', 13, 4],
    ['empty', 4, 4],
    ['negative', -2, 5],
    ['fractional', 4.5, 13],
  ])('keeps the typed text for an invalid range (%s)', (_name, start, end) => {
    expect(openSearchTerm('recnonect', hit('the reconnect timeout', start, end))).toBe('recnonect')
  })

  it('keeps the typed text when only a metadata field matched', () => {
    const matches = [{ field: 'projectName', snippet: 'reconnect-app', highlights: [{ start: 0, end: 9 }] }]
    expect(openSearchTerm('recnonect', matches)).toBe('recnonect')
  })

  it('reads the content match even when a metadata match is listed first', () => {
    const matches = [
      { field: 'projectName', snippet: 'other-app', highlights: [{ start: 0, end: 5 }] },
      ...hit('the reconnect timeout', 4, 13),
    ]
    expect(openSearchTerm('recnonect', matches)).toBe('reconnect')
  })

  it('returns nothing for an empty query', () => {
    expect(openSearchTerm(undefined, hit('the reconnect', 4, 13))).toBeUndefined()
    expect(openSearchTerm('   ', hit('the reconnect', 4, 13))).toBe('   ')
  })
})
