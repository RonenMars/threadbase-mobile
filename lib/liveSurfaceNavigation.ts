import { clientLog } from '@/lib/clientLog'

let armed: (() => void) | null = null

/** Stash the helper's replace/dismiss so the leave guard can finish it through the router. */
export function armLiveSurfaceNavigation(run: () => void): void {
  clientLog.info('liveNav', 'arm', { hadPrior: armed != null })
  armed = run
}

export function peekLiveSurfaceNavigation(): (() => void) | null {
  return armed
}

export function takeLiveSurfaceNavigation(): (() => void) | null {
  const run = armed
  armed = null
  clientLog.info('liveNav', 'take', { hit: run != null })
  return run
}

export function clearLiveSurfaceNavigation(): void {
  clientLog.info('liveNav', 'clear', { wasArmed: armed != null })
  armed = null
}
