export type StoredReply = {
  tldr: string
  body: string
}

export type Latest = {
  key: string | null
  items: readonly string[]
}

declare module 'claude-code' {
  interface PluginState {
    tldr: {
      expanded: StateFamily<boolean>
      replies: StateFamily<StoredReply | null>
      latest: Latest | null
    }
  }
}
