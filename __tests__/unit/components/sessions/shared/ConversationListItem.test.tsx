import { act } from 'react'
import renderer from 'react-test-renderer'
import { StyleSheet, View, type ViewProps } from 'react-native'
import { dark } from '@/constants/theme'
import { ConversationListItem } from '@/components/sessions/shared/ConversationListItem'
import { LiveDot } from '@/components/sessions/LiveDot'

const NOW = new Date(2026, 4, 15, 14, 35, 0)

type Json = null | string | { type?: string; props?: Record<string, unknown>; children?: Json[] | null }

function collectText(node: Json): string {
  if (node == null) return ''
  if (typeof node === 'string') return node
  if (Array.isArray(node)) return node.map(collectText).join('')
  if (!node.children) return ''
  return node.children.map(collectText).join('')
}

function render(element: React.ReactElement) {
  let r: renderer.ReactTestRenderer | null = null
  act(() => {
    r = renderer.create(element)
  })
  return r!
}

describe('ConversationListItem', () => {
  beforeAll(() => {
    jest.useFakeTimers().setSystemTime(NOW)
  })
  afterAll(() => {
    jest.useRealTimers()
  })

  it('renders a title when provided', async () => {
    const tree = await render(
      <ConversationListItem
        title="Fix metro bundler crash"
        timestamp={NOW.getTime() - 5 * 60 * 1000}
        messageCount={42}
        branch="main"
      />,
    )
    const text = collectText(tree.toJSON() as unknown as Json)
    expect(text).toContain('Fix metro bundler crash')
    expect(text).toContain('14:30')
    expect(text).toContain('main')
    expect(text).toContain('main · 42 messages')
  })

  it('counts a conversation with no messages', async () => {
    const tree = await render(
      <ConversationListItem title="Empty" timestamp={NOW.getTime()} messageCount={0} />,
    )
    expect(collectText(tree.toJSON() as unknown as Json)).toContain('0 messages')
  })

  it('falls back to path suffix when no title', async () => {
    const tree = await render(
      <ConversationListItem
        path="/Users/ronenmars/Desktop/dev/ai-tools/tb-streamer"
        timestamp={NOW.getTime() - 60 * 60 * 1000}
      />,
    )
    const text = collectText(tree.toJSON() as unknown as Json)
    expect(text).toContain('tb-streamer')
  })

  it('disambiguates colliding paths via smart mode siblings', async () => {
    const a = '/Users/ronenmars/Desktop/dev/ai-tools/tb-streamer'
    const b = '/Users/ronenmars/work/archive/tb-streamer'
    const tree = await render(
      <ConversationListItem path={a} siblings={[a, b]} timestamp={NOW.getTime() - 60_000} />,
    )
    const text = collectText(tree.toJSON() as unknown as Json)
    // Both end in "tb-streamer" so smart suffix needs at least 2 segments.
    expect(text).toContain('ai-tools/tb-streamer')
  })

  it('renders the tier word on a session row and keeps the time', async () => {
    const tree = await render(
      <ConversationListItem
        title="active session"
        timestamp={NOW.getTime() - 60_000}
        tier="working"
      />,
    )
    const text = collectText(tree.toJSON() as unknown as Json)
    expect(text).toContain('Working')
    expect(text).not.toContain('LIVE')
    expect(text).toContain('14:34')
  })

  it('shows no state word on a resumable row', async () => {
    const tree = await render(<ConversationListItem title="held" tier="resumable" />)
    expect(collectText(tree.toJSON() as unknown as Json)).not.toContain('Resumable')
  })

  it('drops the leading dot when the state badge already shows one', async () => {
    const tree = await render(
      <ConversationListItem title="running" density="compact" leading="dot" tier="working" />,
    )
    expect(collectText(tree.toJSON() as unknown as Json)).toContain('Working')
    expect((tree.root as renderer.ReactTestInstance).findAllByType(LiveDot)).toHaveLength(1)
  })

  it('uses one quarter-height static dot for an External session rail with no known state', async () => {
    const tree = await render(
      <ConversationListItem
        title="watched"
        density="compact"
        leading="dot"
        tier="external"
        testID="external-session"
      />,
    )
    expect(collectText(tree.toJSON() as unknown as Json)).not.toContain('External')
    const root = tree.root as renderer.ReactTestInstance
    const [rail] = root
      .findAllByType(View)
      .filter((node) => node.props.testID === 'external-session-status-marker')
    const handleLayout = rail.props.onLayout as (event: {
      nativeEvent: { layout: { height: number } }
    }) => void
    act(() => handleLayout({ nativeEvent: { layout: { height: 40 } } }))

    const dots = root.findAllByType(LiveDot)
    expect(dots).toHaveLength(1)
    const [dot] = dots
    expect(dot.props).toMatchObject({ live: false, color: dark.status.running, size: 10 })
  })

  it.each([
    ['working', true, dark.status.running, 'External, working'],
    ['waiting', true, dark.status.waiting, 'External, waiting'],
    ['idle', false, dark.status.idle, 'External, idle'],
    [null, false, dark.status.running, 'External'],
    [undefined, false, dark.status.running, 'External'],
  ] as const)('draws and names the External dot for %s', async (state, live, color, label) => {
    const tree = await render(
      <ConversationListItem
        title="watched"
        tier="external"
        externalTurnState={state}
        testID="external-session"
        onPress={jest.fn()}
      />,
    )
    const root = tree.root as renderer.ReactTestInstance
    const [rail] = root
      .findAllByType(View)
      .filter((node) => node.props.testID === 'external-session-status-marker')
    const handleLayout = rail.props.onLayout as (event: {
      nativeEvent: { layout: { height: number } }
    }) => void
    act(() => handleLayout({ nativeEvent: { layout: { height: 40 } } }))

    const [dot] = root.findAllByType(LiveDot)
    expect(dot.props).toMatchObject({ live, color })
    expect(rail.props.accessibilityLabel).toBe(label)
    // A label on the row would replace the title, preview and time a screen reader reads.
    const row = tree.toJSON() as unknown as { props: Record<string, unknown> }
    expect(row.props.accessibilityRole).toBe('button')
    expect(row.props.accessibilityLabel).toBeUndefined()
    expect(rail.props.accessible).toBeUndefined()
    expect(collectText(tree.toJSON() as unknown as Json)).toContain('watched')
  })

  describe.each([
    { activeServerCount: 2 },
    { activeServerCount: 1, forceServerChip: true },
    { activeServerCount: 1, showServer: 'always' as const },
  ])('External dot with server identity: %j', (serverProps) => {
    it.each([
      ['working', true, dark.status.running, 'External, working'],
      ['waiting', true, dark.status.waiting, 'External, waiting'],
      ['idle', false, dark.status.idle, 'External, idle'],
      [null, false, dark.status.running, 'External'],
      [undefined, false, dark.status.running, 'External'],
    ] as const)('keeps the %s dot alongside the server strip and chip', (state, live, color, label) => {
      const tree = render(
        <ConversationListItem
          title="watched"
          density="compact"
          leading="none"
          tier="external"
          externalTurnState={state}
          serverLabel="Mac"
          serverColor="#123456"
          {...serverProps}
          testID="external-session"
          onPress={jest.fn()}
        />,
      )
      const root = tree.root as renderer.ReactTestInstance
      const dots = root.findAllByType(LiveDot)
      expect(dots).toHaveLength(1)
      expect(dots[0].props).toMatchObject({ live, color, size: 7 })
      const [marker] = root.findAllByType(View)
        .filter((node) => node.props.testID === 'external-session-status-marker')
      expect(marker.props.accessibilityLabel).toBe(label)
      expect(root.findAllByType(View).some((node) => {
        const style = StyleSheet.flatten(node.props.style as ViewProps['style'])
        return style?.width === 3 && style?.backgroundColor === '#123456'
      })).toBe(true)
      const text = collectText(tree.toJSON() as unknown as Json)
      expect(text).toContain('Mac')
      expect(text).toContain('watched')
      expect((tree.toJSON() as unknown as { props: Record<string, unknown> }).props.accessibilityLabel).toBeUndefined()
    })
  })

  it('keeps an empty leading slot when no state badge renders', async () => {
    const tree = await render(
      <ConversationListItem title="plain conversation" density="compact" leading="dot" />,
    )
    const root = tree.root as renderer.ReactTestInstance
    expect(root.findAllByType(LiveDot)).toHaveLength(0)
    expect(root.findAllByType(View).map((node) => ({
      style: node.props.style,
      children: node.props.children,
    }))).toEqual(expect.arrayContaining([
      expect.objectContaining({ style: expect.objectContaining({ width: 12 }), children: undefined }),
    ]))
  })

  it('shows the server chip when multi-server and showServer=auto', async () => {
    const tree = await render(
      <ConversationListItem
        title="x"
        timestamp={NOW.getTime() - 60_000}
        serverLabel="tb-ak"
        serverColor="#4ade80"
        activeServerCount={3}
      />,
    )
    const text = collectText(tree.toJSON() as unknown as Json)
    expect(text).toContain('tb-ak')
  })

  it('hides the server chip when only one active server (auto)', async () => {
    const tree = await render(
      <ConversationListItem
        title="x"
        timestamp={NOW.getTime() - 60_000}
        serverLabel="tb-ak"
        activeServerCount={1}
      />,
    )
    const text = collectText(tree.toJSON() as unknown as Json)
    expect(text).not.toContain('tb-ak')
  })

  it('honors showServer=always even with one active server', async () => {
    const tree = await render(
      <ConversationListItem
        title="x"
        timestamp={NOW.getTime() - 60_000}
        serverLabel="tb-ak"
        activeServerCount={1}
        showServer="always"
      />,
    )
    const text = collectText(tree.toJSON() as unknown as Json)
    expect(text).toContain('tb-ak')
  })

  it('renders the preview line in auto mode (short conversation → first)', async () => {
    const tree = await render(
      <ConversationListItem
        title="topic"
        timestamp={NOW.getTime() - 60_000}
        messageCount={2}
        firstMessage={{ text: 'fix the metro path issue' }}
        lastMessage={{ text: "I've patched metro" }}
      />,
    )
    const text = collectText(tree.toJSON() as unknown as Json)
    expect(text).toContain('fix the metro path issue')
    expect(text).not.toContain("I've patched metro")
  })

  it('renders the search snippet in place of the generic preview', async () => {
    const tree = await render(
      <ConversationListItem
        title="topic"
        timestamp={NOW.getTime() - 60_000}
        preview="generic summary"
        matches={[{ field: 'content', snippet: 'reconnect timeout was not cleared', highlights: [{ start: 10, end: 17 }] }]}
      />,
    )
    const text = collectText(tree.toJSON() as unknown as Json)
    expect(text).toContain('reconnect timeout was not cleared')
    expect(text).not.toContain('generic summary')
  })

  it('omits the preview line when previewMode=none', async () => {
    const tree = await render(
      <ConversationListItem
        title="topic"
        timestamp={NOW.getTime() - 60_000}
        firstMessage={{ text: 'this should be hidden' }}
        previewMode="none"
      />,
    )
    const text = collectText(tree.toJSON() as unknown as Json)
    expect(text).not.toContain('this should be hidden')
  })

  it('highlights matches in both title and preview when highlight is set', async () => {
    const tree = await render(
      <ConversationListItem
        title="Fix Metro path issue"
        firstMessage={{ text: 'the metro bundler is broken' }}
        timestamp={NOW.getTime() - 60_000}
        highlight="metro"
      />,
    )
    const text = collectText(tree.toJSON() as unknown as Json)
    expect(text).toContain('Metro')
    expect(text).toContain('metro bundler')
  })

  it('chip density omits the trailing meta column', async () => {
    const tree = await render(
      <ConversationListItem
        title="quick chip"
        timestamp={NOW.getTime() - 60_000}
        density="chip"
        leading="none"
      />,
    )
    const text = collectText(tree.toJSON() as unknown as Json)
    expect(text).toContain('quick chip')
    expect(text).not.toContain('14:35')
    expect(text).not.toContain('14:34')
  })

  it('renders an accessible time label on the time text', async () => {
    const tree = await render(
      <ConversationListItem
        title="x"
        timestamp={NOW.getTime() - 5 * 60 * 1000}
      />,
    )
    const json = JSON.stringify(tree.toJSON())
    expect(json).toMatch(/2026/) // verbose accessibilityLabel contains the year (locale-invariant)
  })
})
