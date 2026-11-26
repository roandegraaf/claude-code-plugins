import { expect, mock, test } from 'claude-code/testing'

const START = 1_000_000
const SEC = 1000
const MIN = 60_000
const WORKER = 'ultrapowers:slice-worker'
const TASK = 'docs/slides/demo'

type Entry = { kind: 'file' | 'dir'; mtimeMs: number; text?: string }
type Agent = { id: string; status: string; type: string; parentId?: string; lastRequest?: { at: number }; tokenCount?: number; description?: string }

function setup(on, { surfaces = ['terminal'], percent = 10 } = {}) {
  const clock = mock.clock(on, { now: START })
  const entries: Record<string, Entry> = {
    'docs/slides/demo': { kind: 'dir', mtimeMs: 1 },
    'docs/slides/demo/status': { kind: 'dir', mtimeMs: 1 },
    'docs/slides/demo/PROGRESS.md': { kind: 'file', mtimeMs: 1, text: '## Slice: one\n' },
    'docs/slides/demo/NEXT_SLIDE.md': { kind: 'file', mtimeMs: 1, text: '# Next\n\n## This slice\nBuild the export.\n' },
  }
  const rel = (path: string) => path.slice(path.indexOf('docs/slides'))
  on('fs.exists', ($, e) => ({ value: rel(e.path) === 'docs/slides' || rel(e.path) in entries }))
  on('fs.list', ($, e) => {
    const dir = rel(e.path) + '/'
    const names = Object.keys(entries).filter(p => p.startsWith(dir) && !p.slice(dir.length).includes('/'))
    return { value: names.map(p => ({ name: p.slice(dir.length), kind: entries[p].kind, size: 0, mtimeMs: entries[p].mtimeMs, isLink: false })) }
  })
  on('fs.read', ($, e) => ({ value: entries[rel(e.path)]?.text ?? '' }))
  on('fs.write', ($, e) => { entries[rel(e.path)] = { kind: 'file', mtimeMs: clock.now(), text: e.text }; return { value: undefined } })
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.stop', ($, e) => ({ isTurnRunning: e.isTurnRunning }))
  on('session.surfaces', () => ({ value: surfaces }))
  on('session.root', () => ({ value: '/repo' }))
  const usage = { percent }
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200_000, percent: usage.percent }, rateLimits: [], cost: { usd: 1.5 } } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  const toasts: string[] = []
  on('ui.toast', ($, e) => { toasts.push(e.text); return { value: undefined } })
  const notified: string[] = []
  on('ui.notify', ($, e) => { notified.push(e.text); return { value: { isSent: true, channel: 'terminal' } } })
  const agents: Agent[] = []
  on('agent.list', () => ({ value: agents.map(a => ({ description: a.description ?? a.id, tokenCount: 0, tokenSamples: [], ...a })) }))
  const spawns: Array<{ description?: string; prompt: string; name?: string; subagentType?: string; subagent_type?: string }> = []
  on('agent.spawn', ($, e) => {
    spawns.push(e)
    const id = `w${spawns.length}`
    agents.push({ id, status: 'running', type: WORKER, description: e.description, lastRequest: { at: clock.now() } })
    return { model: 'claude-opus-5-5', agentId: id }
  })
  on('agent.report', ($, e) => ({ text: e.text, review: 'off' }))
  const commands: string[] = []
  on('command.run', ($, e) => { commands.push(`${e.command}|${e.args}`); return { text: '' } })
  const stopped: string[] = []
  on('tool.call', ($, e) => { if (e.tool === 'TaskStop') stopped.push((e as { task_id: string }).task_id); return { result: 'ok' } })
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  const wakes: string[] = []
  on('prompt.submit', ($, e) => { wakes.push(e.text); return { text: e.text } })
  return { clock, entries, toasts, notified, agents, spawns, commands, stopped, wakes, usage }
}

async function start($, args = 'demo') {
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'ultrapowers:autopilot', args })
}

function writeGo(env, extra = '') {
  env.entries[`${TASK}/status/go`] = { kind: 'file', mtimeMs: env.clock.now(), text: `go\n${extra}` }
}

async function tick(env, ms = 5 * SEC) {
  await env.clock.advance(ms)
}

async function finish($, env, agentId: string, name: string, statusText: string | null, { progress = true, status = 'completed' } = {}) {
  if (progress) env.entries[`${TASK}/PROGRESS.md`].text += `## Slice: ${name} work\n`
  if (statusText) env.entries[`${TASK}/status/${name}.md`] = { kind: 'file', mtimeMs: env.clock.now(), text: statusText }
  const agent = env.agents.find(a => a.id === agentId)
  if (agent) agent.status = status === 'completed' ? 'completed' : status === 'failed' ? 'failed' : 'killed'
  return $.agent.report({ agentId, subagentType: WORKER, provider: { plugin: 'ultrapowers', tier: 'plugin' } as never, status: status as never, text: statusText?.split('\n')[0] ?? '' })
}

test('runs are tagged mod-loop only where a terminal can show them', async ($, on) => {
  const env = setup(on)
  await start($, 'demo review')
  await $.command.run({ command: 'status', args: '' })
  expect(env.commands).toEqual(['ultrapowers:autopilot|demo review mod-loop', 'status|'])
})

test('without a terminal the run stays untagged and the mod never spawns, even on a go marker', async ($, on) => {
  const env = setup(on, { surfaces: [] })
  await start($)
  writeGo(env)
  await tick(env, 30 * SEC)
  expect(env.commands).toEqual(['ultrapowers:autopilot|demo'])
  expect(env.spawns).toEqual([])
})

test('a go marker spawns one unnamed worker; a routine more is consumed and the next slice starts', async ($, on) => {
  const env = setup(on)
  await start($)
  writeGo(env, 'The person chose option B.')
  await tick(env)
  expect(env.spawns.length).toBe(1)
  expect(env.spawns[0].name).toBeUndefined()
  expect(env.spawns[0].subagent_type ?? env.spawns[0].subagentType).toBe(WORKER)
  expect(env.spawns[0].description).toBe('slice-2')
  expect(env.spawns[0].prompt).toContain('You are `slice-2`')
  expect(env.spawns[0].prompt).toContain('The person chose option B.')
  expect(env.entries[`${TASK}/status/go`].text).toBe('')

  await tick(env)
  expect(env.spawns.length).toBe(1)

  await tick(env, SEC)
  const result = await finish($, env, 'w1', 'slice-2', 'STATUS: more\nVERIFIED: pnpm test → 0\n')
  expect(result.consumed).toContain('routine slice')
  expect(env.toasts.some(t => t.startsWith('Slice 2 done: slice-2 work → next: Build the export.'))).toBe(true)
  await tick(env)
  expect(env.spawns.map(s => s.description)).toEqual(['slice-2', 'slice-3'])
  expect(env.wakes).toEqual([])
})

test('a worker that still reads as running right after its report is not mistaken for resumed', async ($, on) => {
  const env = setup(on)
  await start($)
  writeGo(env)
  await tick(env)
  await tick(env, SEC)
  env.entries[`${TASK}/PROGRESS.md`].text += '## Slice: two\n'
  env.entries[`${TASK}/status/slice-2.md`] = { kind: 'file', mtimeMs: env.clock.now(), text: 'STATUS: more\n' }
  await $.agent.report({ agentId: 'w1', subagentType: WORKER, provider: { plugin: 'ultrapowers', tier: 'plugin' } as never, status: 'completed', text: 'STATUS: more' })
  await tick(env)
  expect(env.spawns.length).toBe(1)
  env.agents[0].status = 'completed'
  await tick(env)
  expect(env.spawns.length).toBe(2)
  await tick(env, 2 * MIN)
  expect(env.spawns.length).toBe(2)
})

test('done, needs_input and blocked reach the orchestrator with the status file, an instruction and a notification', async ($, on) => {
  const env = setup(on)
  await start($)
  writeGo(env)
  await tick(env)
  await tick(env, SEC)
  const result = await finish($, env, 'w1', 'slice-2', 'STATUS: needs_input\nVERIFIED: none\nWhich export format?\n', { progress: false })
  expect(result.consumed).toBeUndefined()
  expect(result.text).toContain('worker status file /repo/docs/slides/demo/status/slice-2.md')
  expect(result.text).toContain('SendMessage the answer to agent id `w1`')
  expect(env.notified).toEqual(['autopilot demo: needs your answer'])
  await tick(env, 10 * MIN)
  expect(env.spawns.length).toBe(1)
  expect(env.wakes).toEqual([])

  env.agents[0].status = 'running'
  env.agents[0].lastRequest = { at: env.clock.now() }
  await tick(env)
  await tick(env, SEC)
  const done = await finish($, env, 'w1', 'slice-2', 'STATUS: done\nVERIFIED: pnpm test → 0\n')
  expect(done.text).toContain('Finalize')
  expect(env.notified[1]).toBe('autopilot demo: done, finalizing')
  await tick(env, 10 * MIN)
  expect(env.spawns.length).toBe(1)
})

test('more without a new slice entry, review mode and a paused run all go to the orchestrator', async ($, on) => {
  const env = setup(on)
  await start($)
  writeGo(env)
  await tick(env)
  await tick(env, SEC)
  const stuck = await finish($, env, 'w1', 'slice-2', 'STATUS: more\n', { progress: false })
  expect(stuck.text).toContain('(no-progress')

  writeGo(env)
  await tick(env)
  expect(env.spawns.length).toBe(2)
  env.entries[`${TASK}/autopilot.json`] = { kind: 'file', mtimeMs: 1, text: '{"commit":false,"review":true}' }
  await tick(env, SEC)
  const review = await finish($, env, 'w2', 'slice-2', 'STATUS: more\n')
  expect(review.text).toContain('(review')

  writeGo(env)
  await tick(env)
  delete env.entries[`${TASK}/autopilot.json`]
  await $.session.stop({ isTurnRunning: false })
  await tick(env, SEC)
  const paused = await finish($, env, 'w3', 'slice-3', 'STATUS: more\n')
  expect(paused.text).toContain('(paused')
  await tick(env, 10 * MIN)
  expect(env.spawns.length).toBe(3)
})

test('a worker that ends without any status is retried once, then handed to the orchestrator', async ($, on) => {
  const env = setup(on)
  await start($)
  writeGo(env)
  await tick(env)
  const first = await finish($, env, 'w1', 'slice-2', null, { progress: false, status: 'failed' })
  expect(first.consumed).toContain('re-spawned as slice-2-retry')
  await tick(env)
  expect(env.spawns[1].description).toBe('slice-2-retry')

  const second = await finish($, env, 'w2', 'slice-2-retry', null, { progress: false, status: 'failed' })
  expect(second.text).toContain('(failed')
  expect(env.notified).toEqual(['autopilot demo: a worker failed twice'])
})

test('a worker that dies after its handoff but before its status counts as more', async ($, on) => {
  const env = setup(on)
  await start($)
  writeGo(env)
  await tick(env)
  const result = await finish($, env, 'w1', 'slice-2', null, { status: 'failed' })
  expect(result.consumed).toContain('routine slice')
})

test('a hung worker is stopped and its stop retried; a vanished one is retried after a minute', async ($, on) => {
  const env = setup(on)
  await start($)
  writeGo(env)
  await tick(env)
  await tick(env, 29 * MIN)
  expect(env.stopped).toEqual([])
  await tick(env, 2 * MIN)
  expect(env.stopped).toEqual(['w1'])
  await finish($, env, 'w1', 'slice-2', null, { progress: false, status: 'stopped' })
  await tick(env)
  expect(env.spawns[1].description).toBe('slice-2-retry')

  env.agents.splice(env.agents.findIndex(a => a.id === 'w2'), 1)
  await tick(env, 30 * SEC)
  expect(env.spawns.length).toBe(2)
  await tick(env, 45 * SEC)
  expect(env.wakes.length).toBe(1)
  expect(env.wakes[0]).toContain('ended twice without a STATUS line')
})

test('a worker keeps its slot while it keeps sending requests', async ($, on) => {
  const env = setup(on)
  await start($)
  writeGo(env)
  await tick(env)
  for (let i = 0; i < 4; i++) {
    await tick(env, 20 * MIN)
    env.agents[0].lastRequest = { at: env.clock.now() }
  }
  expect(env.stopped).toEqual([])
  expect(env.spawns.length).toBe(1)
})

test('a go marker past 30% context refreshes first; the resumed orchestrator then gets its worker', async ($, on) => {
  const env = setup(on, { percent: 45 })
  await start($, 'demo review')
  env.agents.push({ id: 'old', status: 'idle', type: WORKER }, { id: 'done', status: 'completed', type: WORKER })
  env.commands.length = 0
  writeGo(env)
  await tick(env)
  expect(env.stopped).toEqual(['old'])
  expect(env.commands).toEqual(['clear|', 'ultrapowers:autopilot|demo review mod-loop resumed'])
  expect(env.spawns).toEqual([])

  env.usage.percent = 4
  writeGo(env)
  await tick(env)
  expect(env.spawns.length).toBe(1)
})

test('a refresh without progress since the last one spawns instead of clearing again', async ($, on) => {
  const env = setup(on, { percent: 45 })
  await start($)
  writeGo(env)
  await tick(env)
  env.commands.length = 0
  writeGo(env)
  await tick(env)
  expect(env.commands).toEqual([])
  expect(env.spawns.length).toBe(1)
})

test('no refresh while the orchestrator is mid-turn', async ($, on) => {
  const env = setup(on, { percent: 45 })
  await start($)
  env.commands.length = 0
  await $.turn.start({ text: '', turnId: 't1' })
  writeGo(env)
  await tick(env)
  expect(env.commands).toEqual([])
  expect(env.spawns.length).toBe(1)
})

test('a stale go marker is ignored, and one this session\'s own turn wrote picks the run back up after a reload', async ($, on) => {
  const env = setup(on)
  env.entries[`${TASK}/status/go`] = { kind: 'file', mtimeMs: START - 10 * MIN, text: 'go\n' }
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await tick(env, 30 * SEC)
  expect(env.spawns).toEqual([])

  await $.turn.start({ text: '', turnId: 't1' })
  writeGo(env)
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
  await tick(env)
  expect(env.spawns.length).toBe(1)
  expect(env.spawns[0].prompt).toContain('docs/slides/demo/')
})

test('another session\'s fresh go marker is never taken over', async ($, on) => {
  const env = setup(on)
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: '', turnId: 't1' })
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
  await tick(env, 10 * SEC)
  writeGo(env)
  await tick(env, 60 * SEC)
  expect(env.spawns).toEqual([])
})

test('a worker waiting on its own builders is not taken for hung', async ($, on) => {
  const env = setup(on)
  await start($)
  writeGo(env)
  await tick(env)
  for (let i = 0; i < 4; i++) {
    await tick(env, 20 * MIN)
    await $.tool.call({ tool: 'Edit', file_path: 'src/a.ts', old_string: 'a', new_string: 'b', agentId: 'builder-1' } as never)
  }
  expect(env.stopped).toEqual([])
})

test('the person\'s answer carried on a go marker survives a context refresh', async ($, on) => {
  const env = setup(on, { percent: 45 })
  await start($)
  writeGo(env, 'Use CSV, not XLSX.')
  await tick(env)
  expect(env.commands.at(-1)).toBe('ultrapowers:autopilot|demo mod-loop resumed')
  env.usage.percent = 3
  writeGo(env)
  await tick(env)
  expect(env.spawns[0].prompt).toContain('Use CSV, not XLSX.')
})

test('a go marker written while a worker ran is dropped when its report needs the orchestrator', async ($, on) => {
  const env = setup(on)
  await start($)
  writeGo(env)
  await tick(env)
  writeGo(env)
  await tick(env, SEC)
  await finish($, env, 'w1', 'slice-2', 'STATUS: blocked\nVERIFIED: pnpm test → 1\n', { progress: false })
  await tick(env, 10 * MIN)
  expect(env.spawns.length).toBe(1)
})

test('a /clear the person types ends the run', async ($, on) => {
  const env = setup(on)
  await start($)
  await $.command.run({ command: 'clear', args: '' })
  env.entries[`${TASK}/status/go`] = { kind: 'file', mtimeMs: START - 10 * MIN, text: 'go\n' }
  await tick(env, 30 * SEC)
  expect(env.spawns).toEqual([])
})

test('a worker the mod did not start gets its fresh status file attached', async ($, on) => {
  const env = setup(on, { surfaces: [] })
  await start($)
  await tick(env, SEC)
  env.entries[`${TASK}/status/slice-4.md`] = { kind: 'file', mtimeMs: env.clock.now(), text: 'STATUS: more\nVERIFIED: npm test → 0\n' }
  const result = await $.agent.report({ agentId: 'leg-worker', parentAgentId: 'leg', subagentType: WORKER, provider: { plugin: 'ultrapowers', tier: 'plugin' } as never, status: 'failed', text: '' })
  expect(result.text).toContain('worker status file /repo/docs/slides/demo/status/slice-4.md')
  expect(result.text).toContain('STATUS: more')
  const again = await $.agent.report({ agentId: 'leg-worker', subagentType: WORKER, provider: { plugin: 'ultrapowers', tier: 'plugin' } as never, status: 'completed', text: 'STATUS: more' })
  expect(again.text).toBe('STATUS: more')
})

test('the slice worker is offered to the model only during a run, and always for a resume', async ($, on) => {
  const env = setup(on)
  on('agent.offer', () => ({ isOffered: true }))
  const offer = (agentId?: string) => $.agent.offer({ agent: WORKER, description: '', source: 'plugin', provider: { plugin: 'ultrapowers', tier: 'plugin' } as never, ...(agentId ? { agentId } : {}) } as never)
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  expect((await offer()).isOffered).toBe(false)
  expect((await offer('w9')).isOffered).toBe(true)
  await $.command.run({ command: 'ultrapowers:autopilot', args: 'demo' })
  expect((await offer()).isOffered).toBe(true)
  expect(env.spawns).toEqual([])
})

test('a deferred report the orchestrator leaves idle gets one wake-up, then the person is told', async ($, on) => {
  const env = setup(on)
  await start($)
  writeGo(env)
  await tick(env)
  await tick(env, SEC)
  const result = await finish($, env, 'w1', 'slice-2', 'STATUS: deferred\nVERIFIED: none\nNeeds the Stripe key.\n')
  expect(result.text).toContain('(deferred')
  expect(env.notified).toEqual([])
  await tick(env, 4 * MIN)
  expect(env.wakes).toEqual([])
  await tick(env, 2 * MIN)
  expect(env.wakes.length).toBe(1)
  expect(env.wakes[0]).toContain('ultrapowers watchdog')
  await tick(env, 6 * MIN)
  expect(env.wakes.length).toBe(1)
  expect(env.notified).toEqual(['autopilot demo: still idle after a wake-up; it needs you'])
})

test('an interrupted orchestrator turn cancels the pending wake-up', async ($, on) => {
  const env = setup(on)
  await start($)
  writeGo(env)
  await tick(env)
  await tick(env, SEC)
  await finish($, env, 'w1', 'slice-2', 'STATUS: deferred\n')
  await $.turn.start({ text: '', turnId: 't1' })
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: true, turnId: 't1', reason: 'aborted' })
  await tick(env, 20 * MIN)
  expect(env.wakes).toEqual([])
})

test('a shell cd into the task folder does not hide the marker from the mod', async ($, on) => {
  const env = setup(on)
  await start($)
  env.entries[`${TASK}/status/go`] = { kind: 'file', mtimeMs: env.clock.now(), text: 'go\n' }
  await tick(env)
  expect(env.spawns[0].prompt).toContain('`docs/slides/demo/`')
})
