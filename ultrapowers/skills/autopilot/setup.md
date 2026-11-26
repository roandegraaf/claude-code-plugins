# Autopilot setup (first start)

Do these in order, briefly. Each step speaks up only when it applies.

## 1. Resolve the task

`docs/slides/<task-slug>/`. Use the passed slug; else list `docs/slides/` ignoring `_archive/`: one active folder → use it; several → **AskUserQuestion** to pick. While listing, note in one line any OTHER task folder with no `PROGRESS.md`: scoped-but-never-started tasks rot silently.

## 2. May autopilot commit? (once per task)

Read `docs/slides/<slug>/autopilot.json`. If it already has a `commit` key, don't ask again; just say in one line whether commits are on.

Otherwise ask with **AskUserQuestion**: "May autopilot commit each finished slice?"
- **Commit each slice**: one local commit per verified slice, containing only the files that slice changed plus `OVERVIEW.md` and `PROGRESS.md`. Never pushed, never amended.
- **Don't commit**: everything stays in the working tree for you to review and commit.

If you can't ask (no AskUserQuestion available), the answer is no. If the working tree already holds unrelated uncommitted changes and they chose to commit, say in one line that workers stage only their own files, so those changes stay unstaged.

## 3. Permissions

Subagents inherit this session's permission mode; nothing can set it per spawn. An unattended run needs **auto mode** (`Shift+Tab`, or launch with `claude --permission-mode auto`), `acceptEdits` at minimum. In the default mode every worker edit prompts and the run stalls on the first slice. Raise this once, and only if the session isn't already in one of those modes.

Two follow-ons, one line each, only when they apply:
- **Shell allowlist.** If the project's test/build commands aren't covered by `.claude/settings.json` / `.claude/settings.local.json`, warn once and point at `/fewer-permission-prompts`. Auto mode falls back to prompting after repeated classifier blocks, which is how an overnight run dies.
- **Overnight runs.** `{"permissions": {"denyInsteadOfPrompting": true}}` in `~/.claude/settings.json` turns any call that would wait on a prompt into a denial, so the run keeps going instead of waiting. It applies to every session, so suggest taking it back out after the run.

On a laptop, the machine sleeping kills a long run: suggest `caffeinate -dims` (macOS) in another terminal.

## 4. Starting mid-stream

Before the loop, reconcile on-disk state so fresh workers resume correctly:
- **You were just implementing in THIS conversation:** you hold the freshest knowledge of the in-flight slice. Do a handoff now: append the in-progress work to `PROGRESS.md` and write `NEXT_SLIDE.md` for whatever remains. This is the ONLY time you write those files; once the loop starts, the workers own them.
- **Fresh session with uncommitted changes not reflected in `PROGRESS.md`/`NEXT_SLIDE.md`:** don't assume; the first worker reconciles from the working tree.
- **Clean tree and a fresh `NEXT_SLIDE.md`:** nothing to do.

## 5. Write the run settings

Write `docs/slides/<slug>/autopilot.json` as `{"commit": <true|false>, "review": <true when "review" was passed, else false>}`, keeping `commit` as it was if it already existed. Workers read `commit`; the mod reads `review`.

Then return to the skill and start the loop.
