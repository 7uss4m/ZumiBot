# Narration Bubbles Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Drop the muted narration line; the agent's first text replaces the ack bubble, every other text is a normal bubble.

**Architecture:** One pure helper in `state/messageGroups.ts` decides whether the ack bubble shows; `MessageList.tsx` uses it and loses the `interim` prop; the `.interim` CSS rule goes.

**Tech Stack:** React 19, TypeScript, vitest.

**Spec:** `docs/superpowers/specs/2026-12-04-narration-bubbles-design.md`

## Global Constraints

- Ack timing unchanged: no wait added on the ack or on the agent.
- No commits (user rule).

## Review Focus

- Group whose first block is a tool run, then text: ack stays.
- Empty group (ack placeholder before the reply's first item): ack shows.
- Group opening with an approval or ask card (not `assistant`): ack stays.

---

### Task 1: `showAck` replaces `interimTexts`

**Files:**
- Modify: `zumi-bot-server/frontend/src/state/messageGroups.ts:170-183`
- Modify: `zumi-bot-server/frontend/src/components/MessageList.tsx` (import, `interim` prop, ack bubble condition)
- Modify: `zumi-bot-server/frontend/src/styles/studio.css:431-441` (delete rule)
- Modify: `docs/architecture/ui.md:81` (last sentence)
- Test: `zumi-bot-server/frontend/tests/messageGroups.test.ts:190-199`

**Interfaces:**
- Produces: `showAck(blocks: readonly AgentBlock[]): boolean`

- [ ] **Step 1: Replace the `interimTexts` tests** with `describe('showAck')`:
  `showAck(foldTools([]))` true; `showAck(foldTools([assistant('a1'), tool('t1')]))` false;
  `showAck(foldTools([assistant('a1')]))` false; `showAck(foldTools([tool('t1'), assistant('a1')]))` true;
  `showAck(foldTools([thinking('h1'), assistant('a1')]))` true; `showAck(foldTools([approval('p1'), assistant('a1')]))` true.
- [ ] **Step 2: Run** `npx vitest run zumi-bot-server/frontend/tests/messageGroups.test.ts` — FAIL (no export).
- [ ] **Step 3: Implement `showAck`**: false only when `blocks[0]` is an `item` block of type `assistant`. Delete `interimTexts`.
- [ ] **Step 4: Run** the test — PASS.
- [ ] **Step 5: Wire it**: ack bubble drawn when `ack !== undefined && showAck(blocks)`; remove `interim` prop and class; delete CSS rule; rewrite the ui.md sentence.
- [ ] **Step 6: Verify** `npm run typecheck`, `npm run lint`, `npx vitest run --project frontend` — all pass.
