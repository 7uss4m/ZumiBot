import { REMEMBER_BUDGET_ERROR, type RememberingThreadView } from '@zumibot/shared/remembering'
import { capUsd, parseSpendCap } from '@zumibot/shared/spendCaps'
import { capText } from './spendCapField'

const day = (ms: number, timeZone: string): string =>
  new Intl.DateTimeFormat('en-US', { timeZone, month: 'short', day: 'numeric' }).format(ms)

/** A remembered thread's Settings row: the subject, then `[paused · ]since Mar 4 · ends Jun 1 · <last finding or nothing new yet>`. */
export function threadLine(t: RememberingThreadView, _now: number, timeZone: string): { title: string; meta: string } {
  const parts = [...(t.enabled ? [] : ['paused']), `since ${day(t.since, timeZone)}`]
  if (t.endsAt !== null) parts.push(`ends ${day(t.endsAt, timeZone)}`)
  parts.push(t.lastFinding ?? 'nothing new yet')
  return { title: t.subject, meta: parts.join(' · ') }
}

/** `$0.40 of $2.00 this week`. */
export const budgetLine = (spent: number, budget: number): string => `${capUsd(spent)} of ${capUsd(budget)} this week`

/** The budget field's text: a required amount (empty is an error, unlike a spend cap). */
export function budgetField(text: string): { value: number | null; error: string | null } {
  const value = parseSpendCap(text)
  return value === null ? { value: null, error: REMEMBER_BUDGET_ERROR } : { value, error: null }
}

/** The budget field's text after the server's view arrives: a field the user has touched keeps its draft (a reply or push must not eat "1." or "0."); an untouched one shows the saved amount. */
export const budgetText = (text: string, saved: number, edited: boolean): string => (edited ? text : capText(saved))

/** `2 findings waiting to be shared`, or null with none held. */
export const heldLine = (n: number): string | null => (n > 0 ? `${n} finding${n === 1 ? '' : 's'} waiting to be shared` : null)
