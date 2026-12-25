import { createHash } from 'node:crypto'
import type { CDPSession, Page } from 'playwright-core'

// The page cannot read this world's observer or replace its DOM accessors.
const source = `(() => {
  const text = new Set();
  const roots = new WeakSet();
  const blocks = new Set();
  const observers = [];
  const signInSelector = 'input[type=password],[autocomplete=one-time-code]';
  let signInHistory = false;
  let raf;

  const readElement = el => {
    if (el.matches(signInSelector) && el.getClientRects().length) signInHistory = true;
    if ('value' in el) text.add(String(el.value));
    for (const key of ['alt', 'title', 'placeholder', 'aria-label']) {
      if (el.hasAttribute(key)) text.add(el.getAttribute(key));
    }
    if (el.shadowRoot) {
      watch(el.shadowRoot);
      read(el.shadowRoot);
    }
  };
  const read = root => {
    if (root.body) text.add(root.body.innerText);
    if (root.innerText) text.add(root.innerText);
    if (root.textContent) text.add(root.textContent);
    if (root.nodeType === 1) readElement(root);
    for (const el of root.querySelectorAll('*')) readElement(el);
  };
  const watch = root => {
    if (roots.has(root)) return;
    roots.add(root);
    const observer = new MutationObserver(records => {
      for (const record of records) {
        if (record.oldValue) text.add(record.oldValue);
        const el = record.target.nodeType === 1 ? record.target : record.target.parentElement;
        // Read a shared block once before the next paint, even when many descendants changed.
        if (el) blocks.add(el.closest('div,p,section,article,form,body') || el);
        for (const node of record.removedNodes) {
          if (node.textContent) text.add(node.textContent);
        }
      }
    });
    observers.push(observer);
    observer.observe(root, {
      subtree: true,
      childList: true,
      characterData: true,
      characterDataOldValue: true,
      attributes: true,
      attributeOldValue: true,
      attributeFilter: ['value', 'alt', 'title', 'placeholder', 'aria-label']
    });
  };
  const sample = () => {
    for (const block of blocks) read(block);
    blocks.clear();
    // Property-only fills produce no attribute mutation.
    for (const el of document.querySelectorAll('input,textarea,select')) readElement(el);
    raf = requestAnimationFrame(sample);
  };
  watch(document);
  raf = requestAnimationFrame(sample);
  globalThis.__proofStop = () => {
    cancelAnimationFrame(raf);
    for (const observer of observers) observer.disconnect();
    text.clear();
    blocks.clear();
    delete globalThis.__proofRead;
  };
  globalThis.__proofRead = () => {
    read(document);
    const signIn = [...document.querySelectorAll(signInSelector)].some(el => el.getClientRects().length);
    const fields = document.querySelectorAll('input,textarea,select').length > 0;
    const result = { text: [...text], signIn: signIn || signInHistory, fields };
    text.clear();
    signInHistory = false;
    return result;
  };
})()`

// A new document paints late: Chrome keeps the old picture until the first paint, at most about half a second.
const presented = `new Promise((done) => {
  const wait = () => {
    if (!performance.getEntriesByType('paint').length && performance.now() < 600) return requestAnimationFrame(wait);
    requestAnimationFrame(() => requestAnimationFrame(() => done(true)));
  };
  wait();
})`
const PRESENTED_MS = 1500

const digest = (text: string) => createHash('sha256').update(text).digest('base64')

/** Reads text history in isolated worlds; any missing frame makes the caller fail closed. */
export class ProofWatch {
  private script?: string
  private worlds = new Set<number>()
  // Digests, not text: a long page that keeps changing would otherwise fill the worker's memory.
  private covered = new Set<string>()
  private sent: string[] = []
  private own: string[] = []
  private carry: string[] = []
  private lost = false
  private failNext = false
  constructor(
    private session: CDPSession,
    private page: Page
  ) {}
  /** What the last read showed may leave the page before the next one, so an uncertified read counts for that one too. */
  release(clean: boolean) {
    if (clean) for (const text of this.sent) this.covered.add(digest(text))
    this.carry = clean ? [] : this.own
    this.sent = []
    this.own = []
  }
  async start() {
    // A frame that went away took the text it showed since the last check with it.
    this.session.on('Page.frameDetached', () => {
      this.lost = true
    })
    this.session.on('Page.frameNavigated', (event) => {
      if (event.frame?.parentId || !event.frame) this.lost = true
    })
    this.script = (await this.session.send('Page.addScriptToEvaluateOnNewDocument', { source, worldName: 'zumibot-proof' })).identifier
    // The first read only installs the observer; what the page shows now then counts for the first check.
    await this.read().catch(() => {})
    this.lost = this.failNext = false
    await this.read().catch(() => {})
    this.release(false)
  }
  async stop() {
    if (this.script) await this.session.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: this.script }).catch(() => {})
    await Promise.all(
      [...this.worlds].map((contextId) =>
        this.session.send('Runtime.evaluate', { contextId, expression: 'globalThis.__proofStop?.()' }).catch(() => {})
      )
    )
    this.worlds.clear()
  }
  /** True once the screen shows the document as it is now, not a picture from before. */
  async presented(): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const { frameTree } = await this.session.send('Page.getFrameTree')
      const contextId = await this.world(frameTree.frame.id)
      const shown = this.session.send('Runtime.evaluate', { contextId, expression: presented, awaitPromise: true, returnByValue: true })
      const late = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), PRESENTED_MS)
      })
      return (await Promise.race([shown, late]))?.result.value === true
    } catch {
      return false
    } finally {
      clearTimeout(timer)
    }
  }
  private async world(frameId: string): Promise<number> {
    const { executionContextId } = await this.session.send('Page.createIsolatedWorld', { frameId, worldName: 'zumibot-proof' })
    this.worlds.add(executionContextId)
    return executionContextId
  }
  async read(): Promise<{ text: string[]; signIn: boolean; fields: boolean }> {
    const again = this.failNext
    const lost = this.lost
    this.failNext = this.lost = false
    let found: { text: string[]; signIn: boolean; fields: boolean }
    try {
      found = await this.readFrames()
    } catch {
      // The unread text may still be on screen when the next check starts.
      this.failNext = true
      throw new Error('proof_unreadable')
    }
    this.own = found.text.filter((value) => !this.covered.has(digest(value)))
    if (again) throw new Error('proof_unreadable')
    if (lost) throw new Error('proof_unreadable_frame_lost')
    this.sent = [...new Set([...this.carry, ...this.own])]
    return { ...found, text: this.sent }
  }
  private async readFrames(): Promise<{ text: string[]; signIn: boolean; fields: boolean }> {
    const { frameTree } = await this.session.send('Page.getFrameTree')
    let count = 0
    const text: string[] = []
    let signIn = false
    let fields = false
    const visit = async (tree: typeof frameTree): Promise<void> => {
      const contextId = await this.world(tree.frame.id)
      count++
      const result = await this.session.send('Runtime.evaluate', {
        contextId,
        expression: `typeof __proofRead === 'function' ? __proofRead() : null`,
        returnByValue: true
      })
      // Installing after a document has painted cannot certify its earlier frames.
      if (!result.result.value || result.exceptionDetails) {
        await this.session.send('Runtime.evaluate', { contextId, expression: source })
        throw new Error('proof_unreadable')
      }
      const value = result.result.value as { text: string[]; signIn: boolean; fields: boolean }
      text.push(...value.text)
      signIn ||= value.signIn
      fields ||= value.fields
      for (const child of tree.childFrames ?? []) await visit(child)
    }
    await visit(frameTree)
    // A frame in another process is missing from this session's tree.
    if (count !== this.page.frames().length) throw new Error('proof_unreadable')
    return { text, signIn, fields }
  }
}
