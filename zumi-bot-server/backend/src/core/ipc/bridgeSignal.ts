import type { RequestId } from '@modelcontextprotocol/sdk/types.js'

/** What a call waits on besides the SDK's own cancel: a stdio bridge adds its lifetime and its transport's write failures. */
export type CallSignal = (extra: { signal: AbortSignal; requestId: RequestId }) => AbortSignal
export const callSignalOnly: CallSignal = (extra) => extra.signal
