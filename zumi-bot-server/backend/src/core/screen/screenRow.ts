import { SCREEN_ROW_NOT_SHARED, SCREEN_ROW_SHARED } from '@zumibot/shared/screen'

/**
 * What a screen_look row stores. The CLI's result text names a frame as `[image]` (the parsers keep no image data), so a shared
 * look is told from a refusal by that mark alone; the frame and the tool's own sentences never reach an item.
 */
export const screenRowResult = (content: string, isError: boolean): string =>
  !isError && content.startsWith('[image]') ? SCREEN_ROW_SHARED : SCREEN_ROW_NOT_SHARED
