// BPE pieces of "Hey Zumi" in three spellings the model may hear (the model decodes by sound, not by spelling).
export const WAKE_LABEL = 'HEY_ZUMI'
export const WAKE_KEYWORDS: readonly string[] = ['▁HE Y ▁ Z O OM Y', '▁HE Y ▁ Z O O M I', '▁HE Y ▁ Z UM I']
export const WAKE_THRESHOLD = 0.25
export const WAKE_SCORE = 1.0

export const WAKE_MODEL_FILES = {
  encoder: 'encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx',
  decoder: 'decoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx',
  joiner: 'joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx'
} as const

export const keywordsText = (): string => WAKE_KEYWORDS.map((k) => `${k} @${WAKE_LABEL}`).join('\n')

// Tokens missing from tokens.txt: sherpa's WASM build aborts the whole module with exit(-1) on one, so check before use.
export function unknownTokens(keywords: readonly string[], tokensTxt: string): string[] {
  const known = new Set(
    tokensTxt
      .split('\n')
      .map((l) => l.trim().split(/\s+/)[0])
      .filter(Boolean)
  )
  const unknown = new Set<string>()
  for (const k of keywords) for (const t of k.split(/\s+/)) if (t && !known.has(t)) unknown.add(t)
  return [...unknown]
}
