import { writeFakeNodeBin } from '../support/fakeBin'
import { runShareReview } from '../../src/core/miniapps/miniAppShareReview'
import { expect, test } from 'vitest'
import { mkdtemp, access, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runJsonCall, runModerator } from '../../src/core/chat/moderator'
import { runAck } from '../../src/core/chat/acknowledge'
import { runChatTitle } from '../../src/core/chat/chatTitle'
import { runReplyOptions } from '../../src/core/chat/replyOptions'
import { runCatchUp } from '../../src/core/chat/catchUp'
import { runRewrite } from '../../src/core/chat/rewrite'
import { runRoute } from '../../src/core/todos/commentRouting'
import { runTour } from '../../src/core/tour/tourCall'
import { runCoach } from '../../src/core/coach/coachCall'
import { runAsk } from '../../src/core/channels/askRewrite'
import { runAutoskill } from '../../src/core/autoskill/autoskillCall'
import { runTwin } from '../../src/core/twin/twinCall'
import { runNoteTaker } from '../../src/core/remembering/noteTakerCall'
import { runPlanner } from '../../src/core/autopilot/planner'
import { runReviewer } from '../../src/core/autopilot/reviewer'

// Empty collections are valid prompt material; all wrappers still reach the real binary on the open control.
const input = {
  members: [],
  messages: [],
  speaker: null,
  role: '',
  working: [],
  queue: [],
  mentioned: [],
  everyone: false,
  agent: 'helper',
  description: '',
  message: 'secret',
  lastReply: '',
  todos: false,
  reply: '',
  speakers: [],
  last: 'x',
  transcript: 'secret',
  agents: [],
  draft: 'secret',
  candidates: [],
  card: '',
  comment: '',
  thread: '',
  chat: 'secret',
  diff: '',
  leftOut: [],
  corrections: [],
  projectClaudeMd: null,
  userClaudeMd: null,
  proposed: [],
  request: 'secret',
  link: '',
  requests: [],
  existing: [],
  questions: [],
  examples: [],
  ratings: [],
  context: '',
  chatDate: '',
  known: [],
  specPath: '',
  spec: 'secret',
  behavior: [],
  skills: [],
  taken: []
}
const wrappers = [
  [
    'ShareReview',
    (o: Common) => runShareReview({ title: '', code: '', data: null, refreshHow: null, live: false, scan: [], calls: [] }, o)
  ],
  ['JsonCall', (o: Common) => runJsonCall({ ...o, args: [], stdin: 'secret', parse: () => null })],
  ['Moderator', (o: Common) => runModerator({ ...o, input: input as never })],
  ['Ack', (o: Common) => runAck({ ...o, input: input as never })],
  ['ChatTitle', (o: Common) => runChatTitle({ ...o, input: input as never })],
  ['ReplyOptions', (o: Common) => runReplyOptions({ ...o, input: input as never })],
  ['CatchUp', (o: Common) => runCatchUp({ ...o, input: input as never })],
  ['Rewrite', (o: Common) => runRewrite({ ...o, input: input as never })],
  ['Route', (o: Common) => runRoute({ ...o, input: input as never })],
  ['Tour', (o: Common) => runTour({ ...o, input: input as never })],
  ['Coach', (o: Common) => runCoach({ ...o, input: input as never })],
  ['Ask', (o: Common) => runAsk({ ...o, input: input as never })],
  ['Autoskill', (o: Common) => runAutoskill({ ...o, input: input as never })],
  ['Twin', (o: Common) => runTwin({ ...o, input: input as never })],
  ['NoteTaker', (o: Common) => runNoteTaker({ ...o, input: input as never })],
  ['Planner', (o: Common) => runPlanner({ ...o, input: input as never })],
  ['Reviewer', (o: Common) => runReviewer({ ...o, card: { covers: [] } as never, behavior: [], diff: '' })]
] as const
type Common = { source: 'private' | 'open'; bin: string; cwd: string; signal: AbortSignal }
for (const [name, run] of wrappers)
  test(`private helper ${name} never starts the binary; open does`, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'private-helper-'))
    try {
      const marker = join(dir, 'marker')
      const bin = writeFakeNodeBin(
        dir,
        'fake',
        `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'started'); process.stdin.resume(); process.stdin.on('end', () => process.stdout.write('{}'));`
      )
      const common = { bin, cwd: dir, signal: new AbortController().signal }
      expect(await run({ ...common, source: 'private' })).toBeNull()
      await expect(access(marker)).rejects.toThrow()
      await run({ ...common, source: 'open' })
      await expect(access(marker)).resolves.toBeUndefined()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
