export {}

declare module 'claude-code' {
  interface PluginState {
    tldr: {
      latest: readonly string[] | null
    }
  }
}
