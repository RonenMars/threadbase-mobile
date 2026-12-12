import { conversationTier } from '@/lib/externalSession'

describe('conversationTier', () => {
  it('is external for a conversation running outside Threadbase', () => {
    expect(conversationTier({ ownership: 'external', processLiveness: 'alive' })).toBe('external')
  })

  it('keys on processLiveness alone, so the list-row and detail shapes agree', () => {
    expect(conversationTier({ processLiveness: 'alive' })).toBe('external')
  })

  it('is undefined for a row from a streamer without the fields', () => {
    expect(conversationTier({})).toBeUndefined()
  })

  it('is undefined for ownership without liveness', () => {
    expect(conversationTier({ ownership: 'external' })).toBeUndefined()
  })

  it('is working for a conversation a Threadbase session is running', () => {
    expect(conversationTier({ liveSessionStatus: 'running' })).toBe('working')
  })

  it('is needsYou for a conversation a Threadbase session is waiting on', () => {
    expect(conversationTier({ liveSessionStatus: 'waiting_input' })).toBe('needsYou')
  })

  it('lets the session status outrank the outside-process tier', () => {
    expect(
      conversationTier({ processLiveness: 'alive', liveSessionStatus: 'waiting_input' }),
    ).toBe('needsYou')
  })

  it('ignores a status from a newer streamer that this build does not know', () => {
    // a newer streamer's value, forced past the type the way the wire does it
    expect(conversationTier({ liveSessionStatus: 'paused' as 'running' & 'paused' })).toBeUndefined()
  })
})
