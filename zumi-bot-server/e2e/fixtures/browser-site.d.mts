export function browserSite(options?: { watch?: string }): Promise<{
  url: string
  hostUrl: string
  liveLoads(): number
  oversized: { bytes: number; finished: boolean; closed: boolean }
  setRecVariant(n: 1 | 2): void
  close(): Promise<void>
}>
