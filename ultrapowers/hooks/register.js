const ORCHESTRATOR = 'ultrapowers:autopilot'
const WORKER = 'ultrapowers:slice-worker'
const FLAG = 'mod-loop'
const RESUMED = 'resumed'

const PANE = 'ultrapowers-run'
const PANEL_ROWS = 6
const TICK_MS = 5000
const REFRESH_PERCENT = 30
const HANG_MS = 30 * 60_000
const LOST_MS = 60_000
const NUDGE_MS = 5 * 60_000
// A go marker older than this at load belongs to a run nobody is driving any more.
const FRESH_MARKER_MS = 2 * 60_000

const TOKENS = new Set(['done', 'more', 'deferred', 'needs_input', 'blocked'])
const ACTIVE = new Set(['pending', 'running', 'waiting'])
const LEFTOVER = new Set(['pending', 'running', 'waiting', 'idle'])
const NEEDS_ORCHESTRATOR = new Set(['deferred', 'failed'])

const relayedMtimes = new Map()
let run = null
let panel = null
let loadedAt = 0
let busy = false
let turnStartedAt = 0
let ticking = false
let cwd = ''
const live = { activity: '', waiting: false }

const stamp = $ => $.clock.now().catch(() => Date.now())
const qualify = name => (name?.includes(':') ? name : `ultrapowers:${name}`)
const userArgs = args => args.split(/\s+/).filter(word => word && word !== FLAG && word !== RESUMED)
const withFlag = args => [...userArgs(args), FLAG].join(' ')

// A shell `cd` moves the working directory that relative $.fs paths resolve against; the project root stays put.
const slidesDir = async $ => `${await $.session.root()}/docs/slides`
const taskDir = async ($, slug) => `${await slidesDir($)}/${slug}`

async function activeTasks($) {
  const slides = await slidesDir($)
  if (!(await $.fs.exists(slides))) return []
  return (await $.fs.list(slides)).filter(t => t.kind === 'dir' && !t.name.startsWith('_')).map(t => t.name)
}

async function readText($, path) {
  return (await $.fs.exists(path)) ? (await $.fs.read(path)) ?? '' : ''
}

function section(md, heading) {
  const start = md.search(new RegExp(`^## ${heading}`, 'm'))
  if (start < 0) return ''
  const rest = md.slice(start)
  const end = rest.slice(3).search(/^## /m)
  return end < 0 ? rest : rest.slice(0, end + 3)
}

const sliceCount = progress => (progress.match(/^## Slice/gm) ?? []).length
const lastSliceTitle = progress => [...progress.matchAll(/^## Slice:?\s*(.+)$/gm)].at(-1)?.[1]?.trim() ?? ''
const thisSlice = nextSlide => section(nextSlide, 'This slice').split('\n').slice(1).map(l => l.trim()).find(Boolean) ?? ''
const tokenOf = text => text?.match(/^STATUS:\s*(\S+)/m)?.[1] ?? null

async function progressOf($, slug) {
  return sliceCount(await readText($, `${await taskDir($, slug)}/PROGRESS.md`))
}

async function settingsOf($, slug) {
  try {
    return JSON.parse((await readText($, `${await taskDir($, slug)}/autopilot.json`)) || '{}')
  } catch {
    return {}
  }
}

function newRun(command, args, previous) {
  const words = userArgs(args)
  return {
    command,
    named: words[0],
    words,
    slug: null,
    modLoop: false,
    startedAt: Date.now(),
    startProgress: null,
    refreshes: previous?.refreshes ?? 0,
    resumedAt: -1,
    paused: false,
    pendingSpawn: null,
    worker: previous?.worker ?? null,
    awaiting: null,
    carriedExtra: '',
  }
}

async function resolveSlug($) {
  if (run.slug) return run.slug
  const tasks = await activeTasks($)
  const prefixed = tasks.filter(t => run.named && t.startsWith(`${run.named}-`))
  run.slug = tasks.includes(run.named) ? run.named : prefixed.length === 1 ? prefixed[0] : tasks.length === 1 ? tasks[0] : null
  return run.slug
}

async function tellPerson($, text) {
  try {
    const sent = await $.ui.notify(text, { title: 'autopilot' })
    if (!sent?.isSent) $.ui.toast(text)
  } catch {
    $.ui.toast(text)
  }
}

async function findGo($, only) {
  for (const slug of only ? [only] : await activeTasks($)) {
    const dir = `${await taskDir($, slug)}/status`
    if (!(await $.fs.exists(dir))) continue
    const entry = (await $.fs.list(dir)).find(f => f.kind === 'file' && f.name === 'go')
    if (!entry) continue
    const path = `${dir}/go`
    const [first, ...rest] = (await readText($, path)).split('\n')
    if (first.trim() !== 'go' || entry.mtimeMs < loadedAt - FRESH_MARKER_MS) continue
    return { slug, path, mtimeMs: entry.mtimeMs, extra: rest.join('\n').trim() }
  }
  return null
}

async function onRunStart($, command, args) {
  run = newRun(command, args, run)
  run.modLoop = (await $.session.surfaces()).length > 0
  void showPanel($)
}

// After a reload or restart the module forgets the run. Only a marker this session's own last turn wrote picks it
// back up: another session open on the same repo sees the same folder and must not take the run over.
async function adoptRun($, marker) {
  if (run?.modLoop) return true
  if (!turnStartedAt || marker.mtimeMs < turnStartedAt - 2000) return false
  if ((await $.session.surfaces()).length === 0) return false
  run = newRun(ORCHESTRATOR, marker.slug, run)
  run.modLoop = true
  run.slug = marker.slug
  void showPanel($)
  return true
}

async function spawnWorker($, { extra, retryOf }) {
  const slug = run.slug
  const progress = await progressOf($, slug)
  const name = retryOf ? `${retryOf}-retry` : `slice-${progress + 1}`
  const prompt = [`You are \`${name}\`. Task folder: \`docs/slides/${slug}/\`. Implement the current slice following your slice-worker instructions.`, extra].filter(Boolean).join('\n\n')
  // No `name`: a named spawn becomes a teammate, which idles between turns and gets no agent.report.
  const spawned = await $.agent.spawn({ subagentType: WORKER, description: name, prompt }).catch(err => ({ deny: String(err) }))
  if (!spawned?.model) {
    run.paused = true
    await tellPerson($, `autopilot ${slug}: could not start ${name} (${spawned?.deny ?? 'refused'}). Paused; run /autopilot ${slug} to resume.`)
    return
  }
  run.worker = { agentId: spawned.agentId ?? null, name, spawnAt: await stamp($), progressAtSpawn: progress, retryOf, reported: false, reportedAt: 0, hangStopped: false, lostSince: null, lastToolAt: 0, baseline: 0, tokens: 0, window: 0 }
  live.activity = ''
}

// The spawn answers the agent's id; where it does not, the worker's first report or its listing row names it.
function isTracked(e) {
  const worker = run?.modLoop ? run.worker : null
  if (!worker || e.parentAgentId) return false
  worker.agentId ??= e.agentId
  return worker.agentId === e.agentId
}

async function workerStatus($, slug, worker) {
  const path = `${await taskDir($, slug)}/status/${worker.name}.md`
  const dir = `${await taskDir($, slug)}/status`
  if (!(await $.fs.exists(dir))) return null
  const entry = (await $.fs.list(dir)).find(f => f.kind === 'file' && f.name === `${worker.name}.md`)
  if (!entry || entry.mtimeMs < worker.spawnAt) return null
  const text = (await $.fs.read(path)).trim()
  relayedMtimes.set(path, entry.mtimeMs)
  return { path, text, token: tokenOf(text) }
}

async function freshSliceStatuses($) {
  const fresh = []
  for (const slug of await activeTasks($)) {
    const dir = `${await taskDir($, slug)}/status`
    if (!(await $.fs.exists(dir))) continue
    for (const file of await $.fs.list(dir)) {
      if (file.kind !== 'file' || !file.name.endsWith('.md')) continue
      const path = `${dir}/${file.name}`
      if (file.mtimeMs <= loadedAt || relayedMtimes.get(path) === file.mtimeMs) continue
      relayedMtimes.set(path, file.mtimeMs)
      fresh.push({ path, text: (await $.fs.read(path)).trim() })
    }
  }
  return fresh
}

const statusBlock = status => `ultrapowers: worker status file ${status.path} (disk is authoritative):\n${status.text}`

// Workers the mod did not start (continuation legs, runs without a terminal) report to a model that reads the status file itself.
async function relay($, e, next) {
  const reported = await next(e)
  const statuses = await freshSliceStatuses($)
  if (statuses.length === 0) return reported
  return { ...reported, text: [reported.text, ...statuses.map(statusBlock)].join('\n\n') }
}

const goLine = slug => `write the go marker as your last action (\`mkdir -p docs/slides/${slug}/status && printf 'go\\n' > docs/slides/${slug}/status/go\`) and end your turn`

function instruction(reason, slug, worker) {
  switch (reason) {
    case 'done':
      return 'The Definition of Done is met. Finalize: delete the status/ folder, then run /complete for this task.'
    case 'needs_input':
      return `Ask the person the worker's question with AskUserQuestion, then SendMessage the answer to agent id \`${worker.agentId}\`. That resumes the same worker and the mod picks up its next report. Do not write the go marker.`
    case 'blocked':
      return `The run is stopped. Report where it stands and that \`/autopilot ${slug}\` resumes it.`
    case 'deferred':
      return `Tell the person in one line what the worker needs from them. If independent work remains, ${goLine(slug)}. If only deferred, user-gated or not-verified items remain, Finalize.`
    case 'review':
      return `Review gate: two-line summary plus \`git diff --stat\`, then AskUserQuestion: continue / adjust course (fold their note into NEXT_SLIDE.md) / stop. To continue, ${goLine(slug)}.`
    case 'no-progress':
      return 'The worker reported more, but PROGRESS.md gained no `## Slice:` entry, so the handoff may be spinning. Stop and ask the person how to proceed.'
    case 'paused':
      return `The person stopped the run. Report where it stands; only if they ask to continue, ${goLine(slug)}.`
    default:
      return `\`${worker.name}\` ended twice without a STATUS line. Read docs/slides/${slug}/status/ and \`git status\`: if the slice did finish, ${goLine(slug)}; otherwise treat it as blocked.`
  }
}

const PERSON_MESSAGES = {
  done: 'done, finalizing',
  needs_input: 'needs your answer',
  blocked: 'blocked',
  review: 'slice ready for your review',
  'no-progress': 'made no progress, needs you',
  failed: 'a worker failed twice',
}

async function deliver($, e, next, reason, status) {
  const reported = await next(e)
  const { slug, worker } = run
  // A go written while this worker ran predates the report; the orchestrator decides afresh.
  const stale = await findGo($, slug)
  if (stale) await $.fs.write(stale.path, '')
  run.awaiting = NEEDS_ORCHESTRATOR.has(reason) ? { reason, at: await stamp($), woken: false, told: false } : null
  if (PERSON_MESSAGES[reason]) void tellPerson($, `autopilot ${slug}: ${PERSON_MESSAGES[reason]}`)
  const parts = [reported.text]
  if (status) parts.push(statusBlock(status))
  parts.push(`ultrapowers (${reason}, worker agent id \`${worker.agentId}\`): ${instruction(reason, slug, worker)}`)
  return { ...reported, text: parts.join('\n\n') }
}

// Routine slices never reach the orchestrator: the next one starts from here, so its context stays small.
async function route($, e, next) {
  const worker = run.worker
  worker.reported = true
  worker.reportedAt = await stamp($)
  const slug = run.slug
  const status = await workerStatus($, slug, worker)
  const progress = await progressOf($, slug)
  let token = status?.token ?? tokenOf(e.text)
  if (token && !TOKENS.has(token)) token = 'more'
  if (!token && progress > worker.progressAtSpawn) token = 'more'

  if (!token) {
    if (worker.retryOf || run.paused) return deliver($, e, next, run.paused ? 'paused' : 'failed', status)
    run.pendingSpawn = { retryOf: worker.name }
    $.ui.toast(`ultrapowers: ${worker.name} ended without a status (${e.status}); retrying it`)
    return { consumed: `ultrapowers: ${worker.name} ended without a status, re-spawned as ${worker.name}-retry` }
  }
  if (token !== 'more') return deliver($, e, next, token, status)
  if (run.paused) return deliver($, e, next, 'paused', status)
  if (progress <= worker.progressAtSpawn) return deliver($, e, next, 'no-progress', status)
  if (run.words.includes('review') || (await settingsOf($, slug)).review) return deliver($, e, next, 'review', status)

  const dir = await taskDir($, slug)
  const next_ = thisSlice(await readText($, `${dir}/NEXT_SLIDE.md`))
  $.ui.toast(`Slice ${progress} done: ${lastSliceTitle(await readText($, `${dir}/PROGRESS.md`))}${next_ ? ` → next: ${next_}` : ''}`)
  run.pendingSpawn = {}
  return { consumed: 'ultrapowers: routine slice; the mod started the next one' }
}

async function needsRefresh($) {
  try {
    return ((await $.session.usage()).context.percent ?? 0) >= REFRESH_PERCENT
  } catch {
    return false
  }
}

const resumeArgs = slug => [slug, ...run.words.filter(w => w === 'review'), FLAG, RESUMED].join(' ')

// The orchestrator only ever holds exceptions now, so it is cleared only once those have filled it.
async function refresh($) {
  const slug = run.slug
  const progress = await progressOf($, slug)
  if (progress <= run.resumedAt) return false
  run.resumedAt = progress
  run.carriedExtra = run.pendingSpawn?.extra || run.carriedExtra
  run.pendingSpawn = null
  await stopLeftoverAgents($)
  run.refreshes += 1
  const { command } = run
  await $.command.run({ command: 'clear', args: '' })
  void $.command.run({ command, args: resumeArgs(slug) }).catch(err => $.ui.toast(`ultrapowers: resume failed (${err}); run /${command} ${slug}`))
  void showPanel($)
  return true
}

// Idle teammates count: a worker that went idle never resumes on its own and would report into the cleared session.
async function stopLeftoverAgents($) {
  for (const agent of await $.agent.list()) {
    if (!LEFTOVER.has(agent.status) || agent.parentId) continue
    await $.tool.call({ tool: 'TaskStop', task_id: agent.id }).catch(() => {})
  }
}

async function superviseWorker($) {
  const worker = run.worker
  if (!worker) return
  const agents = await $.agent.list()
  worker.agentId ??= agents.find(a => !a.parentId && a.type === WORKER && a.description === worker.name && ACTIVE.has(a.status))?.id ?? null
  const agent = agents.find(a => a.id === worker.agentId)
  const now = await stamp($)
  if (agent && ACTIVE.has(agent.status)) {
    // Right after its report an agent can still read as running; only a new request means it was resumed.
    if (worker.reported) {
      if ((agent.lastRequest?.at ?? 0) <= worker.reportedAt) return
      worker.reported = false
    }
    worker.lostSince = null
    worker.tokens = agent.tokenCount ?? 0
    worker.window = agent.contextWindowSize ?? 0
    if (!worker.baseline && worker.tokens) worker.baseline = worker.tokens
    const lastAt = Math.max(agent.lastRequest?.at ?? 0, worker.lastToolAt, worker.spawnAt)
    if (!worker.hangStopped && now - lastAt >= HANG_MS) {
      worker.hangStopped = true
      $.ui.toast(`ultrapowers: ${worker.name} sent nothing for ${Math.round((now - lastAt) / 60000)} min; stopping and retrying it`)
      await $.tool.call({ tool: 'TaskStop', task_id: agent.id }).catch(() => {})
    }
    return
  }
  if (worker.reported) return
  worker.lostSince ??= now
  if (now - worker.lostSince < LOST_MS) return
  worker.reported = true
  worker.reportedAt = now
  if (!worker.retryOf && !run.paused) {
    run.pendingSpawn = { retryOf: worker.name }
    $.ui.toast(`ultrapowers: ${worker.name} ended without reporting; retrying it`)
    return
  }
  run.awaiting = { reason: 'failed', at: now, woken: true, told: false }
  await $.prompt.submit({ text: `ultrapowers: ${instruction('failed', run.slug, worker)}` })
}

async function workerRunning($) {
  return (await $.agent.list()).some(a => !a.parentId && a.type === WORKER && ACTIVE.has(a.status))
}

async function advance($) {
  if (run.worker && !run.worker.reported) return
  const marker = await findGo($, run.slug)
  if (marker) {
    if (!(await adoptRun($, marker))) return
    await $.fs.write(marker.path, '')
    run.slug = marker.slug
    run.paused = false
    run.awaiting = null
    run.pendingSpawn = { extra: marker.extra || run.carriedExtra }
    run.carriedExtra = ''
  }
  if (!run.pendingSpawn || run.paused) return
  if (!busy && (await needsRefresh($)) && (await refresh($))) return
  if (await workerRunning($)) return
  const pending = run.pendingSpawn
  run.pendingSpawn = null
  await spawnWorker($, pending)
}

// Nothing else wakes an orchestrator that ended its turn on a report it still had to act on.
async function nudge($) {
  const awaiting = run.awaiting
  if (!awaiting || busy || live.waiting || run.pendingSpawn) return
  const now = await stamp($)
  if (now - awaiting.at < NUDGE_MS) return
  if (!awaiting.woken) {
    awaiting.woken = true
    awaiting.at = now
    await $.prompt.submit({ text: `ultrapowers watchdog: the run has been idle for 5 min after \`${run.worker?.name ?? 'the worker'}\` reported ${awaiting.reason}. ${instruction(awaiting.reason, run.slug, run.worker ?? { name: 'the worker', agentId: '?' })} If you already stopped this run for the person, reply with one line and end your turn.` })
    return
  }
  if (!awaiting.told) {
    awaiting.told = true
    await tellPerson($, `autopilot ${run.slug}: still idle after a wake-up; it needs you`)
  }
}

async function adoptFromTurn($) {
  if (run?.modLoop) return
  const marker = await findGo($).catch(() => null)
  if (marker) await adoptRun($, marker)
}

async function tick($) {
  if (ticking) return
  ticking = true
  try {
    await refreshPanel($).catch(() => {})
    if (!run?.modLoop) return
    await resolveSlug($)
    await superviseWorker($)
    await advance($)
    await nudge($)
  } catch (err) {
    $.ui.toast(`ultrapowers: run supervisor failed (${err})`)
  } finally {
    ticking = false
  }
}

// The panel is a view; a failure in it must never hold up the run it shows.
async function showPanel($) {
  try {
    if ((await $.session.surfaces()).length) await openPanel($)
  } catch (err) {
    $.ui.toast(`ultrapowers: run panel unavailable (${err})`)
  }
}

async function openPanel($) {
  await $.ui.open({ id: PANE, title: 'Autopilot', rows: PANEL_ROWS })
  await refreshPanel($)
}

async function lastSliceStatus($, dir) {
  if (!(await $.fs.exists(`${dir}/status`))) return { last: null, deferred: 0 }
  const files = (await $.fs.list(`${dir}/status`)).filter(f => f.kind === 'file' && /^slice-.*\.md$/.test(f.name))
  let deferred = 0
  for (const f of files) if (/^STATUS:\s*deferred/m.test(await $.fs.read(`${dir}/status/${f.name}`))) deferred += 1
  const newest = files.sort((a, b) => b.mtimeMs - a.mtimeMs)[0]
  if (!newest) return { last: null, deferred }
  const text = await $.fs.read(`${dir}/status/${newest.name}`)
  return {
    last: {
      name: newest.name.replace(/\.md$/, ''),
      status: tokenOf(text) ?? '?',
      verified: text.match(/^VERIFIED:\s*(.+)$/m)?.[1]?.trim() ?? '',
    },
    deferred,
  }
}

async function refreshPanel($) {
  if (!run) return
  const slug = await resolveSlug($)
  if (slug && !(await activeTasks($)).includes(slug)) {
    $.ui.toast(`ultrapowers: ${slug} is done`)
    await $.ui.close({ id: PANE })
    run = null
    return
  }
  const dir = slug ? await taskDir($, slug) : ''
  const overview = slug ? await readText($, `${dir}/OVERVIEW.md`) : ''
  const progress = slug ? await readText($, `${dir}/PROGRESS.md`) : ''
  const nextSlide = slug ? await readText($, `${dir}/NEXT_SLIDE.md`) : ''
  const dod = section(overview, 'Definition of Done')
  const open = dod.split('\n').filter(l => /^\s*- \[ \]/.test(l))
  const isForUser = l => l.includes('[user-gated]') || /not verified:/i.test(l)
  const slices = sliceCount(progress)
  run.startProgress ??= slices
  const usage = await $.session.usage().catch(() => null)
  panel = {
    dodDone: (dod.match(/^\s*- \[x\]/gim) ?? []).length,
    dodTotal: (dod.match(/^\s*- \[[ x]\]/gim) ?? []).length,
    nextItem: open.map(l => l.replace(/^\s*- \[ \]\s*/, '')).find(l => !isForUser(l)) ?? '',
    forUser: open.filter(isForUser).length,
    slices,
    now: thisSlice(nextSlide),
    contextPercent: usage?.context?.percent,
    costUsd: usage?.cost?.usd,
    ...(slug ? await lastSliceStatus($, dir) : { last: null, deferred: 0 }),
  }
  $.ui.invalidate('ui.render')
}

function describeActivity(e) {
  const relative = path => (cwd && path?.startsWith(`${cwd}/`) ? path.slice(cwd.length + 1) : path ?? '')
  const clip = (text, max = 70) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)
  switch (e.tool) {
    case 'Edit':
    case 'MultiEdit':
    case 'Write':
    case 'NotebookEdit':
      return `editing ${relative(e.file_path ?? e.notebook_path)}`
    case 'Read':
      return `reading ${relative(e.file_path)}`
    case 'Bash':
      return `running ${clip(e.description || e.command || '')}`
    case 'Grep':
    case 'Glob':
      return `searching ${clip(e.pattern ?? '')}`
    case 'Agent':
      return `spawned ${clip(e.description ?? 'a helper')}`
    case 'WebFetch':
    case 'WebSearch':
      return 'researching on the web'
    default:
      return e.tool.startsWith('mcp__') ? `using ${e.tool.split('__')[1]}` : e.tool
  }
}

function duration(ms) {
  const minutes = Math.max(0, Math.round(ms / 60000))
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

const kTokens = n => `${Math.round(n / 1000)}k`

function bar(done, total, width = 16) {
  const filled = total ? Math.round((done / total) * width) : 0
  return '█'.repeat(filled) + '░'.repeat(width - filled)
}

export function register(on) {
  on('session.start', async ($, e, next) => {
    loadedAt = await $.clock.now()
    cwd = e.cwd
    $.clock.every(TICK_MS, () => tick($))
    return next(e)
  })

  on('command.run', { command: ['clear', 'autopilot', ORCHESTRATOR] }, async ($, e, next) => {
    // The refresh's own /clear and resume must neither end the run nor restart its bookkeeping.
    if (e.origin?.kind === 'plugin' && e.origin.name.split('@')[0] === 'ultrapowers') return next(e)
    const command = e.command === 'clear' ? 'clear' : qualify(e.command)
    if (command === 'clear' && run) {
      run = null
      await $.ui.close({ id: PANE })
    }
    if (command !== ORCHESTRATOR) return next(e)
    await onRunStart($, command, e.args)
    // Nothing can drive the loop in -p, SDK or cloud runs, so those keep the skill's own loop.
    return next(run.modLoop ? { ...e, args: withFlag(e.args) } : e)
  })

  on('tool.call', { tool: 'Skill' }, async ($, e, next) => {
    const skill = qualify(e.skill)
    // Continuation legs start the skill too; tagging one would hand the main session's loop to a leg.
    if (e.agentId || skill !== ORCHESTRATOR) return next(e)
    await onRunStart($, skill, e.args ?? '')
    return next(run.modLoop ? { ...e, args: withFlag(e.args ?? '') } : e)
  })

  on('agent.report', { subagentType: WORKER }, async ($, e, next) => {
    if (isTracked(e)) return route($, e, next)
    return relay($, e, next)
  })

  on('agent.offer', { agent: WORKER }, async ($, e, next) => (run || e.agentId ? next(e) : { isOffered: false }))

  on('session.stop', async ($, e, next) => {
    if (run?.modLoop) {
      run.paused = true
      run.pendingSpawn = null
      run.awaiting = null
      $.ui.toast(`ultrapowers: autopilot paused; a slice in flight still finishes. /autopilot ${run.slug ?? ''} resumes.`)
    }
    return next(e)
  })

  // Observe-only: what the worker is doing right now, for the panel and the hang check.
  on('tool.call', async ($, e, next) => {
    if (!run) return next(e)
    if (e.agentId) {
      try {
        // The worker's own scouts and builders count: a worker waiting on its children is not hung.
        if (run.worker) run.worker.lastToolAt = await stamp($)
        live.activity = describeActivity(e)
        $.ui.invalidate('ui.render')
      } catch {}
      return next(e)
    }
    if (e.tool !== 'AskUserQuestion') return next(e)
    live.waiting = true
    $.ui.invalidate('ui.render')
    try {
      return await next(e)
    } finally {
      live.waiting = false
      $.ui.invalidate('ui.render')
    }
  })

  on('turn.start', async ($, e, next) => {
    if (!e.agentId) {
      busy = true
      turnStartedAt = await stamp($)
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId) return result
    busy = false
    if (e.reason === 'aborted') {
      if (run) run.awaiting = null
      return result
    }
    if (e.reason === 'answer') void adoptFromTurn($).then(() => tick($))
    return result
  })

  on('ui.render', { component: 'Pane' }, async ($, e, next) => {
    if (e.requestId !== PANE) return next(e)
    const { Box, Text } = $.ui.resolve(e)
    if (!run || !panel) return Text({ dimColor: true, children: ['Waiting for the run to start...'] })
    const line = (text, props = {}) => Text({ wrap: 'truncate-end', ...props, children: [text] })
    const elapsed = Date.now() - run.startedAt
    const shipped = panel.slices - (run.startProgress ?? panel.slices)
    const pace = shipped > 0 ? ` · ~${duration(elapsed / shipped)} per slice` : ''
    const { last } = panel
    const worker = run.worker && !run.worker.reported ? run.worker : null
    const workerTokens = worker?.tokens ? ` · ${kTokens(worker.tokens)} tok${worker.baseline ? ` (start ${kTokens(worker.baseline)})` : ''}` : ''
    const sliceAge = worker ? ` · ${duration(Date.now() - worker.spawnAt)}` : ''
    const later = [panel.forUser && `${panel.forUser} check${panel.forUser === 1 ? '' : 's'} for you at the end`, panel.deferred && `${panel.deferred} deferred`].filter(Boolean)
    const meters = [panel.contextPercent != null && `context ${panel.contextPercent}%`, panel.costUsd != null && `$${panel.costUsd.toFixed(2)}`].filter(Boolean)
    const footer = [later.length ? later.join(' · ') : 'nothing waiting on you', ...meters].join(' · ')
    return Box({
      flexDirection: 'column',
      children: [
        line(`${run.slug ?? 'resolving task'} · slice ${panel.slices + 1} · ${duration(elapsed)}${pace} · ${run.refreshes} refreshes${run.paused ? ' · paused' : ''}`, { bold: true }),
        line(`${bar(panel.dodDone, panel.dodTotal)} ${panel.dodDone}/${panel.dodTotal} done${panel.nextItem ? ` · next: ${panel.nextItem}` : ''}`, { color: 'green' }),
        live.waiting
          ? line('? waiting for your answer', { color: 'yellow', bold: true })
          : line(`▶ ${panel.now || 'planning the next slice'}${sliceAge}${workerTokens}`),
        line(`  ↳ ${worker ? live.activity || 'starting' : 'no worker running'}`, { dimColor: true }),
        last
          ? line(`${last.status === 'blocked' ? '✗' : '✓'} ${last.name} ${last.status}${last.verified ? ` · ${last.verified}` : ''}`, { color: last.status === 'blocked' ? 'red' : last.status === 'deferred' ? 'yellow' : undefined })
          : line('no slice finished yet this run', { dimColor: true }),
        line(footer, { color: later.length ? 'yellow' : undefined, dimColor: !later.length }),
      ],
    })
  })
}
