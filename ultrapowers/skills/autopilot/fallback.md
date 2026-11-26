# Autopilot without the mod

Use this when the arguments carry no `mod-loop` flag: `-p`, the SDK, cloud sessions, or a continuation leg. Here YOU run the loop. Do the setup in `setup.md` first unless you are a leg.

## The loop

Track `progressCount` = number of `## Slice:` entries in `docs/slides/<slug>/PROGRESS.md` (0 if absent). Then repeat until done:

1. **Spawn one slice worker** with the **`ultrapowers:slice-worker`** agent type, `description: slice-N` and NO `name` (a named spawn becomes a teammate that idles between turns and never reports back on its own). One at a time: the loop is serial. Subagents run in the background, so after spawning, **end your turn and wait for the completion notification**. Never poll, and never predict a result you haven't received. The spawn prompt below is the complete assignment; SendMessage (by agent id) is only for delivering `needs_input` answers. If the agent type is unavailable, read `agents/slice-worker.md` in this plugin and inline its body into a default-agent prompt.
2. **Get its STATUS: message first, disk as truth.** The first line of its report should be `STATUS: <token>`. If it is missing, malformed, or the notification reports a failure (API error, cut off, turn cap), read `docs/slides/<slug>/status/slice-N.md`: workers write it before finishing. When the mod is loaded, the report already carries that file in an `ultrapowers: worker status file …` block. Send at most ONE nudge via SendMessage; never a nagging loop. Off-list tokens ("complete", "DONE", "finished") mean this slice finished: treat them as `more`. Trust the `VERIFIED:` line.
3. **Branch:**
   - `done`: go to **Finalize** in the skill.
   - `more`: log `Slice N done: <title> → next: <next title>`; in `review` mode run the review gate first (two-line summary, `git diff --stat`, AskUserQuestion: continue / adjust / stop); then continue.
   - `deferred`: record what the worker needs from the person; continue if independent work remains, otherwise Finalize.
   - `needs_input`: ask the person with AskUserQuestion, then SendMessage the answer to the same worker's agent id. Only if it can't be continued, re-spawn with the question and answer appended.
   - `blocked`: stop, report, and ask how to proceed.
   - Worker failed with no STATUS on disk: check `status/slice-N.md` and `git status`; if the slice actually finished, count it and move on. Otherwise re-spawn once as `slice-N-retry`. A second failure is `blocked`.
4. **Non-progress guard:** after a `more`, re-count `## Slice:` entries. If the count didn't increase, stop and ask the person.
5. Only four things end a turn mid-run: waiting on a worker's notification, handing off to a leg, a question for the person, or `done`. Never end a turn on a stated intention; never stop to ask "shall I continue?".

Spawn prompt:

> You are `slice-N`. Task folder: `docs/slides/<slug>/`. Implement the current slice following your slice-worker instructions.

## Context refresh: continuation legs

Once your context reaches ~30% (unless you are a leg yourself), hand the rest of the run to a **continuation leg**: a `general-purpose` subagent with `description: leg-K`, no `name` and no `model:`. Then end your turn and wait for its notification. Prompt:

> Invoke the `ultrapowers:autopilot` skill (via the Skill tool; if unavailable, read this plugin's `skills/autopilot/SKILL.md` and follow it) for task `<slug>` and act as its orchestrator with two overrides: (1) never spawn continuation legs yourself — after 5 slices, wrap up and return; (2) you cannot reach the user, so on `needs_input`, `blocked`, or any user decision, end immediately and return `STATUS: <state>` plus the question/details as your final message. Return a terse summary: slices completed, final state, next slice title.

Branch on the leg's return: `done` → Finalize; returned after its 5 slices → spawn the next leg; `needs_input` → ask the person, then start a fresh leg with the answer appended; `blocked` → stop and report. A leg's workers sit one nesting level deeper (default limit 3); they can still fan out scouts.

## Notifications

Whenever the run pauses or ends (`needs_input`, `blocked`, `done`), send a one-line push with the **PushNotification** tool if it is available (load it via ToolSearch if needed): `autopilot <slug>: <state> — <one short clause>`. Skip silently if it isn't.

Before any stop and before Finalize, stop leftover agents with TaskStop so no late notification lands after your report.
