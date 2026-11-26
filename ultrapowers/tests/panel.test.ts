import { expect, mock, test } from 'claude-code/testing'

const FILES: Record<string, string> = {
  'docs/slides/demo/OVERVIEW.md': '# Demo\n\n## Definition of Done\n- [x] login works\n  GIVEN a user, WHEN they log in, THEN they land on Today\n- [ ] [user-gated] live payment\n  GIVEN prod, WHEN paying, THEN the order is Paid\n- [ ] dark mode follows the OS — not verified: no browser\n  GIVEN a dark OS, WHEN opening, THEN it renders dark\n- [ ] export works\n  GIVEN rows, WHEN exporting, THEN a CSV downloads\n\n## Open questions\n- [ ] not counted\n',
  'docs/slides/demo/PROGRESS.md': '## Slice: auth model\nok\n\n## Slice: login form\nok\n',
  'docs/slides/demo/NEXT_SLIDE.md': '# Next slice — demo\n\n## This slice\n\nBuild the CSV export endpoint.\n',
  'docs/slides/demo/status/slice-2.md': 'STATUS: more\nVERIFIED: pnpm test → 0 (12/12)\nLogin form shipped.\n',
}

async function settle() {
  for (let i = 0; i < 20; i++) await new Promise(r => setTimeout(r, 0))
}

test('a run opens a compact panel showing progress, the worker and the session meters', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const files = { ...FILES }
  const rel = (path: string) => path.slice(path.indexOf('docs/slides'))
  const dirs = new Set(['docs/slides', 'docs/slides/demo', 'docs/slides/demo/status'])
  const mtimes: Record<string, number> = { 'docs/slides/demo/status/slice-2.md': 1 }
  on('fs.exists', ($, e) => ({ value: dirs.has(rel(e.path)) || rel(e.path) in files }))
  on('fs.list', ($, e) => {
    const dir = rel(e.path) + '/'
    if (rel(e.path) === 'docs/slides') return { value: [{ name: 'demo', kind: 'dir', size: 0, mtimeMs: 0, isLink: false }] }
    const names = Object.keys(files).filter(p => p.startsWith(dir) && !p.slice(dir.length).includes('/'))
    return { value: names.map(p => ({ name: p.slice(dir.length), kind: 'file', size: 0, mtimeMs: mtimes[p] ?? clock.now(), isLink: false })) }
  })
  on('fs.read', ($, e) => ({ value: files[rel(e.path)] }))
  on('fs.write', ($, e) => { files[rel(e.path)] = e.text; mtimes[rel(e.path)] = clock.now(); return { value: undefined } })
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.surfaces', () => ({ value: ['terminal'] }))
  on('session.root', () => ({ value: '/repo' }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 1000, percent: 12 }, rateLimits: [], cost: { usd: 3.2 } } }))
  const opened: Array<{ id: string; rows?: number }> = []
  on('ui.open', ($, e) => { opened.push({ id: e.id, rows: e.rows }); return { value: { isPlaced: true } } })
  on('command.run', () => ({ text: '' }))
  on('tool.call', () => ({ result: 'ok' }))
  const agents: Array<Record<string, unknown>> = []
  on('agent.spawn', ($, e) => {
    agents.push({ id: 'w1', status: 'running', type: 'ultrapowers:slice-worker', description: e.description, tokenCount: 61_000, tokenSamples: [], lastRequest: { at: clock.now() } })
    return { model: 'claude-opus-5-5', agentId: 'w1' }
  })
  on('agent.list', () => ({ value: agents }))

  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'ultrapowers:autopilot', args: 'demo' })
  await settle()
  expect(opened).toEqual([{ id: 'ultrapowers-run', rows: 6 }])
  files['docs/slides/demo/status/go'] = 'go\n'
  await clock.advance(5000)
  await clock.advance(5000)
  await $.tool.call({ tool: 'Edit', file_path: 'src/export/csv.ts', old_string: 'a', new_string: 'b', agentId: 'w1' } as never)

  const ui = await $.ui.mount({ plugin: 'ultrapowers', surface: 'terminal', component: 'Pane', props: {} as never, requestId: 'ultrapowers-run' } as never)
  for (const text of ['demo · slice 3', '1/4 done · next: export works', '▶ Build the CSV export endpoint.', '61k tok', '↳ editing src/export/csv.ts', '✓ slice-2 more · pnpm test → 0 (12/12)', '2 checks for you at the end', 'context 12% · $3.20']) {
    expect(await ui.find({ text })).toBeTruthy()
  }
})

test('the panel says so while the run waits for your answer', async ($, on) => {
  on('fs.exists', () => ({ value: false }))
  on('session.surfaces', () => ({ value: ['terminal'] }))
  on('session.root', () => ({ value: '/repo' }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('command.run', () => ({ text: '' }))
  let answer: (v: unknown) => void = () => {}
  on('tool.call', () => new Promise(r => { answer = r }) as never)

  await $.command.run({ command: 'ultrapowers:autopilot', args: 'demo' })
  await settle()
  const pending = $.tool.call({ tool: 'AskUserQuestion', questions: [] } as never)
  await settle()
  const ui = await $.ui.mount({ plugin: 'ultrapowers', surface: 'terminal', component: 'Pane', props: {} as never, requestId: 'ultrapowers-run' } as never)
  expect(await ui.find({ text: '? waiting for your answer' })).toBeTruthy()
  answer({ result: 'ok' })
  await pending
})
