let armed: (() => void) | null = null

/** Stash the helper's replace/dismiss so the leave guard can finish it through the router. */
export function armLiveSurfaceNavigation(run: () => void): void {
  armed = run
}

export function peekLiveSurfaceNavigation(): (() => void) | null {
  return armed
}

export function takeLiveSurfaceNavigation(): (() => void) | null {
  const run = armed
  armed = null
  return run
}

export function clearLiveSurfaceNavigation(): void {
  armed = null
}
