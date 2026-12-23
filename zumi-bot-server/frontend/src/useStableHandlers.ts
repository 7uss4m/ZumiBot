import { useState } from 'react'
import { stableHandlers } from './state/rowMemo'

/** The object with each function kept as one identity that calls the latest render's (stableHandlers). */
export function useStableHandlers<T extends object>(next: T): T {
  const [stable] = useState(stableHandlers)
  return stable(next)
}
