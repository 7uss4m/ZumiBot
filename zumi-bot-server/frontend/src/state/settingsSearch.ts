import { itemScore, queryWords, SETTINGS } from './commandPalette'
import type { SettingsSection } from './route'
import { settingsLabel } from './settings'

/** One thing Settings' search finds: a row, a group or a tab of a section, or the section itself. */
export interface SettingsItem {
  section: SettingsSection
  label: string
  /** The heading it sits under, shown beside the section's name. */
  group?: string
  /** Other words people type for it. */
  keywords?: string
  /** Its place on the page by data-testid, where the words on screen differ from `label` or are there twice. */
  testId?: string
  /** A tab: the jump also opens it. */
  tab?: true
  /** Labels to land on when the page does not show it now, such as the switch that has to be on first. */
  or?: string[]
  /** Shown only by a server with a sign-in, in the desktop app, or in a browser. */
  only?: 'vps' | 'desktop' | 'browser'
  /** The section itself: the jump opens it at its top. */
  page?: true
}

type Entry = Omit<SettingsItem, 'section' | 'page'>

const VOICE_ON = ['Use voice input']
const ALOUD_ON = ['Read aloud on replies', 'OpenRouter API key']
const QUIET_ON = ['Hold notifications at night']
const DEVICE = 'This device'

// The Channels page's own notice rows, each there once per platform.
const NOTICES: [key: string, label: string, keywords: string][] = [
  ['waiting', 'Needs you', 'approval question plan'],
  ['replied', 'Replied', 'finished reply'],
  ['error', 'Errors', 'failed reply'],
  ['routineFailed', 'Routine or workflow failed', 'run error'],
  ['nightShift', 'Night Shift report', 'morning'],
  ['reminders', 'Reminders', 'due alarm'],
  ['workflow', 'Workflow messages', 'notify step'],
  ['twinReport', 'Your twin’s report', 'daily answers']
]

const channel = (name: string, app: string, prefix: string): Entry[] => [
  { label: app, testId: `${prefix}-state`, keywords: 'token connect state' },
  { label: `Run the ${name} bot here`, testId: `${prefix}-run`, group: app, keywords: 'machine on off' },
  { label: `Your ${name} account`, testId: `${prefix}-pairing`, group: app, keywords: 'pair unpair code' },
  { label: `Notifications in ${name}`, group: app, keywords: 'alerts' },
  ...NOTICES.map(([key, label, keywords]) => ({ label, testId: `${prefix}-notify-${key}`, group: app, keywords })),
  { label: 'Follows quiet hours', testId: `${prefix}-quiet-hours`, group: app, keywords: 'do not disturb silence' },
  { label: `Agents you can use from ${name}`, group: app, keywords: 'allow agents' }
]

/**
 * What each section holds, in page order. A row added to a Settings page goes here too: settingsSearch.test.ts reads the
 * pages' source and fails on a label this list lacks. Rows named by the user's data (devices, agents, vault items) stay out.
 */
export const SETTINGS_ITEMS: Record<SettingsSection, Entry[]> = {
  general: [
    { label: 'Theme', group: 'Appearance', keywords: 'dark light mode system colors' },
    { label: 'Color', group: 'Appearance', keywords: 'accent colour blue teal coral graphite' },
    { label: 'Falling snow', group: 'Appearance', keywords: 'winter effect animation' },
    { label: 'Easy-to-read replies', group: 'Replies', keywords: 'house style plain language' },
    { label: 'Suggested replies', group: 'Replies', keywords: 'options next message' },
    { label: 'AI chat names', group: 'Replies', keywords: 'title rename automatic' },
    { label: 'Time left', group: 'Replies', keywords: 'estimate remaining eta' },
    { label: 'Quick first line', group: 'Replies', keywords: 'opening line what it will do' },
    { label: 'Undo send', group: 'Replies', keywords: 'cancel message 5 seconds' },
    { label: 'Welcome back card', group: 'Replies', keywords: 'away summary' },
    { label: 'Autoskill', group: 'Replies', keywords: 'repeated requests skill command' },
    { label: 'Remember loose ends', keywords: 'remembering open questions threads' },
    { label: 'Weekly budget', keywords: 'remembering spend cost loose ends', or: ['Remember loose ends'] },
    { label: 'Terminal in chats and rooms', group: 'Terminal', keywords: 'shell console' },
    { label: 'SSH host', group: 'Open in VS Code', keywords: 'editor remote vscode', only: 'vps' },
    { label: 'Keep rooms warm', group: 'Advanced', keywords: 'prompt cache tokens' },
    { label: 'Keep chats warm', group: 'Advanced', keywords: 'prompt cache tokens' }
  ],
  notifications: [
    { label: 'Notifications on this device', testId: 'notify-state', keywords: 'enable push browser desktop turn on off' },
    { label: 'Needs you', group: DEVICE, keywords: 'approval question waiting' },
    { label: 'Replied', group: DEVICE, keywords: 'finished reply' },
    { label: 'Reply error', group: DEVICE, keywords: 'failed' },
    { label: 'A routine or workflow failed', group: DEVICE, keywords: 'run error' },
    { label: 'Night Shift report', group: DEVICE, keywords: 'morning' },
    { label: 'Reminders', group: DEVICE, keywords: 'due alarm' },
    { label: 'Your twin’s report', group: DEVICE, keywords: 'daily answers' },
    { label: 'Follows quiet hours', group: DEVICE, keywords: 'do not disturb silence' },
    { label: 'Test', group: DEVICE, keywords: 'send test notification' },
    { label: 'Tone when a card is waiting', group: 'Sound', keywords: 'chime audio' },
    { label: 'A different tone per agent', group: 'Sound', keywords: 'chime pitch' },
    { label: 'Try it', group: 'Sound', keywords: 'play tone' },
    { label: 'Hold notifications at night', group: 'Quiet hours', keywords: 'do not disturb silence sleep' },
    { label: 'Window', group: 'Quiet hours', keywords: 'start end time', or: QUIET_ON },
    { label: 'Nights', group: 'Quiet hours', keywords: 'days week', or: QUIET_ON },
    { label: 'Other devices', keywords: 'phone browser remove', or: [DEVICE] }
  ],
  vault: [
    { label: 'Search the vault', testId: 'vault-search', keywords: 'find password' },
    { label: 'Add to the vault', testId: 'vault-add', keywords: 'new login password card contact api key 2fa secret' }
  ],
  'claude-code': [
    { label: 'MCP servers', testId: 'ext-tab-servers', tab: true, keywords: 'tools add server' },
    { label: 'Plugins', testId: 'ext-tab-plugins', tab: true, keywords: 'marketplace install' },
    { label: 'Skills', testId: 'ext-tab-skills', tab: true, keywords: 'commands' },
    { label: 'Hooks', testId: 'ext-tab-hooks', tab: true, keywords: 'events scripts' }
  ],
  connectors: [{ label: 'Remember approvals', testId: 'connector-remember', keywords: 'always allow' }],
  channels: [
    ...channel('Telegram', 'Telegram bot', 'channel'),
    ...channel('Slack', 'Slack app', 'slack'),
    { label: 'Shared channels', group: 'Slack app', keywords: 'team' },
    { label: 'Show approval, question and plan cards in channels', group: 'Slack app', keywords: 'shared', or: ['Shared channels'] }
  ],
  peers: [
    { label: 'Server id', group: 'This server' },
    { label: 'Let a server ask my agents', testId: 'peers-invite-open', group: 'This server', keywords: 'pair code invite' },
    { label: 'Servers that can ask this one', keywords: 'inbound paired', or: ['This server'] },
    { label: 'Servers this one can ask', keywords: 'outbound paired' },
    { label: 'Add a server', keywords: 'pair code' },
    { label: 'This server is mine', keywords: 'owner trust', or: ['Servers this one can ask'] },
    { label: 'May move chats here and back', keywords: 'teleport another server', or: ['Servers that can ask this one'] },
    { label: 'Chats there may move here', keywords: 'teleport another server', or: ['Servers this one can ask'] },
    { label: 'Agents it may ask', or: ['Servers that can ask this one'] },
    { label: 'Allow unattended asks', keywords: 'routine workflow', or: ['Servers that can ask this one'] },
    { label: 'Send replies without my OK', keywords: 'approve automatic', or: ['Servers that can ask this one'] },
    { label: 'Asks a day', keywords: 'limit cap', or: ['Servers that can ask this one'] }
  ],
  chrome: [
    { label: 'Get the extension', testId: 'chrome-download', keywords: 'download install zip unpacked side panel' },
    { label: 'Connect a browser', testId: 'chrome-pair', keywords: 'pair code' },
    { label: 'Connected browsers', keywords: 'remove revoke disconnect', or: ['Connect a browser'] }
  ],
  invites: [{ label: 'Revoke all', testId: 'invites-revoke-all', keywords: 'remove guests links' }],
  website: [{ label: 'Add a website', testId: 'embed-new', keywords: 'embed chat bubble script tag' }],
  audit: [
    { label: 'Search tool and input', testId: 'audit-search', keywords: 'filter tool calls' },
    { label: 'Size cap', testId: 'audit-cap', keywords: 'storage limit' },
    { label: 'Verify chain', testId: 'audit-verify', keywords: 'check tamper' }
  ],
  voice: [
    { label: 'Use voice input', keywords: 'microphone dictation' },
    { label: 'Remove filler words', group: 'Clean up speech', keywords: 'uh um', or: VOICE_ON },
    { label: 'Fix mistakes with AI', group: 'Clean up speech', keywords: 'haiku tidy', or: VOICE_ON },
    { label: 'Talk to your agents', group: 'Voice requests', keywords: 'speak hey zumi', or: VOICE_ON },
    { label: 'Default agent', group: 'Voice requests', or: ['Talk to your agents', ...VOICE_ON] },
    { label: 'Spoken names', keywords: 'alias nickname arabic', or: VOICE_ON },
    { label: 'Read aloud on replies', group: 'Read replies aloud', keywords: 'speak listen text to speech', or: ALOUD_ON },
    { label: 'Voice', group: 'Read replies aloud', keywords: 'elevenlabs preset', or: ALOUD_ON },
    { label: 'Model', group: 'Read replies aloud', keywords: 'speech', or: ALOUD_ON },
    { label: 'Speed', group: 'Read replies aloud', keywords: 'faster slower', or: ALOUD_ON },
    { label: 'Preview', group: 'Read replies aloud', keywords: 'sample', or: ALOUD_ON },
    { label: 'OpenRouter API key', keywords: 'token secret' },
    { label: 'Voice shortcut' },
    { label: 'Mic mute shortcut' },
    { label: 'Voice mute shortcut' },
    { label: 'Live listening' },
    { label: 'Wake word' },
    { label: 'Custom wake phrase' },
    { label: 'Wake sensitivity' },
    { label: 'Spoken replies (two-way conversation)' },
    { label: 'Voice pipeline' },
    { label: 'TTS voice (Kokoro local)' },
    { label: 'TTS speed' },
    { label: 'TTS runtime' },
    { label: 'Gemini Live model' },
    { label: 'Gemini voice' },
    { label: 'Gemini API key' },
    { label: 'Default listening mode' },
    { label: 'PipeWire Echo Cancellation (AEC)' },
    { label: 'Auto-start Voice Assistant' },
    { label: 'Brain engine' },
    { label: 'Brain model' },
    { label: 'Brain effort', keywords: 'voice assistant thinking reasoning effort speed low medium high' },
    { label: 'Persona &amp; standing context' },
    { label: 'Smart utterance spotter &amp; control phrases' },
    { label: 'Daily voice transcripts &amp; session carryover' },
    { label: 'Semantic memory (Mem0 / CortexDB)' },
    { label: 'Phonetic corrections (heard -&gt; meant, one per line)' },
    { label: 'Desktop &amp; system helper CLIs' },
    { label: 'Armed screen control (dotool)' },
    { label: 'Allowed window classes / titles (one per line; terminals &amp; password managers are always denied)' },
    { label: 'STT provider' },
    { label: 'Local STT model' },
    { label: 'STT vocabulary bias' },
    { label: 'Check local runtime' },
    { label: 'Ollama cleanup model' }
  ],
  memory: [
    { label: 'Per-turn semantic memory recall', keywords: 'mem0 recall' },
    { label: 'Memory provider', keywords: 'mem0 recall' },
    { label: 'Memory endpoint URL', keywords: 'mem0 recall' },
    { label: 'Recall in regular chats too', keywords: 'mem0 recall' },
    { label: 'Expose Mem0 MCP tools to agents', keywords: 'mem0 recall' },
    { label: 'Include shared user facts', keywords: 'mem0 recall' },
    { label: 'Memory API key / bearer token', keywords: 'mem0 recall' }
  ],
  local: [
    { label: 'Model server', testId: 'local-address', keywords: 'ollama lm studio offline address url' },
    { label: 'Server token', testId: 'local-token', keywords: 'api key secret' },
    { label: 'Models on this server', keywords: 'context size window', or: ['Model server'] },
    { label: 'Server status', group: 'Ollama server', keywords: 'ollama start stop running' },
    { label: 'Ollama URL', group: 'Ollama server', keywords: 'ollama address' },
    { label: 'Installed models', group: 'Ollama models', keywords: 'ollama unload pulled' },
    { label: 'Recommended models', group: 'Ollama models', keywords: 'ollama pull download' },
    { label: 'Pull custom model', group: 'Ollama models', keywords: 'ollama pull download' },
    { label: 'Offline voice stack', group: 'Local speech runtime (STT + TTS)', keywords: 'ollama speech kokoro whisper offline voice' }
  ],
  jev: [
    { label: 'Use Jev', keywords: 'turn on off' },
    { label: 'OpenRouter API key', keywords: 'token secret' },
    { label: 'Pick who answers in group chats', group: 'What Jev decides', keywords: 'moderator room' },
    { label: 'Show a risk hint on approval cards', group: 'What Jev decides', keywords: 'danger' },
    { label: 'Suggest an agent for a new chat', group: 'What Jev decides' }
  ],
  twin: [
    { label: 'Let my twin answer agents’ questions', keywords: 'turn on off' },
    { label: 'Answer only when at least this sure', keywords: 'confidence threshold' },
    { label: 'Notify me what my twin answered', group: 'Report', keywords: 'daily weekly monthly schedule hour time notification' },
    { label: 'What it learned', keywords: 'forget memory' },
    { label: 'Recent decisions', keywords: 'history answers' }
  ],
  usage: [
    { label: 'Usage by agent', testId: 'usage-agent', keywords: 'filter cost' },
    { label: 'Range', testId: 'usage-range', keywords: 'days week month period' },
    { label: 'Breakdown', testId: 'usage-tab-model', keywords: 'model chat agent table' },
    { label: 'ZumiBot Wrapped', testId: 'usage-wrapped', keywords: 'recap year stats' }
  ],
  sync: [
    { label: 'Sync this PC and VPS', keywords: 'copy agents chats', or: ['Sync your PC and VPS'] },
    { label: 'Switch server', testId: 'switch-server', group: 'Server', keywords: 'servers local vps add', only: 'desktop' }
  ],
  backup: [
    { label: 'Download a backup', keywords: 'export zip' },
    { label: 'Restore from a backup', keywords: 'import zip' }
  ],
  island: [
    { label: 'Start at login', keywords: 'autostart boot tray' },
    { label: 'Voice shortcut', keywords: 'hotkey keyboard' },
    { label: 'Dock position', keywords: 'top right edge notch dynamic island' },
    { label: 'Position on the top edge', keywords: 'centre center middle snap move island position' },
    { label: 'Agents on the island', keywords: 'pick' }
  ],
  account: [
    { label: 'Sign out', keywords: 'log out logout' },
    { label: 'Sign out everywhere', keywords: 'log out all devices sessions' }
  ],
  diagnostics: [
    { label: 'This server', keywords: 'check again health' },
    { label: 'Claude Code', keywords: 'cli version' },
    { label: 'Codex', keywords: 'cli version' },
    { label: 'Data folder', keywords: 'directory path' },
    { label: 'Free disk space', keywords: 'storage' },
    { label: 'Server uptime' },
    { label: 'Machine uptime' },
    { label: 'MCP servers', keywords: 'status connected' }
  ],
  about: [
    { label: 'ZumiBot version', testId: 'about-version' },
    { label: 'Desktop app', keywords: 'version update install', only: 'desktop' },
    { label: 'Updates', keywords: 'check for updates upgrade latest last checked install roll back' },
    { label: 'User guide', keywords: 'docs help manual' },
    { label: 'License', keywords: 'mit commons clause' },
    { label: 'Sponsor', keywords: 'donate support' }
  ]
}

/** Everything search can reach on this server and in this shell: each section, then what it holds. */
export const searchableItems = (sections: readonly SettingsSection[], vps: boolean, desktop: boolean): SettingsItem[] =>
  sections.flatMap((section) => [
    { section, label: settingsLabel(section, desktop), keywords: SETTINGS[section].keywords, page: true as const },
    ...SETTINGS_ITEMS[section]
      .filter((i) => i.only === undefined || (i.only === 'vps' ? vps : i.only === 'desktop' ? desktop : !desktop))
      .map((i) => ({ ...i, section }))
  ])

/** The most rows one search lists: a single letter would fill the column. */
export const SETTINGS_HITS = 30

/** Where an item is, under its name in the results: "General › Replies". Empty for a section. */
export const itemPath = (item: SettingsItem, desktop: boolean): string =>
  item.page ? '' : [settingsLabel(item.section, desktop), ...(item.group ? [item.group] : [])].join(' › ')

/** The items every word of the query matches, best first; none for a blank query. */
export function searchSettings(items: readonly SettingsItem[], query: string, desktop: boolean): SettingsItem[] {
  const words = queryWords(query)
  if (words.length === 0) return []
  return items
    .flatMap((item) => {
      const score = itemScore(words, { label: item.label, detail: itemPath(item, desktop), keywords: item.keywords })
      return score === null ? [] : [{ item, score }]
    })
    .sort((a, b) => b.score - a.score || Number(b.item.page ?? false) - Number(a.item.page ?? false))
    .slice(0, SETTINGS_HITS)
    .map((x) => x.item)
}

/** The labels to look for on the page, best first: the item's own (unless a test id finds it), its stand-ins, its group. */
export const landingLabels = (item: SettingsItem): string[] => [
  ...(item.testId ? [] : [item.label]),
  ...(item.or ?? []),
  ...(item.group ? [item.group] : [])
]
