import type { PackReview, ReviewStep } from '@zumibot/shared/agentPackReview'
import { httpFacts } from '../state/agentPackImport'

/** What a step's prompt belongs to, for the summary line. */
const PROMPT_LABEL: Record<string, string> = {
  chat: 'Posted as your own message in the picked chat',
  agent: 'Prompt',
  foreach: 'Prompt',
  room: 'Prompt',
  llm: 'Prompt'
}

/**
 * The steps of a workflow as they run: an HTTP step's call, header names, body and key, and the prompt of every step that is
 * given one (a Chat step's is open, since it speaks as you). Used by the import review and by the export's sharing list.
 */
export function StepList({ steps, review }: { steps: ReviewStep[]; review: Pick<PackReview, 'httpKeys' | 'chats'> }) {
  return (
    <ul className="pack-list pack-steps">
      {steps.map((s) => {
        const key = s.http?.key ?? null
        const facts = s.http ? httpFacts(s.http, key === null ? null : (review.httpKeys.find((k) => k.id === key)?.label ?? null)) : null
        const chat = s.chat === null ? null : (review.chats.find((c) => c.id === s.chat)?.label ?? s.chat)
        return (
          <li key={s.id} data-testid={`step-${s.id}`}>
            <span dir="auto">{s.name || s.id}</span> <span className="pack-sub">({s.kind})</span>
            {facts && (
              <span className="pack-step-facts" data-testid={`step-http-${s.id}`}>
                <code>{facts.call}</code>
                <span className="pack-sub">
                  {facts.headers} · {facts.body}
                  {facts.key !== null && ` · ${facts.key}`}
                </span>
              </span>
            )}
            {chat !== null && <span className="pack-sub">In the chat {chat}</span>}
            {s.system !== null && (
              <details className="pack-more">
                <summary>System prompt</summary>
                <pre className="pack-pre" dir="auto">
                  {s.system}
                </pre>
              </details>
            )}
            {s.prompt !== null && (
              <details className="pack-more" open={s.kind === 'chat'}>
                <summary>{PROMPT_LABEL[s.kind] ?? 'Prompt'}</summary>
                <pre className="pack-pre" dir="auto">
                  {s.prompt}
                </pre>
              </details>
            )}
          </li>
        )
      })}
    </ul>
  )
}
