---
name: autopilot
description: Run a slice-workflow task autonomously to its Definition of Done — every remaining slice back-to-back in fresh worker contexts, without manual /clear and /implement between them. Takes a task slug and an optional "review" mode that pauses after every slice for approval.
when_to_use: The user says "/autopilot", "run the task autonomously", "auto-run the slices", or wants a scoped task driven to completion unattended. It stops only for a question only the user can answer, a real block, or done. The manual /implement → /handoff loop still works unchanged.
argument-hint: "[task-slug] [review]"
---

# Autopilot — Autonomous Slice Loop

Drives a slice-workflow task (see `/brainstorm`) to completion. Each slice runs in a fresh `ultrapowers:slice-worker` subagent, the autonomous equivalent of `/clear` + `/implement` + `/handoff` in one clean session. All state lives on disk (`docs/slides/<slug>/`: `OVERVIEW.md`, `PROGRESS.md`, `NEXT_SLIDE.md`, `autopilot.json`, `status/`, plus the code), so any fresh `/autopilot <slug>` resumes exactly where a previous run stopped.

An unattended run spends tokens until the task is done; the manual loop is the tight-cost option.

## Arguments

`/autopilot <slug> [review]`. There is no iteration cap and no checkpoint stop: the run goes until the Definition of Done is met, a question only the user can answer, or a real block. `review` pauses after every slice for approval. Ignore anything else in the arguments (stray numbers, `unattended`).

The plugin's mod adds flags; strip them before reading the arguments:
- **`mod-loop`**: the mod drives the loop (interactive terminal). Follow **Mod-driven run** below.
- **`resumed`**: the mod cleared your context and restarted you mid-run. Skip setup, say `Resuming <slug>`, and write the go marker.
- **Neither flag** (`-p`, SDK, cloud, or you are a continuation leg): read `fallback.md` in this skill's folder and follow it instead of the sections below.

## Setup (first start only, not when `resumed`)

Read `setup.md` in this skill's folder and do what it says: resolve the task, ask whether autopilot may commit (once per task), check permissions, reconcile a mid-stream start, and write `autopilot.json`. Then start the loop.

## Mod-driven run

You are the exception handler, not the loop. To start or continue the run, write the go marker as your LAST action and end your turn:

```
mkdir -p docs/slides/<slug>/status && printf 'go\n' > docs/slides/<slug>/status/go
```

Lines after `go` are appended to the next worker's prompt (use that to carry the person's answer into a fresh worker). The mod then spawns one `slice-worker` at a time, routes every routine `more` itself (the run panel and a toast show each slice), refreshes your context once it passes 30%, stops a hung worker, retries a worker that died once, and notifies the person when the run needs them. Never spawn slice workers yourself in this mode, never poll, and never predict or narrate a result you haven't received.

You only hear from the mod when something needs judgement. Each such report carries the worker's status file (disk is authoritative) and ends with a line `ultrapowers (<reason>, worker agent id …): <instruction>`. Do what that line says:
- **`done`**: go to **Finalize**.
- **`needs_input`**: AskUserQuestion with the worker's question and options, then SendMessage the answer to that agent id. Don't write the go marker: the resumed worker reports back to the mod.
- **`review`**: two-line summary plus `git diff --stat`, then AskUserQuestion: continue / adjust course (fold their note into `NEXT_SLIDE.md`) / stop. Continue means the go marker.
- **`deferred`**: one line on what the person must do later; go marker if independent work remains, otherwise **Finalize** (the acceptance checklist picks it up).
- **`blocked`**, **`no-progress`**, **`failed`** (the mod already retried once): stop and report where it stopped, why, and how to resume. Never commit, push, deploy or destroy to get unstuck.
- **`paused`**: the person pressed Stop. Report where it stands; continue only when they ask.
- **`ultrapowers watchdog: …`** prompts: do what they say, or reply in one line if you had stopped for the person.

Trust the worker's `VERIFIED:` line; don't re-run checks it ran green. Stale IDE diagnostics are not failures.

If the person asks to pause mid-run, let the slice in flight finish, don't write the go marker after its report, and stop with resume instructions. Never abandon a slice mid-flight. While a worker runs it owns `PROGRESS.md` and `NEXT_SLIDE.md`; never write them yourself. Stay at the project root and never `cd`.

## Finalize

When the run reaches `done` (including "only deferred, user-gated or not-verified items remain"): stop every leftover agent with TaskStop, delete `docs/slides/<slug>/status/`, then run the **`complete`** skill (`/complete <slug>`). It re-verifies the Definition of Done, folds anything durable into `CLAUDE.md`, writes the acceptance checklist, archives the docs, and commits its wrap-up only when `autopilot.json` allows commits.

## Report

On `done`, `/complete`'s report IS your report: don't add a second recap, and keep its **Your turn** block as the last thing on screen. On a stop or pause: two or three lines — where it stopped, why, and how to resume (`/autopilot <slug>`, or `/implement`).
