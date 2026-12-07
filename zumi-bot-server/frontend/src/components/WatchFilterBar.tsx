import { useState } from 'react'
import { WATCH_FILTERS, WATCH_FILTER_DEFAULT, type WatchFilter } from '@zumibot/shared/watches'

/** All / Non-watchers / Watchers above the Routines and Workflows lists (docs/architecture/routines.md). */
export function WatchFilterBar({ value, onChange, label }: { value: WatchFilter; onChange: (f: WatchFilter) => void; label: string }) {
  return (
    <div className="seg watch-filter" role="group" aria-label={label} data-testid="watch-filter">
      {WATCH_FILTERS.map((f) => (
        <button key={f.value} type="button" aria-pressed={value === f.value} data-filter={f.value} onClick={() => onChange(f.value)}>
          {f.label}
        </button>
      ))}
    </div>
  )
}

const isFilter = (v: string | null): v is WatchFilter => WATCH_FILTERS.some((f) => f.value === v)

/** The list's filter, kept per list in this browser so leaving and coming back keeps it. Non-watchers until changed. */
export function useWatchFilter(list: 'routines' | 'workflows'): [WatchFilter, (f: WatchFilter) => void] {
  const key = `zumibot.watchFilter.${list}`
  const [value, setValue] = useState<WatchFilter>(() => {
    try {
      const v = localStorage.getItem(key)
      return isFilter(v) ? v : WATCH_FILTER_DEFAULT
    } catch {
      return WATCH_FILTER_DEFAULT
    }
  })
  const set = (f: WatchFilter): void => {
    setValue(f)
    try {
      localStorage.setItem(key, f)
    } catch {
      // Storage off (private mode): the choice lasts this visit only.
    }
  }
  return [value, set]
}
