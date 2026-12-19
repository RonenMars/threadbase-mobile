import { useCallback, useEffect, useRef, type RefObject } from 'react'

type ScrollToEndable = {
  scrollToEnd: (params?: { animated?: boolean }) => void
}

/**
 * Keep a newly opened list pinned to the true content bottom.
 *
 * FlashList `startRenderingFromBottom` / a single `onLoad` `scrollToEnd`
 * place the last *row*, using estimated heights. A last message taller than
 * the viewport therefore opens at that row's start. Re-run `scrollToEnd`
 * after each content-size change (markdown / code / images finishing layout)
 * until the user leaves the tail — then stop, so later measurement cannot yank
 * the reader back.
 *
 * Drag (`onScrollBeginDrag`) is not enough: on web, wheel, trackpad, and the
 * scrollbar never fire it, so a content-size change while the pin is still
 * armed snaps an idle chat to the end mid-scroll.
 */
export function useInitialScrollToEnd(
  listRef: RefObject<ScrollToEndable | null>,
  enabled: boolean,
) {
  const pinRef = useRef(enabled)
  const lastOffsetRef = useRef<number | null>(null)

  useEffect(() => {
    if (!enabled) pinRef.current = false
  }, [enabled])

  const stickToEnd = useCallback(() => {
    if (!pinRef.current) return
    listRef.current?.scrollToEnd({ animated: false })
  }, [listRef])

  const releasePin = useCallback(() => {
    pinRef.current = false
  }, [])

  // Offset moving toward older content is a user leaving the tail. Layout
  // growth and stickToEnd only keep or raise the offset, so they stay pinned.
  const noteScrollOffset = useCallback((y: number) => {
    const last = lastOffsetRef.current
    lastOffsetRef.current = y
    if (last != null && y < last - 1) pinRef.current = false
  }, [])

  // Re-arm after the caller decides something the reader was waiting at the tail
  // for has arrived. The pin is what makes `stickToEnd` chase a layout that
  // settles over several frames, so re-arming — not a one-off `scrollToEnd` —
  // is what lands on the true bottom of tall new content. The next drag
  // (or scroll-up) releases it again.
  const repin = useCallback(() => {
    pinRef.current = true
    lastOffsetRef.current = null
  }, [])

  return { stickToEnd, releasePin, noteScrollOffset, repin }
}
