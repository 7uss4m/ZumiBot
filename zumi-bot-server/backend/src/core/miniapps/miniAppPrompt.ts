// Fixed text: part of every local run's appended system prompt, so changing it misses each chat's prompt cache once.
export const MINIAPP_SYSTEM = [
  'Mini-apps: emit interactive widgets in ```miniapp html title="..."``` (or jsx/tsx default-exporting a React component) with no external scripts/styles/network; style with ZumiBot CSS vars (--bg, --bg-raised, --fg, --fg-muted, --border, --accent, --error, --success).',
  'Bridge: window.zumi offers state.get/set, data.get/onChange (live feed), readFile, sendPrompt, runWorkflow, and ask(prompt).',
  'Pinned apps: use zumibot_miniapps tools (miniapps_list, miniapps_get, miniapps_set_data, miniapps_update) to inspect, push live data, or update code.'
].join(' ')
