// Width of the session list beside the stack on wide web windows.
export const SIDEBAR_DEFAULT_WIDTH = 400
export const SIDEBAR_MIN_WIDTH = 300
export const SIDEBAR_MAX_WIDTH = 720
export const SIDEBAR_RAIL_WIDTH = 56
// The right pane always keeps this much, however wide the list was saved on a bigger window.
const PANE_MIN_WIDTH = 400

/** The widest the list may be drawn in a frame of this width. */
export function maxSidebarWidth(frameWidth: number): number {
  return Math.min(SIDEBAR_MAX_WIDTH, frameWidth - PANE_MIN_WIDTH)
}

export function clampSidebarWidth(width: number | undefined, max = SIDEBAR_MAX_WIDTH): number {
  if (width == null || !Number.isFinite(width)) return SIDEBAR_DEFAULT_WIDTH
  return Math.min(max, Math.max(SIDEBAR_MIN_WIDTH, Math.round(width)))
}
