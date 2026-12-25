// The few extension APIs used here, typed by hand instead of one more pinned package.
declare namespace chrome {
  interface Event<F> {
    addListener(cb: F): void
    removeListener(cb: F): void
  }
  interface Port {
    disconnect(): void
    onDisconnect: Event<() => void>
  }
  interface Tab {
    id?: number
    windowId: number
    url?: string
    active: boolean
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
  const runtime: { onConnect: Event<(port: Port) => void> }
  const scripting: {
    executeScript<T>(
      o: { target: { tabId: number }; files: string[] } | { target: { tabId: number }; func: () => T }
    ): Promise<{ result?: Awaited<T> }[]>
  }
  const sidePanel: { open(o: { windowId: number }): Promise<void> }
  const storage: { local: StorageArea; session: StorageArea }
  const tabs: {
    captureVisibleTab(windowId: number, o: { format: 'png' }): Promise<string>
    connect(tabId: number, o: { name: string }): Port
    get(tabId: number): Promise<Tab>
    query(o: { active: true; windowId: number }): Promise<Tab[]>
  }
  const windows: { getCurrent(): Promise<{ id?: number }> }
}
