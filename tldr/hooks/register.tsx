import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import { FORMAT } from './format'
import { createStreamFilter, parseReply } from './reply'
import type { StreamFilter } from './reply'

const OFF = 'isOff'
const SKIPPED_TRAITS = new Set(['bare', 'teammate', 'print', 'sdk-preset'])

const latest = atom({ plugin: 'tldr', key: 'latest' } as const, null)

export const register: Register = on => {
  const streams = new Map<string, StreamFilter>()

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'tldr',
      description: 'Turn TL;DR replies on or off: /tldr, /tldr on, /tldr off',
    })

    return next(e)
  })

  on('command.run', { command: 'tldr' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()
    const wasOff = (await $.store.get(OFF)) === true
    const isOff = arg === 'off' ? true : arg === 'on' ? false : !wasOff
    await $.store.set(OFF, isOff)

    return {
      text: isOff
        ? 'TL;DR replies off: Claude answers in full from the next message.'
        : 'TL;DR replies on: Claude answers short. Send 1-4 for a follow-up.',
    }
  })

  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    const isSkipped = e.traits.some(trait => SKIPPED_TRAITS.has(trait))
    if (isSkipped || (await $.store.get(OFF)) === true) return composed

    return {
      sections: [...composed.sections, { id: 'tldr:format', text: FORMAT, scope: 'session' }],
    }
  })

  on('classic.MessageDisplay', async ($, e, next) => {
    const shown = await next(e)
    const filter = streams.get(e.message_id) ?? createStreamFilter()
    streams.set(e.message_id, filter)
    const displayContent = filter(shown.displayContent ?? e.delta)
    if (e.final) streams.delete(e.message_id)

    return displayContent === null ? shown : { ...shown, displayContent }
  })

  on('prompt.submit', async ($, e, next) => {
    const items = await read($, latest)
    const choice = e.origin.kind === 'composer' && /^[1-4]$/.test(e.text.trim()) ? Number(e.text.trim()) : null
    await update($, latest, () => null)
    const followUp = items && choice ? items[choice - 1] : undefined

    return next(followUp ? { ...e, text: followUp } : e)
  })

  on('session.end', async ($, e, next) => {
    await update($, latest, () => null)

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (e.agentId !== undefined || e.reason !== 'answer') return done

    const items = parseReply(e.answer)?.next ?? []
    await update($, latest, () => (items.length > 0 ? items : null))

    return done
  })

  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    if (e.props.isSummary) return next(e)
    const reply = parseReply(e.props.text)

    return next(reply ? { ...e, props: { ...e.props, text: reply.body } } : e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey || e.props.isWorking) return next(e)
    const items = await read($, latest)
    if (!items) return next(e)

    const { Box, Button } = $.ui.resolve(e)

    return (
      <Box flexDirection="column">
        {items.map((item, i) => (
          <Button
            key={`next-${i}`}
            plain
            hotkey={String(i + 1)}
            label={item}
            onPress={async () => {
              await update($, latest, () => null)
              return $.prompt.submit({ text: item, asUser: true })
            }}
          />
        ))}
      </Box>
    )
  })
}
