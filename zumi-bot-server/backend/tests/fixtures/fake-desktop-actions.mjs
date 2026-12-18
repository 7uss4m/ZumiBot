// The desktop action tools whose ask rules the fake desktop claude expects in `--settings`. Kept apart from
// DESKTOP_ACTION_TOOLS on purpose, so the e2e checks the app against its own list; a unit test pins the two together.
export const DESKTOP_ACTIONS = [
  'desktop_click',
  'desktop_drag',
  'desktop_scroll',
  'desktop_move',
  'desktop_type',
  'desktop_key',
  'desktop_launch',
  'desktop_focus',
  'desktop_actions'
]
// The user's own screen ("My computer"): one ask set covers both surfaces, so a computer-use run carries these too.
export const HOST_ACTIONS = DESKTOP_ACTIONS.map((t) => t.replace(/^desktop_/, 'my_computer_'))
export const HOST_SERVER = 'zumibot_computer'
// The ask rules every main run's one `--settings` carries beside them, computer use or not: process start
// (PROCESS_START_TOOL) and the Mini-App writes (MINIAPP_ASK_SETTINGS), each pinned by a unit test.
export const PROCESS_START = 'mcp__zumibot_processes__start'
export const MINIAPP_ASKS = [
  'mcp__zumibot_miniapps__miniapps_create',
  'mcp__zumibot_miniapps__miniapps_set_data',
  'mcp__zumibot_miniapps__miniapps_update',
  'mcp__zumibot_miniapps__miniapps_set_refresh'
]
/** What a plain main run's ask rules are, sorted. */
export const BASE_ASKS = [...MINIAPP_ASKS, PROCESS_START].sort()
