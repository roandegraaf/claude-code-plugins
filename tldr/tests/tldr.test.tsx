import { expect, test } from 'claude-code/testing'

import { createStreamFilter, keyOf, parseReply } from '../hooks/reply'

const REPLY = `<tldr>
Run \`npm test\`: login works again.
</tldr>

The token check used the old \`jsonwebtoken\` API, so every request got a 401.

\`\`\`ts
verify(token, secret)
\`\`\`

<next>
- Run the tests
- "Why did it break?"
- Commit it
</next>`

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

test('a reply splits into TL;DR, body and follow-ups', () => {
  const reply = parseReply(REPLY)

  expect(reply?.tldr).toBe('Run `npm test`: login works again.')
  expect(reply?.body.startsWith('The token check')).toBe(true)
  expect(reply?.body.includes('verify(token, secret)')).toBe(true)
  expect(reply?.body.includes('<next>')).toBe(false)
  expect(reply?.next).toEqual(['Run the tests', 'Why did it break?', 'Commit it'])
  expect(reply?.isComplete).toBe(true)
})

test('a plain reply, or tags quoted in code, is left alone', () => {
  expect(parseReply('Done: the build passes.')).toBeNull()
  expect(parseReply('Use it like this:\n\n```\n<tldr>\nshort\n</tldr>\n<next>\n- a\n</next>\n```')).toBeNull()
  expect(parseReply('The `<tldr>` tag opens the short part.')).toBeNull()
})

test('a short reply with follow-ups only keeps its text as the body', () => {
  const reply = parseReply('Fixed.\n\n<next>\n- Run it\n</next>')

  expect(reply).toEqual({ tldr: '', body: 'Fixed.', next: ['Run it'], isComplete: true })
})

test('a reply cut off mid-TL;DR is incomplete', () => {
  const reply = parseReply('<tldr>\nRun the')

  expect(reply).toEqual({ tldr: 'Run the', body: '', next: [], isComplete: false })
})

test('the key ignores whitespace differences', () => {
  expect(keyOf('a  b\nc')).toBe(keyOf(' a b c '))
  expect(keyOf('1. Run it\n2. Commit\n')).toBe(keyOf('1. Run it\n\n2. Commit'))
  expect(keyOf('a b')).not.toBe(keyOf('a c'))
})

test('the stream shows the TL;DR and hides the rest', () => {
  const filter = createStreamFilter()

  expect(filter('<tldr>\nRun the tests.\n')).toBe('Run the tests.\n')
  expect(filter('Then commit.\n')).toBeNull()
  expect(filter('</tldr>\n\nThe long part.\n')).toBe('')
  expect(filter('<next>\n- Go\n</next>')).toBe('')
})

test('a command block inside the TL;DR stays whole in the TL;DR', () => {
  const tldr = 'Paste this into Forge > Commands:\n\n```\nphp artisan tinker --execute \'echo 1;\'\nphp artisan cache:clear\n```\n\nThen send me the output.'
  const reply = parseReply(`<tldr>\n${tldr}\n</tldr>\n\nWhy: the cache was stale.\n\n<next>\n- Here is the output\n</next>`)

  expect(reply?.tldr).toBe(tldr)
  expect(reply?.body).toBe('Why: the cache was stale.')
  expect(reply?.next).toEqual(['Here is the output'])

  const filter = createStreamFilter()
  const shown = [
    filter('<tldr>\nPaste this into Forge > Commands:\n\n```\n'),
    filter("php artisan tinker --execute 'echo 1;'\nphp artisan cache:clear\n```\n"),
    filter('\nThen send me the output.\n</tldr>\n'),
    filter('\nWhy: the cache was stale.\n'),
  ]

  expect(shown[0]).toBe('Paste this into Forge > Commands:\n\n```\n')
  expect(shown[1]).toBeNull()
  expect(shown[2]).toBe('\nThen send me the output.\n')
  expect(shown[3]).toBe('')
})

test('a plain stream passes through, minus its follow-up block', () => {
  const filter = createStreamFilter()

  expect(filter('Fixed.\n')).toBeNull()
  expect(filter('```\n<next>\n```\n')).toBeNull()
  expect(filter('<next>\n- Run it\n')).toBe('')
  expect(filter('</next>')).toBe('')
})

test('the reply folds to its TL;DR and unfolds in place', async ($, on) => {
  on('ui.render', { component: 'AssistantMessage' }, ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>{e.props.text}</Text>
  })

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...MESSAGE, surface, props: { text: REPLY, isFirstOfReply: true } })

    expect((await ui.find({ type: 'Text' }))?.text).toBe('Run `npm test`: login works again.')
    expect((await ui.find({ key: 'toggle' }))?.props.label).toBe('Full answer')

    await ui.press({ key: 'toggle' })
    expect((await ui.find({ type: 'Text' }))?.text.startsWith('The token check')).toBe(true)
    expect((await ui.find({ key: 'toggle' }))?.props.label).toBe('Show TL;DR')

    await ui.press({ key: 'toggle' })
    await ui.unmount()
  }
})

test('a plain reply draws as the engine draws it', async ($, on) => {
  on('ui.render', { component: 'AssistantMessage' }, ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>{e.props.text}</Text>
  })

  const ui = await $.ui.mount({ ...MESSAGE, surface: 'terminal', props: { text: 'Done.', isFirstOfReply: true } })

  expect((await ui.find({ type: 'Text' }))?.text).toBe('Done.')
  expect(await ui.find({ type: 'Button' })).toBeUndefined()
  await ui.unmount()
})

test('the band offers the full answer and sends a follow-up', async ($, on) => {
  const sent: string[] = []
  on('prompt.submit', (_, e) => {
    sent.push(e.text)

    return { text: e.text }
  })
  on('turn.complete', () => ({ text: '' }))
  on('ui.render', { component: 'AssistantMessage' }, ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>{e.props.text}</Text>
  })

  await $.turn.complete(answered(REPLY))

  for (const surface of SURFACES) {
    const band = await $.ui.mount({ ...BAND, surface, props: bandProps(false) })
    const message = await $.ui.mount({ ...MESSAGE, surface, props: { text: REPLY, isFirstOfReply: true } })

    expect((await band.findAll({ type: 'Button' })).map(button => button.props.hotkey)).toEqual(['0', '1', '2', '3'])

    await band.press({ key: 'full' })
    expect((await message.find({ type: 'Text' }))?.text.startsWith('The token check')).toBe(true)
    expect((await band.find({ key: 'full' }))?.props.label).toBe('TL;DR')
    await band.press({ key: 'full' })

    await message.unmount()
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

test('the stream hook rewrites only what it hides', async ($, on) => {
  on('classic.MessageDisplay', () => ({}))
  const flush = (index: number, delta: string, final = false) =>
    $.classic.MessageDisplay({ turn_id: 'turn-1', message_id: 'msg-1', index, final, delta })

  expect(await flush(0, '<tldr>\nRun it.\n')).toEqual({ displayContent: 'Run it.\n' })
  expect(await flush(1, 'Then commit.\n')).toEqual({})
  expect(await flush(2, '</tldr>\nThe long part.\n', true)).toEqual({ displayContent: '' })
  expect(await flush(0, 'A plain reply.\n', true)).toEqual({})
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
  on('ui.render', { component: 'AssistantMessage' }, ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>{e.props.text}</Text>
  })

  const typed = (text: string) => ({ text, wait: false, origin: { kind: 'composer' } }) as const

  await $.turn.complete(answered(REPLY))
  const message = await $.ui.mount({ ...MESSAGE, surface: 'terminal', props: { text: REPLY, isFirstOfReply: true } })

  const shown = await $.prompt.submit(typed('0'))
  expect(shown).toEqual({ drop: 'Full answer shown' })
  expect((await message.find({ type: 'Text' }))?.text.startsWith('The token check')).toBe(true)
  expect(await $.prompt.submit(typed(' 0 '))).toEqual({ drop: 'TL;DR shown' })
  expect(sent).toEqual([])

  await $.prompt.submit(typed('2'))
  expect(sent).toEqual(['Why did it break?'])

  await $.prompt.submit(typed('2'))
  expect(sent).toEqual(['Why did it break?', '2'])
  await message.unmount()
})

test('a reply the stream left as its TL;DR alone unfolds, by the turn it ended', async ($, on) => {
  on('turn.complete', () => ({ text: '' }))
  on('ui.render', { component: 'AssistantMessage' }, ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>{e.props.text}</Text>
  })
  const stripped = 'Run `npm test`: login works again.\n'

  await $.turn.complete(answered(REPLY))
  const band = await $.ui.mount({ ...BAND, surface: 'terminal', props: bandProps(false) })
  const message = await $.ui.mount({ ...MESSAGE, surface: 'terminal', props: { text: stripped, isFirstOfReply: true } })

  expect((await message.find({ type: 'Text' }))?.text).toBe('Run `npm test`: login works again.')
  await band.press({ key: 'full' })
  expect((await message.find({ type: 'Text' }))?.text.startsWith('The token check')).toBe(true)
  await message.press({ key: 'toggle' })
  expect((await band.find({ key: 'full' }))?.props.label).toBe('Full answer')

  await message.unmount()
  await band.unmount()
})
