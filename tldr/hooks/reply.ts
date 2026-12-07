export type Reply = {
  body: string
  next: readonly string[]
}

export const MAX_FOLLOW_UPS = 4

const FENCE = /^(```|~~~)/
const OLD_TAGS = /<\/?tldr>/g

const itemOf = (line: string) =>
  line
    .replace(/^([-*+]|\d+[.)])\s+/, '')
    .replace(/^["“'](.*)["”']$/, '$1')
    .trim()

export const parseReply = (text: string): Reply | null => {
  const body: string[] = []
  const next: string[] = []
  let isInFence = false
  let isInNext = false
  let hasNext = false
  let hasOldTags = false
  for (const line of text.split('\n')) {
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
    if (!isInFence && (trimmed.startsWith('<tldr>') || trimmed.endsWith('</tldr>'))) {
      hasOldTags = true
      const rest = line.replace(OLD_TAGS, '')
      if (rest.trim()) body.push(rest)
      continue
    }
    body.push(line)
  }

  if (!hasNext && !hasOldTags) return null

  return { body: body.join('\n').trim(), next: next.slice(0, MAX_FOLLOW_UPS) }
}

export type StreamFilter = (delta: string) => string | null

export const createStreamFilter = (): StreamFilter => {
  let isInNext = false
  let isInFence = false

  return delta => {
    if (delta === '') return isInNext ? '' : null

    const endsWithNewline = delta.endsWith('\n')
    const lines = (endsWithNewline ? delta.slice(0, -1) : delta).split('\n')
    const kept: string[] = []
    let isChanged = false

    for (const line of lines) {
      const trimmed = line.trim()
      if (isInNext) {
        isChanged = true
        if (trimmed === '</next>') isInNext = false
        continue
      }
      if (FENCE.test(trimmed)) isInFence = !isInFence
      if (!isInFence && trimmed === '<next>') {
        isChanged = true
        isInNext = true
        continue
      }
      kept.push(line)
    }

    if (!isChanged) return null
    if (kept.length === 0) return ''

    return kept.join('\n') + (endsWithNewline ? '\n' : '')
  }
}
