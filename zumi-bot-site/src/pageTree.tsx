import { StrictMode, type ComponentType, type ReactNode } from 'react'

/** The tree a page renders: the same in the build's prerender and in the browser, so hydration matches. */
export function pageTree(Page: ComponentType): ReactNode {
  return (
    <StrictMode>
      <Page />
    </StrictMode>
  )
}
