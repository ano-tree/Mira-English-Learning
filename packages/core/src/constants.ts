export const VERSION = "0.11.1"
export const PLUGIN_ID = "english-vocab"
export const BRIDGE_NAME = "english-vocab-bridge"
export const DEFAULT_BRIDGE_PORT = 37821
export const BRIDGE_PORT_SPAN = 10
export const MAX_TEXT_LENGTH = 600
export const MAX_EVENTS = 2000

export const DEFAULT_GOAL =
  "能流畅阅读英文资料，并把英语用到自己的日常学习或工作中。"

export const STORAGE_KEYS = {
  profile: "profile",
  settings: "settings",
  events: "history/events",
} as const
