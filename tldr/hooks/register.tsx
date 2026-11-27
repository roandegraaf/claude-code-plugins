import { atom, memberOf, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { Latest, StoredReply } from '../types'
import { FORMAT } from './format'
import { createStreamFilter, keyOf, parseReply } from './reply'
import type { StreamFilter } from './reply'

const OFF = 'isOff'
const SKIPPED_TRAITS = new Set(['bare', 'teammate', 'print', 'sdk-preset'])

const latest = atom({ plugin: 'tldr', key: 'latest' } as const, null)
const expanded = atom({ plugin: 'tldr', key: 'expanded' } as const, false)
const replies = atom({ plugin: 'tldr', key: 'replies' } as const, null)

const toggle = (value: boolean) => !value
const byKey = (key: string) => ({ requestId: key })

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
        : 'TL;DR replies on: each reply opens as a TL;DR. Send 0 for the full answer, 1-4 for a follow-up.',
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
    const last = await read($, latest)
    const choice = e.origin.kind === 'composer' && /^[0-4]$/.test(e.text.trim()) ? Number(e.text.trim()) : null

    if (last && choice === 0 && last.key) {
      const isExpanded = await update($, memberOf(expanded, byKey(last.key)), toggle)
      return { drop: isExpanded ? 'Full answer shown' : 'TL;DR shown' }
    }

    await update($, latest, () => null)
    const followUp = last && choice ? last.items[choice - 1] : undefined

    return next(followUp ? { ...e, text: followUp } : e)
  })

  on('session.end', async ($, e, next) => {
    await update($, latest, () => null)

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (e.agentId !== undefined || e.reason !== 'answer') return done

    const reply = parseReply(e.answer)
    const key = keyOf(reply?.tldr ?? '')
    const hasFullAnswer = Boolean(reply?.tldr && reply.body)
    if (reply && hasFullAnswer) {
      const stored: StoredReply = { tldr: reply.tldr, body: reply.body }
      await update($, memberOf(replies, byKey(key)), () => stored)
    }
    const value: Latest | null =
      reply && (hasFullAnswer || reply.next.length > 0)
        ? { key: hasFullAnswer ? key : null, items: reply.next }
        : null
    await update($, latest, () => value)

    return done
  })

  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    if (e.props.isSummary) return next(e)
    const parsed = parseReply(e.props.text)
    const key = keyOf(parsed ? parsed.tldr : e.props.text)
    const stored = await read($, memberOf(replies, byKey(key)))

    if (parsed && (!parsed.tldr || !parsed.body)) {
      return next({ ...e, props: { ...e.props, text: parsed.tldr || parsed.body } })
    }

    const reply = parsed ?? (stored && { ...stored, isComplete: true })
    if (!reply) return next(e)

    const member = byKey(key)
    const isExpanded = await read($, memberOf(expanded, member))
    const row = await next({
      ...e,
      props: { ...e.props, text: isExpanded ? reply.body : reply.tldr },
    })
    if (!reply.isComplete) return row

    const { Box, Button } = $.ui.resolve(e)

    return (
      <Box flexDirection="column">
        {row}
        <Box paddingLeft={2}>
          <Button
            key="toggle"
            plain
            dimColor
            label={isExpanded ? 'Show TL;DR' : 'Full answer'}
            onPress={() => update($, memberOf(expanded, member), toggle)}
          />
        </Box>
      </Box>
    )
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey || e.props.isWorking) return next(e)
    const last = await read($, latest)
    if (!last) return next(e)

    const { Box, Button } = $.ui.resolve(e)
    const member = last.key ? byKey(last.key) : null
    const isExpanded = member ? await read($, memberOf(expanded, member)) : false
    const full = member
      ? [
          <Button
            key="full"
            plain
            hotkey="0"
            label={isExpanded ? 'TL;DR' : 'Full answer'}
            onPress={() => update($, memberOf(expanded, member), toggle)}
          />,
        ]
      : []
    const followUps = last.items.map((item, i) => (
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
    ))

    return (
      <Box flexDirection="column">
        {[...full, ...followUps]}
      </Box>
    )
  })
}
