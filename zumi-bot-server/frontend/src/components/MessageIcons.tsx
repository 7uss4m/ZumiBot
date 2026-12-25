// The icons the message toolbar shares with the code block, the tasks tray and the composer. Their own file: the
// toolbar's menus reach the socket (`api`), which the code block's pure-render tests cannot load.
export function ReplyIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M6.5 3.5 2.75 7.25 6.5 11M3 7.25h6.25a4 4 0 0 1 4 4v1.25"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function CopyIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.75" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path
        d="M10.5 3.25A1.75 1.75 0 0 0 8.75 2.5h-4.5A1.75 1.75 0 0 0 2.5 4.25v4.5c0 .8.53 1.47 1.25 1.68"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  )
}

export function CheckIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M3.5 8.5 6.5 11.5 12.5 4.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function BoardIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <rect x="2.5" y="2.5" width="11" height="11" rx="2" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M5.5 5.5v5M8 5.5v3M10.5 5.5v4.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  )
}

export function ThumbUpIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M5.25 7.25V13.5H3a.75.75 0 0 1-.75-.75V8c0-.41.34-.75.75-.75zM5.25 7.25 7.7 2.8a1.1 1.1 0 0 1 2.05.55V6.5h2.6a1.3 1.3 0 0 1 1.28 1.54l-.72 4.1a1.5 1.5 0 0 1-1.48 1.36H5.25"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function ThumbDownIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M5.25 8.75V2.5H3a.75.75 0 0 0-.75.75V8c0 .41.34.75.75.75zM5.25 8.75 7.7 13.2a1.1 1.1 0 0 0 2.05-.55V9.5h2.6a1.3 1.3 0 0 0 1.28-1.54l-.72-4.1a1.5 1.5 0 0 0-1.48-1.36H5.25"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function SpeakerIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M2.75 6.25h2.5L8.5 3.5v9L5.25 9.75h-2.5z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      <path
        d="M10.75 5.75a3.2 3.2 0 0 1 0 4.5M12.6 4a5.6 5.6 0 0 1 0 8"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  )
}

export function StopIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <rect x="4.25" y="4.25" width="7.5" height="7.5" rx="1.25" fill="currentColor" />
    </svg>
  )
}
