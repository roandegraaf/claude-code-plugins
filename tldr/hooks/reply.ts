export type Reply = {
  tldr: string
  body: string
  next: readonly string[]
  isComplete: boolean
}

export const MAX_FOLLOW_UPS = 4

const FENCE = /^(```|~~~)/

const itemOf = (line: string) =>
  line
    .replace(/^([-*+]|\d+[.)])\s+/, '')
    .replace(/^["“'](.*)["”']$/, '$1')
    .trim()

export const parseReply = (text: string): Reply | null => {
  const lines = text.split('\n')
  let at = 0
  while (at < lines.length && lines[at]!.trim() === '') at++

  let tldr = ''
  let hasTldr = false
  let isComplete = true
  const opening = lines[at]?.trimStart() ?? ''
  if (opening.startsWith('<tldr>')) {
    hasTldr = true
    isComplete = false
    const collected: string[] = []
    for (let i = at; i < lines.length; i++) {
      const line = i === at ? opening.slice('<tldr>'.length) : lines[i]!
      const close = line.indexOf('</tldr>')
      if (close >= 0) {
        collected.push(line.slice(0, close))
        at = i + 1
        isComplete = true
        break
      }
      collected.push(line)
    }
    if (!isComplete) at = lines.length
    tldr = collected.join('\n').trim()
  }

  const body: string[] = []
  const next: string[] = []
  let isInFence = false
  let isInNext = false
  let hasNext = false
  for (const line of lines.slice(at)) {
    const trimmed = line.trim()
    if (isInNext) {
      if (trimmed === '</next>') isInNext = false
      else if (itemOf(trimmed)) next.push(itemOf(trimmed))
      continue
    }
    if (FENCE.test(trimmed)) isInFence = !isInFence
    if (!isInFence && !hasNext && trimmed === '<next>') {
      isInNext = true
      hasNext = true
      continue
    }
    body.push(line)
  }
  if (isInNext) isComplete = false

  if (!hasTldr && !hasNext) return null

  return {
    tldr,
    body: body.join('\n').trim(),
    next: next.slice(0, MAX_FOLLOW_UPS),
    isComplete,
  }
}

export const keyOf = (tldr: string) => {
  const normalized = tldr.replace(/\s+/g, '')
  let hash = 5381
  for (let i = 0; i < normalized.length; i++) {
    hash = ((hash << 5) + hash + normalized.charCodeAt(i)) | 0
  }

  return `t${(hash >>> 0).toString(36)}`
}

type StreamMode = 'start' | 'tldr' | 'hidden' | 'plain' | 'next'

export type StreamFilter = (delta: string) => string | null

export const createStreamFilter = (): StreamFilter => {
  let mode: StreamMode = 'start'
  let isInFence = false

  return delta => {
    if (delta === '') return mode === 'hidden' ? '' : null

    const endsWithNewline = delta.endsWith('\n')
    const lines = (endsWithNewline ? delta.slice(0, -1) : delta).split('\n')
    const kept: string[] = []
    let isChanged = false

    for (const line of lines) {
      const trimmed = line.trim()

      if (mode === 'start') {
        if (trimmed === '') {
          kept.push(line)
          continue
        }
        if (trimmed.startsWith('<tldr>')) {
          isChanged = true
          const rest = line.trimStart().slice('<tldr>'.length)
          const close = rest.indexOf('</tldr>')
          const shown = close >= 0 ? rest.slice(0, close) : rest
          if (shown.trim()) kept.push(shown)
          mode = close >= 0 ? 'hidden' : 'tldr'
          continue
        }
        mode = 'plain'
      }

      if (mode === 'tldr') {
        const close = line.indexOf('</tldr>')
        if (close < 0) {
          kept.push(line)
          continue
        }
        isChanged = true
        if (line.slice(0, close).trim()) kept.push(line.slice(0, close))
        mode = 'hidden'
        continue
      }

      if (mode === 'hidden') {
        isChanged = true
        continue
      }

      if (mode === 'next') {
        isChanged = true
        if (trimmed === '</next>') mode = 'plain'
        continue
      }

      if (FENCE.test(trimmed)) isInFence = !isInFence
      if (!isInFence && trimmed === '<next>') {
        isChanged = true
        mode = 'next'
        continue
      }
      kept.push(line)
    }

    if (!isChanged) return null
    if (kept.length === 0) return ''

    return kept.join('\n') + (endsWithNewline ? '\n' : '')
  }
}
