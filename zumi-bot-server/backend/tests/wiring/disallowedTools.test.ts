import { expect, it } from 'vitest'
import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'
import { disallowedToolsOf, SESSION_SCHEDULER_TOOLS } from '../../src/wiring/chatRuntime'

it("denies the CLI's in-session schedulers to every agent, since each run ends at its reply", () => {
  const of = disallowedToolsOf('/tmp/agents-x')
  for (const tool of ['CronCreate', 'CronDelete', 'CronList', 'ScheduleWakeup']) {
    expect(of('helper')).toContain(tool)
    expect(of(ZUMI_BOT_NAME)).toContain(tool)
  }
  expect(of('helper')).toEqual([...SESSION_SCHEDULER_TOOLS])
  // Zumi Bot keeps its own deny rules after them.
  expect(of(ZUMI_BOT_NAME).length).toBeGreaterThan(SESSION_SCHEDULER_TOOLS.length)
})
