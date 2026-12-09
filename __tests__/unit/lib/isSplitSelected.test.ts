import { isSplitSelected } from '@/lib/webModal'

describe('isSplitSelected', () => {
  it('is false with no open session', () => {
    expect(isSplitSelected(null, { id: 'a' })).toBe(false)
  })

  it('matches the session id', () => {
    expect(isSplitSelected('a', { id: 'a' })).toBe(true)
    expect(isSplitSelected('b', { id: 'a' })).toBe(false)
  })

  it('matches a row opened through its conversation id', () => {
    expect(isSplitSelected('c1', { id: 'a', boundConversationId: 'c1' })).toBe(true)
    expect(isSplitSelected('c2', { id: 'a', conversationId: 'c2' })).toBe(true)
  })

  it('does not match missing conversation ids', () => {
    expect(isSplitSelected('x', { id: 'a', boundConversationId: null, conversationId: undefined })).toBe(false)
  })
})
