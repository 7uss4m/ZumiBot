// BPE pieces for wake phrases decoded by sherpa-onnx zipformer KWS (the model decodes by sound, not by spelling).
export const WAKE_LABEL = 'HEY_ZUMI'
export const WAKE_KEYWORDS: readonly string[] = ['▁HE Y ▁ Z O OM Y', '▁HE Y ▁ Z O O M I', '▁HE Y ▁ Z UM I']
export const WAKE_THRESHOLD = 0.25
export const WAKE_SCORE = 1.0

export const WAKE_MODEL_FILES = {
  encoder: 'encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx',
  decoder: 'decoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx',
  joiner: 'joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx'
} as const

/** Curated phonetic BPE variants for popular wake phrases. */
const PRESET_KEYWORDS: Record<string, readonly string[]> = {
  'hey zumi': WAKE_KEYWORDS,
  'hey jarvis': ['▁HE Y ▁ J AR V IS', '▁HE Y ▁ J AR V ES', '▁HE Y ▁ J AR V I S'],
  computer: ['▁COM P U TER', '▁C OM P U TER'],
  'hey nova': ['▁HE Y ▁ NO V A', '▁HE Y ▁ N O V A']
}

function parseTokenSet(tokensTxt: string): Set<string> {
  return new Set(
    tokensTxt
      .split('\n')
      .map((l) => l.trim().split(/\s+/)[0])
      .filter(Boolean)
  )
}

/** Greedy longest-match BPE tokenization of an English phrase against sherpa's `tokens.txt`. */
export function tokenizePhrase(phrase: string, tokensTxt: string): string | null {
  const known = parseTokenSet(tokensTxt)
  const words = phrase
    .toUpperCase()
    .replace(/[^A-Z\s]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
  if (words.length === 0) return null
  const pieces: string[] = []
  for (const w of words) {
    let rem = `▁${w}`
    while (rem.length > 0) {
      let matched = ''
      for (let len = rem.length; len >= 1; len--) {
        const sub = rem.slice(0, len)
        if (known.has(sub)) {
          matched = sub
          break
        }
      }
      if (!matched) {
        // Drop leading '▁' if bare word start isn't a token; otherwise fail safely.
        if (rem.startsWith('▁') && known.has('▁')) {
          pieces.push('▁')
          rem = rem.slice(1)
          continue
        }
        return null
      }
      pieces.push(matched)
      rem = rem.slice(matched.length)
    }
  }
  return pieces.join(' ')
}

/** Build validated BPE keyword lines for any configured wake phrase, falling back to Hey Zumi if unparseable. */
export function keywordsForPhrase(phrase: string | undefined, tokensTxt?: string): readonly string[] {
  const key = (phrase ?? 'Hey Zumi').trim().toLowerCase().replace(/\s+/g, ' ')
  const preset = PRESET_KEYWORDS[key]
  if (preset) {
    if (!tokensTxt) return preset
    const valid = preset.filter((k) => unknownTokens([k], tokensTxt).length === 0)
    if (valid.length > 0) return valid
  }
  if (tokensTxt) {
    const tok = tokenizePhrase(key, tokensTxt)
    if (tok && unknownTokens([tok], tokensTxt).length === 0) return [tok]
  }
  return WAKE_KEYWORDS
}

export const keywordsText = (phrase?: string, tokensTxt?: string): string =>
  keywordsForPhrase(phrase, tokensTxt)
    .map((k) => `${k} @${WAKE_LABEL}`)
    .join('\n')

// Tokens missing from tokens.txt: sherpa's WASM build aborts the whole module with exit(-1) on one, so check before use.
export function unknownTokens(keywords: readonly string[], tokensTxt: string): string[] {
  const known = parseTokenSet(tokensTxt)
  const unknown = new Set<string>()
  for (const k of keywords) for (const t of k.split(/\s+/)) if (t && !known.has(t)) unknown.add(t)
  return [...unknown]
}
