const mockLogSendTapTrace = jest.fn()
const mockEndSpan = jest.fn()
jest.mock('@/services/sentry', () => ({
  logSendTapTrace: (fields: Record<string, number>) => mockLogSendTapTrace(fields),
  startSendTapSpan: () => mockEndSpan,
}))

function load(channel: string | undefined) {
  if (channel === undefined) delete process.env.EXPO_PUBLIC_BUILD_CHANNEL
  else process.env.EXPO_PUBLIC_BUILD_CHANNEL = channel
  let mod: typeof import('@/lib/sendTrace')
  jest.isolateModules(() => {
    mod = require('@/lib/sendTrace')
  })
  return mod!
}

describe('sendTrace', () => {
  beforeEach(() => {
    jest.useFakeTimers()
    mockLogSendTapTrace.mockClear()
    mockEndSpan.mockClear()
    jest.spyOn(console, 'log').mockImplementation(() => {})
  })
  afterEach(() => {
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  it('does nothing outside the QA channel', () => {
    const t = load('Production')
    t.sendTapStart(5, 0)
    t.sendTapMark('post.start')
    jest.advanceTimersByTime(5000)
    expect(mockLogSendTapTrace).not.toHaveBeenCalled()
  })

  it('reports one trace per tap with the memo runs and what changed', () => {
    const t = load('QA')
    const deps = { pendingSends: [] as object[], turnInFlight: false }
    t.sendTapMemo({ ms: 1, historical: 10, live: 0, pending: 0, out: 10 }, deps)
    t.sendTapStart(12, 1)
    t.sendTapMark('post.start')
    t.sendTapMark('post.done')
    t.sendTapMemo({ ms: 7, historical: 10, live: 0, pending: 1, out: 11 }, { ...deps, pendingSends: [{}] })
    jest.advanceTimersByTime(4100)

    expect(mockLogSendTapTrace).toHaveBeenCalledTimes(1)
    const fields = mockLogSendTapTrace.mock.calls[0][0]
    expect(fields).toMatchObject({ memo_runs: 1, memo_max_ms: 7, historical_messages: 10, output_messages: 11, draft_chars: 12, attachments: 1 })
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('changed: pendingSends'))
  })

  it('closes the open window when the next tap arrives', () => {
    const t = load('QA')
    t.sendTapStart(1, 0)
    t.sendTapStart(2, 0)
    expect(mockLogSendTapTrace).toHaveBeenCalledTimes(1)
    expect(mockLogSendTapTrace.mock.calls[0][0]).toMatchObject({ window_closed_by_new_tap: 1 })
  })
})
