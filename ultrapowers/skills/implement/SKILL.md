---
name: implement
description: Run in a fresh session to build the current slice of a slice-workflow task. Use when the user says "/implement", "implement the next slice", or "continue the task". Optionally takes a task slug. Reads docs/slides/<task-slug>/OVERVIEW.md, PROGRESS.md, and NEXT_SLIDE.md, then builds ONLY the slice described in NEXT_SLIDE.md. May fan out parallel subagents when the slice splits into independent chunks. Ends by telling the user to run /handoff.
---

# Implement the Current Slice

Second step of the **slice workflow** (`/brainstorm` → **`/implement`** → `/handoff` → …). Run this in a **fresh session** so the slice gets full, high-quality context.

A "slice" is one session's worth of work. Your job is to build exactly the slice in `NEXT_SLIDE.md` — no more. The OVERVIEW is the guardrail that keeps you from sprawling.

## Resolve which task

Each task lives in its own folder: `docs/slides/<task-slug>/`.

- If the user passed a slug (`/implement user-auth`), use `docs/slides/user-auth/`.
- Otherwise list the folders in `docs/slides/`, **ignoring `_archive/`** (completed tasks live there):
  - Exactly one task folder → use it.
  - Several → **AskUserQuestion** to let the user pick which task. Flag any folder with no `PROGRESS.md` as "scoped, never started" — such tasks rot silently.
  - None → tell the user to run `/brainstorm` first, then stop.

Once resolved, all paths below are inside `docs/slides/<task-slug>/`.

## File contract (read first, in this order)

1. `docs/slides/<task-slug>/OVERVIEW.md` — the north star (goals, scope, non-goals, Definition of Done).
2. `docs/slides/<task-slug>/PROGRESS.md` — what previous slices already shipped (may not exist on the first slice).
3. `docs/slides/<task-slug>/NEXT_SLIDE.md` — the prompt for THIS slice.

If `NEXT_SLIDE.md` is missing for the task, stop and tell the user to run `/handoff` (mid-task) or `/brainstorm` (new task).

## Procedure

### 1. Load state
Read the three files above. From `PROGRESS.md`, read the `## Current state` header plus the last 2–3 slice entries — skim older entries only when something references them; the log grows unbounded and the header is the compact truth. Since this is a fresh session, those files plus the existing code are your **only** source of truth — read them before touching anything.

### 2. Orient
Explore just the parts of the codebase this slice touches. Don't review the whole repo. If several distinct areas need scouting, fan out read-only **Explore** subagents in parallel (one message, multiple Agent calls) instead of reading everything yourself — you keep the conclusions, not the file dumps.

### 3. Build the slice — and only the slice
- Stay inside the slice's scope boundaries. Respect the OVERVIEW's **Non-goals**.
- Tick each `Done when` box in `NEXT_SLIDE.md` as soon as it's met and verified; already-ticked boxes are finished work from an earlier attempt — start at the first open one.
- Follow the key decisions / patterns recorded in OVERVIEW.
- If you discover the slice is too big to finish well in one session, **stop and narrow it**: ship the coherent part, and note the remainder so `/handoff` can carve it into the next slice. Protecting output quality matters more than finishing the whole slice.
- If you hit a real decision the docs don't cover, use **AskUserQuestion** rather than guessing.
- If you hit an **external wall** — a paid run needing approval, credentials or a dashboard only the user can touch, hardware — don't grind on it: build and verify everything up to that point, tell the user the exact command/action (with estimated cost/time), and mark it as deferred in the handoff. Same for subjective choices the docs don't pin down (placeholder assets, copy, colors): make a reasonable call but flag it for review in the handoff — never present it as settled design.

#### Parallelize inside the slice — your call
A slice doesn't have to be built serially. When the work splits into genuinely independent chunks — disjoint files, no shared interface still in flux — you may fan out subagents to build them concurrently:

- Spawn them in **one message** so they run in parallel, without a `name` (a named spawn becomes a teammate that idles instead of reporting back), each with an explicit, **non-overlapping file scope** and the relevant context from OVERVIEW/NEXT_SLIDE pasted into its prompt (subagents don't see your conversation).
- **Never let two agents touch the same file.** Keep coupled work — shared types, wiring, integration — in this session.
- You own the result: after the agents return, integrate the pieces and run verification yourself. Relay what they did; don't trust "done" claims blindly.
- On a Fable session, pass `model: "opus"` on builder chunk agents — the same split `/autopilot` uses: the strongest model integrates and verifies, Opus builds. `Explore` scouts need nothing; they cap at Opus on their own.
- Only split when the seam is obvious. A slice that's really one coupled change is faster (and safer) done directly. This also spends more tokens — worth it for speed on wide slices, waste on narrow ones.
- For a very wide, repetitive fan-out (the same mechanical change or audit across dozens of files), a dynamic **workflow** (Workflow tool) is the stronger fit — but it spawns many agents and needs the user's explicit opt-in, so propose it and let the user decide; never launch one unprompted.

### 4. Verify
Run the relevant tests / build / typecheck for what you changed. Exit codes are the truth — stale IDE/language-server diagnostics (e.g. SourceKit) routinely report phantom errors on code that builds clean. Report results honestly — if something fails, say so with the output.

When a Definition-of-Done item this slice delivers carries a `GIVEN … WHEN … THEN` scenario, exercise that scenario (a test that encodes it, or a live run) — it is the check, not the build.

**Headless green is not proof for user-facing changes.** If the slice changed UI or interactive behavior, exercise it live when the environment allows, following the project's CLAUDE.md on which tools to use: a `run` skill launches the app when one is offered, browser MCP tools (e.g. Chrome DevTools) drive a web UI, and a native-app testing skill (e.g. `native-app-testing`) drives macOS/iOS apps without taking over the user's screen. If a live check genuinely isn't possible this session, say so explicitly and record it as `Runtime-unverified` in the handoff — unverified UI slices have shipped invisible breakage for multiple sessions before anyone noticed.

**Never commit, push, or otherwise touch version control on your own** — the user owns git. Leave the changes in the working tree.

### 5. Hand off
Do **not** roll straight into the next slice. End by telling the user:

> Slice complete. Run **`/handoff <task-slug>`** (in this same session, while the context is fresh) to record progress and write the next slice.
