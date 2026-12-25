import { SPEECH_MAX_CHARS } from './voice'

/**
 * A reply as it should be read aloud: markdown marks, code blocks, tables' rules, math and bare links dropped, link and
 * image text kept. Code is skipped, not read: a voice spelling out braces helps nobody. Pure, so the page and tests share it.
 */
export function speechText(md: string): string {
  return (
    md
      .replace(/\r\n?/g, '\n')
      // Fenced code (an unclosed fence runs to the end, as the renderer shows it) and display math.
      .replace(/^[ \t]*(```|~~~)[^\n]*\n[\s\S]*?(?:^[ \t]*\1[ \t]*$|(?![\s\S]))/gm, '\n')
      .replace(/\$\$[\s\S]*?\$\$/g, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<\/?[a-zA-Z][^>\n]*>/g, ' ')
      // Links and images keep their text; a bare URL is noise when spoken.
      .replace(/!?\[([^\]\n]*)\]\([^)\s]*(?:\s+"[^"\n]*")?\)/g, '$1')
      .replace(/<?\bhttps?:\/\/[^\s>)]*[^\s>).,!?;:'"]>?/g, ' ')
      // Table rules go; cells read as a list.
      .replace(/^[ \t]*\|?[ \t]*:?-{2,}:?[ \t]*(\|[ \t]*:?-{2,}:?[ \t]*)*\|?[ \t]*(\n|$)/gm, '')
      .replace(
        /^[ \t]*\|(.*)\|[ \t]*$/gm,
        (_m, cells: string) =>
          cells
            .split('|')
            .map((c) => c.trim())
            .filter(Boolean)
            .join(', ') + '.'
      )
      // Rules, headings, quotes, bullets and task boxes.
      .replace(/^[ \t]*([-*_])([ \t]*\1){2,}[ \t]*$/gm, '')
      .replace(/^[ \t]{0,3}(#{1,6}[ \t]+|>[ \t]?)+/gm, '')
      .replace(/^[ \t]*(?:[-*+]|\d{1,3}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/gm, '')
      // Emphasis and inline code marks; the words stay.
      .replace(/\*\*|__|~~|`+/g, '')
      .replace(/(^|[\s(])[*_]([^\s*_][^*_\n]*?)[*_](?=[\s).,!?;:]|$)/gm, '$1$2')
      .replace(/\$([^$\n]+)\$/g, '$1')
      // Tidy: no space runs, at most one blank line.
      .replace(/[ \t]+/g, ' ')
      .replace(/ ([.,!?;:،؟])/g, '$1')
      .replace(/ *\n */g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  )
}

/**
 * Cut to `max` characters: at the last sentence end in the second half, else the last space, else hard. `cut` says
 * whether anything was dropped, so the page can say the rest was not read.
 */
export function capSpeech(text: string, max = SPEECH_MAX_CHARS): { text: string; cut: boolean } {
  if (text.length <= max) return { text, cut: false }
  const head = text.slice(0, max)
  const ends = [...head.matchAll(/[.!?؟。\n]/g)].map((m) => (m.index ?? 0) + 1)
  const sentence = ends.length > 0 ? ends[ends.length - 1]! : 0
  if (sentence > max / 2) return { text: head.slice(0, sentence).trim(), cut: true }
  const space = head.lastIndexOf(' ')
  return { text: (space > max / 2 ? head.slice(0, space) : head).trim(), cut: true }
}
