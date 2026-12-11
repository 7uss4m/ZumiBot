import { SHAPE_PATHS, shapeOf } from '@zumibot/shared/botShapes'
import { isHex } from '@zumibot/shared/embedLook'

/**
 * An agent's icon as a stand-alone image for the widget's `<img>`: the shape the app draws (body, then eyes as holes) in one
 * fill; `darkFill` is the one a dark page gets (an `<img>` svg follows the page's color scheme). An SVG in an `<img>` cannot
 * run script, and this one holds only a path and a media rule: the dynamic parts, the fills, are #rrggbb checked here, and
 * the path data comes from our own table.
 */
export function agentIconSvg(icon: string | null, fill: string, darkFill?: string): string {
  const color = isHex(fill) ? fill.toLowerCase() : '#ffffff'
  const s = SHAPE_PATHS[shapeOf(icon)]
  const dark = isHex(darkFill) ? `<style>@media (prefers-color-scheme:dark){path{fill:${darkFill.toLowerCase()}}}</style>` : ''
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">${dark}<path d="${s.body} ${s.eyes}" fill="${color}" fill-rule="evenodd"/></svg>`
}
