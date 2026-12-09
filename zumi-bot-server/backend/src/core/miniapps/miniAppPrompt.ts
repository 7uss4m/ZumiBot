// Fixed text: part of every local run's appended system prompt, so changing it misses each chat's prompt cache once.
// The exact bridge shapes are spelled out because an agent cannot see the widget run and otherwise guesses them.
export const MINIAPP_SYSTEM = [
  'Mini-apps: interactive widgets the user can open. A one-off widget goes in a ```miniapp html title="..."``` block (or jsx/tsx) in your reply, with its data written into the code.',
  'For anything with live data (a dashboard, tracker, queue), call the zumibot_miniapps tool miniapps_create(title, format, code, data) instead: it pins the app to Apps with its first data feed and returns its id; later miniapps_set_data(id, json) replaces the feed without asking. To keep it fresh, write a script that prints the feed JSON, then call miniapps_set_refresh(id, every, how) with "how" naming the exact command and that its output goes to miniapps_set_data.',
  'Code: no network, external scripts, styles or fonts; links open in a new tab. jsx/tsx may import only react and react-dom and must default-export a component. Style with CSS vars --bg, --bg-raised, --fg, --fg-muted, --border, --accent, --error, --success.',
  'window.zumi (all calls return promises): data.get() -> {value, updatedAt} or null (null in an unpinned widget); data.onChange(cb) calls cb({value, updatedAt}) on each new feed and returns an unsubscribe function; state.get(key?) and state.set(key, value) keep small UI state; readFile(path) -> {ok, content} or {ok:false, error}, for text files in the chat folder.',
  'Only from a click handler: sendPrompt(text) sends a message to the chat; ask(prompt) -> answer string, a read-only question to the chat agent; runWorkflow(name).',
  'You cannot see the widget run: after the user opens it, miniapps_get(id) returns its code, data and lastError (its last runtime or compile error, null if none since the code changed). Fix code with miniapps_update(id, code).'
].join(' ')
