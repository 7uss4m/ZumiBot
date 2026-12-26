// The few extension APIs used here, typed by hand instead of one more pinned package.
declare namespace chrome {
  interface Event<F> {
    addListener(cb: F): void
    removeListener(cb: F): void
  }
  interface Port {
    name: string
    disconnect(): void
    postMessage(m: unknown): void
    onMessage: Event<(m: unknown) => void>
    onDisconnect: Event<() => void>
  }
  interface Tab {
    id?: number
    windowId: number
    url?: string
    active: boolean
    status?: 'unloaded' | 'loading' | 'complete'
  }
  interface StorageArea {
    get(key: string): Promise<Record<string, unknown>>
    set(items: Record<string, unknown>): Promise<void>
    remove(key: string): Promise<void>
    setAccessLevel(o: { accessLevel: 'TRUSTED_CONTEXTS' }): Promise<void>
    onChanged: Event<(changes: Record<string, { newValue?: unknown }>) => void>
  }
  const action: { onClicked: Event<(tab: Tab) => void> }
  const commands: { onCommand: Event<(command: string, tab?: Tab) => void> }
  const dom: { openOrClosedShadowRoot(el: Element): ShadowRoot | null } | undefined
  const permissions: {
    request(o: { origins: string[] }): Promise<boolean>
    contains(o: { origins: string[] }): Promise<boolean>
    remove(o: { origins: string[] }): Promise<boolean>
  }
  const runtime: { onConnect: Event<(port: Port) => void>; getManifest(): { version_name?: string } }
  const scripting: {
    executeScript<T, A extends unknown[] = []>(
      o: { target: { tabId: number }; injectImmediately?: boolean } & ({ files: string[] } | { func: (...args: A) => T; args?: A })
    ): Promise<{ result?: Awaited<T> }[]>
  }
  const sidePanel: { open(o: { windowId: number }): Promise<void> }
  const storage: { local: StorageArea; session: StorageArea }
  const tabs: {
    captureVisibleTab(windowId: number, o: { format: 'png' }): Promise<string>
    connect(tabId: number, o: { name: string }): Port
    get(tabId: number): Promise<Tab>
    query(o: { active: true; windowId: number }): Promise<Tab[]>
    goBack(tabId: number): Promise<void>
    onActivated: Event<(e: { tabId: number; windowId: number }) => void>
    onUpdated: Event<(tabId: number, change: { status?: string }, tab: Tab) => void>
    onRemoved: Event<(tabId: number) => void>
  }
  const windows: { getCurrent(): Promise<{ id?: number }> }
}
