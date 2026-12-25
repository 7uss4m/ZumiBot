import type { ProofManifest, ProofSkip } from '@zumibot/shared/proof'
import type {
  BrowserCommand,
  BrowserConfig,
  BrowserFill,
  BrowserFrame,
  BrowserHandoff,
  BrowserInput,
  BrowserOwner,
  BrowserRecordMessage,
  BrowserResult,
  BrowserStatus,
  BrowserTab,
  BrowserTarget,
  BrowserViewport
} from '@zumibot/shared/browser'
import type { RecTarget } from '@zumibot/shared/browserRecording'
export type * from '@zumibot/shared/browser'
import type { PickRequest, PickShotRequest } from './browserPick'

export interface BrowserDownloadSource extends AsyncIterable<Uint8Array> {
  readonly retainsSource?: true
  readonly sourceId?: string
}
export interface BrowserFileHooks {
  sourceClosed?(sourceId: string): Promise<void> | void
  download(
    source: BrowserDownloadSource,
    name: string,
    generation: string,
    signal?: AbortSignal
  ): Promise<{ id: string; name: string; size: number }>
}
export interface BrowserAdapter {
  launch(profileDir: string, config: BrowserConfig, files?: BrowserFileHooks): Promise<BrowserInstance>
}
/**
 * What the page recorder saw, worker to manager only. `value` is the one place a typed value exists: never log it or pass it on
 * before the manager has classified it. A target's role and name come up to SCRUB_MARGIN longer than BROWSER_CUTS, like an
 * observation's: the manager scrubs vault secrets, then cuts (`cutBrowserResult` style), as for any page string. `grab.text` is
 * cut at 2 000 + SCRUB_MARGIN for the same reason.
 */
export type RawRecEvent = { tabId: string } & (
  | { kind: 'click'; target: RecTarget }
  | { kind: 'value'; target: RecTarget; value: string; password: boolean } // final value on blur/next action
  | { kind: 'select'; target: RecTarget; values: string[] }
  | { kind: 'press'; target: RecTarget; key: 'Enter' | 'Tab' | 'Escape' }
  | { kind: 'grab'; target: RecTarget; text: string }
  | { kind: 'fileChooser' }
)
export type ProofEvent = { kind: 'check'; id: number; text: string[] } | { kind: 'limit' } | { kind: 'failed' }
export interface ProofClip {
  kind: 'clip' | 'pictures' | null
  manifest: ProofManifest
  steps: { atMs: number | null; skip?: ProofSkip }[]
}
export interface BrowserInstance {
  startProof(o: { dir: string; origin: string; ffmpeg: string | null }, on: (e: ProofEvent) => void): Promise<void>
  markProof(m: { step: number; state: 'start' | 'done' | 'failed' }): Promise<void>
  pauseProof(why: 'signIn' | 'control' | 'help' | null): Promise<void>
  releaseProof(checkId: number, clean: boolean): Promise<void>
  finishProof(): Promise<ProofClip>
  readonly scale: number
  readonly generation: string
  isClosed(): boolean
  status(): {
    tabs: BrowserTab[]
    activeTabId: string | null
    dialog?: import('@zumibot/shared/browser').BrowserDialog | null
    fileChooser?: { tabId: string; multiple: boolean } | null
    /** The last top-level load of each tab, in epoch ms: how the after-shot sees a dev server's full reload. */
    loads?: Record<string, { url: string; at: number }>
  }
  execute(command: BrowserCommand, signal: AbortSignal, uploadPaths?: string[]): Promise<BrowserResult>
  /** One vault value into one element, after the host and element checks; the result never holds the value. */
  fill(fill: BrowserFill, signal: AbortSignal): Promise<BrowserResult>
  /** The element under a point of the page: `hover` answers its rect and label, otherwise the whole pick (CleanPick) with its crop. */
  pick(request: PickRequest, signal: AbortSignal): Promise<BrowserResult>
  /**
   * The after-shot of a picked element: finds `url` among the tabs (opens it when none has it), waits for the network to idle,
   * re-finds the element and shoots it. Answers `{ base64, width, height, matched, reopened }`; the bytes go only to the server.
   */
  pickShot(request: PickShotRequest, signal: AbortSignal): Promise<BrowserResult>
  input(input: BrowserInput, signal: AbortSignal): Promise<void>
  invalidateReferences(): Promise<void>
  /** Resize every tab to the viewer's surface; frames follow at that size and pixel density. */
  setViewport(viewport: BrowserViewport): Promise<void>
  startFrames(onFrame: (frame: BrowserFrame) => void): Promise<void>
  stopFrames(): Promise<void>
  /**
   * Reports what a person does in the pages (trusted clicks, values, selects, Enter/Tab/Escape, file choosers) until
   * `stopRecording`. It sees every trusted input event, an agent's Playwright clicks included: that none show up is the manager's
   * doing, since recording needs the viewer's control, which blocks agent commands. Stopping first reports a value still being typed. Starting again replaces
   * the callback.
   */
  startRecording(onEvent: (e: RawRecEvent) => void): Promise<void>
  stopRecording(): Promise<void>
  /** While on, the next click on an element reports `grab` (its text) instead of `click`, and never reaches the page; then off again. */
  setGrab(on: boolean): void
  onChanged(cb: () => void): () => void
  close(): Promise<void>
}
/** A failed launch still reserves capacity until this instance confirms teardown. */
export class BrowserLaunchCleanupError extends Error {
  constructor(readonly instance: BrowserInstance) {
    super('Browser launch cleanup could not be confirmed')
  }
}
export interface BrowserViewer {
  id: string
  sessionKey: string
  signal?: AbortSignal
  sendStatus(status: BrowserStatus): void
  sendFrame(frame: BrowserFrame): void
  /** The recording's classified steps (never a value); the socket adds its watch id. Viewers that cannot record leave it out. */
  sendRecording?(message: Omit<BrowserRecordMessage, 'type' | 'watchId'>): void
}
export interface BrowserSubscription {
  close(): Promise<void>
}
/** Server callbacks for one proof turn; no uploaded media enters this interface. */
export interface ProofHooks {
  /** null when the address is allowed, else the sentence the agent gets. */
  allow(url: string): Promise<string | null>
  dir: string
  ffmpeg: string | null
  step(n: number, state: 'start' | 'done' | 'failed', note?: string): void
  started(steps: string[]): void
  finished(clip: ProofClip): Promise<void>
  none(reason: string): void
  /** proofStart was refused with this code; the card can name the cause better than the agent. */
  refused?(code: string): void
}
export interface BrowserManager {
  beginProof(turnId: string, hooks: ProofHooks): () => Promise<void>
  registerTurn(turnId: string, callback: (handoff: BrowserHandoff) => Promise<void>): () => void
  status(agent: string): Promise<BrowserStatus>
  run(owner: BrowserOwner, command: BrowserCommand, signal: AbortSignal): Promise<BrowserResult>
  watch(target: BrowserTarget, viewer: BrowserViewer): Promise<BrowserSubscription>
  connect(target: BrowserTarget, viewer: BrowserViewer, options: { frames: false }): Promise<BrowserSubscription>
  takeControl(viewerId: string): Promise<void>
  releaseControl(viewerId: string): Promise<void>
  /**
   * Teach by demo. `on` needs the viewer's control and takes it when nobody holds it (refused when another viewer does); `off`
   * ends the recording and keeps the draft (`onRecordingEnded`). Losing control or a restart ends it the same way.
   */
  record(viewerId: string, on: boolean): Promise<void>
  /** Arms the one-shot "grab text" tool for this viewer's recording, or disarms it. */
  grab(viewerId: string, on: boolean): Promise<void>
  input(viewerId: string, input: BrowserInput): Promise<void>
  /** A visible viewer's surface size; the controller's wins, then the latest, then the default. */
  resize(viewerId: string, viewport: BrowserViewport): Promise<void>
  /** The element under a point of the page, for a viewer that need not hold control. A hover answers its rect and label; a pick answers the chip. */
  pick(viewerId: string, at: { generation: string; tabId: string; x: number; y: number }, hover: boolean): Promise<BrowserResult>
  navigate(viewerId: string, command: BrowserCommand, location?: Pick<BrowserInput, 'generation' | 'tabId'>): Promise<BrowserResult>
  stageUpload(
    viewerId: string,
    location: Pick<BrowserInput, 'generation' | 'tabId'>,
    source: AsyncIterable<Uint8Array>,
    name: string
  ): Promise<{ id: string; name: string; size: number }>
  answer(viewerId: string, requestId: string, decision: 'done' | 'cancel'): Promise<void>
  /** The after-shot of a picked element: a server-owned command under a lease of its own. The PNG is the caller's alone. */
  pickShot(owner: BrowserOwner, request: PickShotRequest, signal: AbortSignal): Promise<BrowserResult>
  /** Whether a tab on `url` loaded at or after `since` (epoch ms): 'closed' when no live tab is on it, 'timeout' when none did in time. */
  waitForLoad(
    profileId: string,
    url: string,
    since: number,
    timeoutMs: number,
    signal: AbortSignal
  ): Promise<'loaded' | 'timeout' | 'closed'>
  endTurn(turnId: string): Promise<void>
  /** Browser handover (workflows): a finished Browser step's browser stays open for the run's next Agent step of the same agent. */
  reserve(agent: string, key: string, ms: number): Promise<void>
  handOver(key: string, chatId: string): void
  dropReservation(key: string): void
  clear(agent: string): Promise<void>
  renameAgent(from: string, to: string): Promise<void>
  removeAgents(names: readonly string[]): Promise<void>
  close(): Promise<void>
}
