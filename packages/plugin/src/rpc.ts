import { Rpc } from "@opencode/plugin/rpc"

const emptyInput = { type: "object", additionalProperties: false } as const

const historyItemSchema = {
  type: "object",
  properties: {
    key: { type: "string" },
    text: { type: "string" },
    type: { type: "string", enum: ["word", "phrase", "sentence"] },
    count: { type: "number" },
    lastSeenAt: { type: "string" },
    firstSeenAt: { type: "string" },
    lastAction: { type: "string", enum: ["translate", "explain", "ask"] },
    preview: { type: "string" },
    latestEventId: { type: "string" },
  },
  required: ["key", "text", "type", "count", "lastSeenAt", "firstSeenAt", "lastAction", "preview", "latestEventId"],
  additionalProperties: false,
} as const

const eventSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    text: { type: "string" },
    normalized: { type: "string" },
    type: { type: "string", enum: ["word", "phrase", "sentence"] },
    action: { type: "string", enum: ["translate", "explain", "ask"] },
    result: { type: "object", additionalProperties: true },
    context: { type: "object", additionalProperties: true },
    source: { type: "object", additionalProperties: true },
    createdAt: { type: "string" },
  },
  required: ["id", "text", "normalized", "type", "action", "result", "createdAt"],
  additionalProperties: false,
} as const

export const EnglishVocab = Rpc.define({
  id: "english-vocab",
  methods: {
    status: {
      input: emptyInput,
      output: {
        type: "object",
        properties: {
          version: { type: "string" },
          bridgeUrl: { type: "string" },
          bridgePort: { type: "number" },
          token: { type: "string" },
          eventCount: { type: "number" },
          goal: { type: "string" },
        },
        required: ["version", "bridgeUrl", "bridgePort", "token", "eventCount", "goal"],
        additionalProperties: false,
      },
    },
    historyList: {
      input: {
        type: "object",
        properties: {
          query: { type: "string" },
          type: { type: "string", enum: ["word", "phrase", "sentence"] },
          limit: { type: "number" },
        },
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          items: { type: "array", items: historyItemSchema },
          total: { type: "number" },
        },
        required: ["items", "total"],
        additionalProperties: false,
      },
    },
    historyGet: {
      input: {
        type: "object",
        properties: { id: { type: "string" } },
        required: ["id"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { event: eventSchema },
        required: ["event"],
        additionalProperties: false,
      },
      errors: {
        not_found: {
          type: "object",
          properties: { id: { type: "string" } },
          required: ["id"],
          additionalProperties: false,
        },
      },
    },
    setGoal: {
      input: {
        type: "object",
        properties: { goal: { type: "string" } },
        required: ["goal"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          goal: { type: "string" },
          updatedAt: { type: "string" },
        },
        required: ["goal", "updatedAt"],
        additionalProperties: false,
      },
    },
  },
  events: {
    historyChanged: {
      schema: {
        type: "object",
        properties: { reason: { type: "string" } },
        required: ["reason"],
        additionalProperties: false,
      },
    },
  },
})

export type EnglishVocabRpc = typeof EnglishVocab
