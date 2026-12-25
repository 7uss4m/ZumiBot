import { useEffect, useState } from 'react'

/** Whether `value` has stayed the same for `ms`. */
export function useQuiet(value: string, ms: number): boolean {
  // The value it went quiet on, so a change counts at once, in the same render.
  const [settled, setSettled] = useState<string | null>(null)
  useEffect(() => {
    const t = setTimeout(() => setSettled(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return settled === value
}
