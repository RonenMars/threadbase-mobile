// Width of the session list docked beside the stack on wide web windows.
export const SIDEBAR_DEFAULT_WIDTH = 400
export const SIDEBAR_MIN_WIDTH = 300
// The split starts at 1440 CSS px, so this always leaves the right pane 670px or more.
export const SIDEBAR_MAX_WIDTH = 720
export const SIDEBAR_RAIL_WIDTH = 56

export function clampSidebarWidth(width: number | undefined): number {
  if (width == null || !Number.isFinite(width)) return SIDEBAR_DEFAULT_WIDTH
  return Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, Math.round(width)))
}
