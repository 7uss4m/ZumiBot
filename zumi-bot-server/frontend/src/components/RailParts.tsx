import type { ReactNode } from 'react'

/** A rail icon and its dot or count, which sit on the icon's corner rather than the button's. */
export const RailIcon = ({ children }: { children: ReactNode }) => <span className="rail-ico">{children}</span>

/** The word under a rail icon: the button's aria-label already names it, so this stays out of the accessible name. */
export const RailLabel = ({ children }: { children: ReactNode }) => (
  <span className="rail-label" aria-hidden="true">
    {children}
  </span>
)
