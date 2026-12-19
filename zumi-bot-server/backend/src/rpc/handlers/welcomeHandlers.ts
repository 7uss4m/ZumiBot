import type { AreaHandlers, HandlerDeps } from './deps'

export type WelcomeHandlerDeps = Pick<HandlerDeps, 'welcome'>

/** The Welcome back card (docs/architecture/welcome-back.md). */
export function createWelcomeHandlers(d: WelcomeHandlerDeps): AreaHandlers {
  return {
    'welcome:get': () => d.welcome.get(),
    'welcome:active': () => d.welcome.active(),
    'welcome:dismiss': () => d.welcome.dismiss()
  }
}
