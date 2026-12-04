// The start/end time and weekday controls Night Shift's panel and Settings › Notifications' quiet hours share (same markup, own test ids).
export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

export function TimeRange({
  start,
  end,
  testId,
  onStart,
  onEnd
}: {
  start: string
  end: string
  testId: string // `${testId}-start`, `${testId}-end`
  onStart: (v: string) => void
  onEnd: (v: string) => void
}) {
  return (
    <span className="night-times">
      <input
        type="time"
        className="field"
        data-testid={`${testId}-start`}
        aria-label="Start"
        value={start}
        onChange={(e) => e.target.value !== '' && onStart(e.target.value)}
      />
      <span aria-hidden="true">to</span>
      <input
        type="time"
        className="field"
        data-testid={`${testId}-end`}
        aria-label="End"
        value={end}
        onChange={(e) => e.target.value !== '' && onEnd(e.target.value)}
      />
    </span>
  )
}

/** Seven day buttons; `labelId` names the group, `dayTestId(d)` each button's test id. */
export function DayPicker({
  days,
  labelId,
  testId,
  dayTestId,
  onToggle
}: {
  days: number[]
  labelId: string
  testId: string
  dayTestId: (d: number) => string
  onToggle: (d: number) => void
}) {
  return (
    <span className="night-days" role="group" aria-labelledby={labelId} data-testid={testId}>
      {WEEKDAYS.map((name, d) => (
        <button
          key={name}
          type="button"
          className={days.includes(d) ? 'night-day on' : 'night-day'}
          aria-pressed={days.includes(d)}
          aria-label={name}
          data-testid={dayTestId(d)}
          onClick={() => onToggle(d)}
        >
          {name[0]}
        </button>
      ))}
    </span>
  )
}
