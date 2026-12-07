import { expect, test } from 'claude-code/testing'

import { createStreamFilter, parseReply } from '../hooks/reply'

const REPLY = `Run \`npm test\`: login works again.

\`\`\`ts
verify(token, secret)
\`\`\`

<next>
- Run the tests
- "Why did it break?"
- Commit it
</next>`

const SHOWN = 'Run `npm test`: login works again.\n\n```ts\nverify(token, secret)\n```'

const MESSAGE = {
  plugin: 'tldr',
  component: 'AssistantMessage',
  requestId: 'msg-1',
} as const

const BAND = {
  plugin: 'tldr',
  component: 'AbovePrompt',
  requestId: 'band',
} as const

const SURFACES = ['terminal', 'desktop', 'vscode', 'mobile'] as const

const bandProps = (hasSurvey: boolean) => ({
  hasSurvey,
  isCollapsed: false,
  isWorking: false,
  maxRows: 4,
  bodyColumns: 100,
  scroll: { offset: 0, bodyRows: 4 },
  view: {},
})

const answered = (answer: string) =>
  ({ answer, durationMs: 10, isAborted: false, turnId: 'turn-1', reason: 'answer' }) as const

test('a reply splits into its answer and follow-ups', () => {
  expect(parseReply(REPLY)).toEqual({ body: SHOWN, next: ['Run the tests', 'Why did it break?', 'Commit it'] })
})

test('a plain reply, or tags quoted in code, is left alone', () => {
  expect(parseReply('Done: the build passes.')).toBeNull()
  expect(parseReply('Use it like this:\n\n```\n<next>\n- a\n</next>\n```')).toBeNull()
  expect(parseReply('The `<next>` tag opens the follow-ups.')).toBeNull()
})

test('a reply from the old format shows whole, without its tags', () => {
  const reply = parseReply('<tldr>\nRun it.\n</tldr>\n\nThe long part.\n\n<next>\n- Go\n</next>')

  expect(reply).toEqual({ body: 'Run it.\n\nThe long part.', next: ['Go'] })
  expect(parseReply('<tldr>Run it.</tldr>\n\nWhy.')).toEqual({ body: 'Run it.\n\nWhy.', next: [] })
})

test('the stream hides only the follow-up block', () => {
  const filter = createStreamFilter()

  expect(filter('Fixed.\n')).toBeNull()
  expect(filter('```\n<next>\n```\n')).toBeNull()
  expect(filter('Done.\n<next>\n- Run it\n')).toBe('Done.\n')
  expect(filter('- Commit\n')).toBe('')
  expect(filter('</next>')).toBe('')
})

test('the stream hook rewrites only what it hides', async ($, on) => {
  on('classic.MessageDisplay', () => ({}))
  const flush = (index: number, delta: string, final = false) =>
    $.classic.MessageDisplay({ turn_id: 'turn-1', message_id: 'msg-1', index, final, delta })

  expect(await flush(0, 'Run it.\n')).toEqual({})
  expect(await flush(1, '<next>\n- Go\n')).toEqual({ displayContent: '' })
  expect(await flush(2, '</next>', true)).toEqual({ displayContent: '' })
  expect(await flush(0, 'A plain reply.\n', true)).toEqual({})
})

test('the reply draws without its follow-up block', async ($, on) => {
  on('ui.render', { component: 'AssistantMessage' }, ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>{e.props.text}</Text>
  })

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...MESSAGE, surface, props: { text: REPLY, isFirstOfReply: true } })

    expect((await ui.find({ type: 'Text' }))?.text).toBe(SHOWN)
    expect(await ui.find({ type: 'Button' })).toBeUndefined()
    await ui.unmount()
  }

  const plain = await $.ui.mount({ ...MESSAGE, surface: 'terminal', props: { text: 'Done.', isFirstOfReply: true } })
  expect((await plain.find({ type: 'Text' }))?.text).toBe('Done.')
  await plain.unmount()
})

test('the band sends a follow-up', async ($, on) => {
  const sent: string[] = []
  on('prompt.submit', (_, e) => {
    sent.push(e.text)

    return { text: e.text }
  })
  on('turn.complete', () => ({ text: '' }))

  await $.turn.complete(answered(REPLY))

  for (const surface of SURFACES) {
    const band = await $.ui.mount({ ...BAND, surface, props: bandProps(false) })
    expect((await band.findAll({ type: 'Button' })).map(button => button.props.hotkey)).toEqual(['1', '2', '3'])
    await band.unmount()
  }

  const band = await $.ui.mount({ ...BAND, surface: 'terminal', props: bandProps(false) })
  await band.press({ key: 'next-1' })
  expect(sent).toEqual(['Why did it break?'])
  expect(await band.find({ type: 'Button' })).toBeUndefined()
  await band.unmount()
})

test('the band stays empty after a plain answer or a survey', async ($, on) => {
  on('turn.complete', () => ({ text: '' }))

  await $.turn.complete(answered(REPLY))
  const survey = await $.ui.mount({ ...BAND, surface: 'terminal', props: bandProps(true) })
  expect(await survey.find({ type: 'Button' })).toBeUndefined()
  await survey.unmount()

  await $.turn.complete(answered('Done.'))
  const band = await $.ui.mount({ ...BAND, surface: 'terminal', props: bandProps(false) })
  expect(await band.find({ type: 'Button' })).toBeUndefined()
  await band.unmount()
})

test('the band yields while Claude works', async ($, on) => {
  on('turn.complete', () => ({ text: '' }))

  await $.turn.complete(answered(REPLY))
  const band = await $.ui.mount({ ...BAND, surface: 'terminal', props: { ...bandProps(false), isWorking: true } })
  expect(await band.find({ type: 'Button' })).toBeUndefined()
  await band.unmount()
})

test('a bare digit typed into the composer works the band', async ($, on) => {
  const sent: string[] = []
  on('prompt.submit', (_, e) => (sent.push(e.text), { text: e.text }))
  on('turn.complete', () => ({ text: '' }))

  const typed = (text: string) => ({ text, wait: false, origin: { kind: 'composer' } }) as const

  await $.turn.complete(answered(REPLY))
  await $.prompt.submit(typed('0'))
  expect(sent).toEqual(['0'])

  await $.turn.complete(answered(REPLY))
  await $.prompt.submit(typed(' 2 '))
  expect(sent).toEqual(['0', 'Why did it break?'])

  await $.prompt.submit(typed('2'))
  expect(sent).toEqual(['0', 'Why did it break?', '2'])
})

test('the format joins the system prompt until /tldr off', async ($, on) => {
  const store = new Map<string, unknown>()
  on('store.get', (_, e) => ({ value: store.get(e.key) }))
  on('store.set', (_, e) => (store.set(e.key, e.value), { value: undefined }))
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'You are Claude.', scope: 'shared' }] }))
  on('command.register', () => ({ value: { command: 'tldr' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  const compose = { model: 'm', promptModel: 'm', surfaces: ['terminal'], tools: [], outputStyle: null, traits: [] } as const

  const on1 = await $.prompt.compose(compose)
  expect(on1.sections.map(section => section.id)).toEqual(['intro', 'tldr:format'])
  expect(on1.sections[1]?.text.includes('full answer')).toBe(false)

  const teammate = await $.prompt.compose({ ...compose, traits: ['teammate'] })
  expect(teammate.sections.map(section => section.id)).toEqual(['intro'])

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const off = await $.command.run({
    command: 'tldr',
    args: 'off',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 100 },
  })
  expect(off.text?.startsWith('TL;DR replies off')).toBe(true)
  expect((await $.prompt.compose(compose)).sections.map(section => section.id)).toEqual(['intro'])
})
