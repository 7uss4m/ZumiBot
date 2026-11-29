import { useSyncExternalStore } from 'react'
import { screenCapture } from './screenCapture'

/** Re-renders on every capture change (held, countdown, error); read the state from `screenCapture` afterwards. */
export function useScreenCapture(): typeof screenCapture {
  useSyncExternalStore(
    (cb) => screenCapture.subscribe(cb),
    () => screenCapture.version()
  )
  return screenCapture
}
