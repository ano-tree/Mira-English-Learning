import { timingSafeEqual } from "node:crypto"
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import { BRIDGE_NAME, BRIDGE_PORT_SPAN, DEFAULT_BRIDGE_PORT, VERSION } from "./constants.ts"
import { ServiceError, type VocabService } from "./service.ts"
import type { ActionInput, AskInput } from "./types.ts"

export type BridgeObservedEvent =
  | { type: "auth_failed"; at: string; route: string }
  | { type: "request"; at: string; route: string }
  | { type: "heartbeat"; at: string; route: string; version?: string }

export interface BridgeOptions {
  service: VocabService
  token: string
  port?: number
  host?: string
  version?: string
  logger?: (level: "debug" | "info" | "warn" | "error", message: string, data?: Record<string, unknown>) => void
  onEvent?: (event: BridgeObservedEvent) => void
}

export interface BridgeHandle {
  server: Server
  port: number
  url: string
  close: () => Promise<void>
}

const MAX_BODY_BYTES = 200_000
const EXTENSION_ORIGIN = /^(chrome-extension|edge-extension|moz-extension):\/\/[a-z0-9-]+$/i

function allowedOrigin(origin: string | undefined): boolean {
  return !origin || EXTENSION_ORIGIN.test(origin)
}

function corsHeaders(origin: string | undefined): Record<string, string> {
  if (!origin) return {}
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "600",
    Vary: "Origin",
  }
}

function sendJson(res: ServerResponse, status: number, payload: unknown, headers: Record<string, string>): void {
  if (res.writableEnded) return
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body),
    ...headers,
  })
  res.end(body)
}

function authorized(req: IncomingMessage, token: string): boolean {
  const header = req.headers.authorization
  if (typeof header !== "string" || !header.startsWith("Bearer ")) return false
  const given = Buffer.from(header.slice(7), "utf8")
  const expected = Buffer.from(token, "utf8")
  if (given.length !== expected.length) return false
  return timingSafeEqual(given, expected)
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > MAX_BODY_BYTES) throw new ServiceError("BODY_TOO_LARGE", "Request body is too large.", 413)
    chunks.push(buffer)
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim()
  if (!raw) return {}
  try {
    const value = JSON.parse(raw)
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new ServiceError("INVALID_JSON", "Request body must be a JSON object.")
    }
    return value as Record<string, unknown>
  } catch (error) {
    if (error instanceof ServiceError) throw error
    throw new ServiceError("INVALID_JSON", "Request body must be valid JSON.")
  }
}

function candidatePorts(preferred: number): number[] {
  if (preferred === 0) return [0]
  if (preferred >= DEFAULT_BRIDGE_PORT && preferred < DEFAULT_BRIDGE_PORT + BRIDGE_PORT_SPAN) {
    const all = Array.from({ length: BRIDGE_PORT_SPAN }, (_, index) => DEFAULT_BRIDGE_PORT + index)
    return [preferred, ...all.filter((port) => port !== preferred)]
  }
  return Array.from({ length: BRIDGE_PORT_SPAN }, (_, index) => preferred + index)
}

export async function startBridge(options: BridgeOptions): Promise<BridgeHandle> {
  const host = options.host ?? "127.0.0.1"
  const token = options.token
  const version = options.version ?? VERSION
  const log = options.logger ?? (() => undefined)
  const service = options.service
  let boundPort = 0

  function emitObserved(event: BridgeObservedEvent): void {
    try {
      options.onEvent?.(event)
    } catch {
      // Observation callbacks must never affect bridge responses.
    }
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined
    if (!allowedOrigin(origin)) {
      sendJson(res, 403, { error: { code: "FORBIDDEN_ORIGIN", message: "Origin not allowed." } }, {})
      return
    }
    const cors = corsHeaders(origin)
    const url = new URL(req.url ?? "/", `http://${host}`)
    const method = (req.method ?? "GET").toUpperCase()

    if (method === "OPTIONS") {
      if (origin && !allowedOrigin(origin)) {
        sendJson(res, 403, { error: { code: "FORBIDDEN_ORIGIN", message: "Origin not allowed." } }, {})
        return
      }
      res.writeHead(204, cors)
      res.end()
      return
    }

    if (url.pathname === "/v1/health") {
      if (method !== "GET") {
        sendJson(res, 405, { error: { code: "METHOD_NOT_ALLOWED", message: "Use GET." } }, cors)
        return
      }
      sendJson(res, 200, { ok: true, name: BRIDGE_NAME, version, port: boundPort }, cors)
      return
    }

    if (!url.pathname.startsWith("/v1/")) {
      sendJson(res, 404, { error: { code: "NOT_FOUND", message: "Unknown bridge route." } }, cors)
      return
    }

    if (!authorized(req, token)) {
      emitObserved({ type: "auth_failed", at: new Date().toISOString(), route: url.pathname })
      res.setHeader("WWW-Authenticate", "Bearer")
      sendJson(res, 401, { error: { code: "UNAUTHORIZED", message: "Invalid or missing bridge token." } }, cors)
      return
    }

    try {
      if (url.pathname === "/v1/heartbeat") {
        if (method !== "POST") {
          sendJson(res, 405, { error: { code: "METHOD_NOT_ALLOWED", message: "Use POST." } }, cors)
          return
        }
        const body = await readJson(req)
        const rawVersion = typeof body.version === "string" ? body.version.trim().slice(0, 64) : ""
        const at = new Date().toISOString()
        emitObserved({
          type: "heartbeat",
          at,
          route: url.pathname,
          ...(rawVersion ? { version: rawVersion } : {}),
        })
        sendJson(res, 200, { ok: true, serverTime: at }, cors)
        return
      }

      emitObserved({ type: "request", at: new Date().toISOString(), route: url.pathname })

      if (url.pathname === "/v1/status" && method === "GET") {
        const status = await service.status()
        sendJson(res, 200, { ok: true, ...status, bridgeUrl: `http://${host}:${boundPort}` }, cors)
        return
      }

      if (url.pathname === "/v1/profile" && method === "GET") {
        sendJson(res, 200, { profile: await service.getProfile() }, cors)
        return
      }

      if (url.pathname === "/v1/profile" && method === "PUT") {
        const body = await readJson(req)
        sendJson(res, 200, { profile: await service.setGoal(body.goal) }, cors)
        return
      }

      if (url.pathname === "/v1/translate" && method === "POST") {
        const body = (await readJson(req)) as unknown as ActionInput
        sendJson(res, 200, { ok: true, ...(await service.translate(body)) }, cors)
        return
      }

      if (url.pathname === "/v1/explain" && method === "POST") {
        const body = (await readJson(req)) as unknown as ActionInput
        sendJson(res, 200, { ok: true, ...(await service.explain(body)) }, cors)
        return
      }

      if (url.pathname === "/v1/ask" && method === "POST") {
        const body = (await readJson(req)) as unknown as AskInput
        sendJson(res, 200, { ok: true, ...(await service.ask(body)) }, cors)
        return
      }

      if (url.pathname === "/v1/history" && method === "GET") {
        const type = url.searchParams.get("type") ?? undefined
        const query = url.searchParams.get("query") ?? undefined
        const rawLimit = url.searchParams.get("limit")
        const limit = rawLimit ? Number(rawLimit) : undefined
        const result = await service.historyList({ query, type, limit: Number.isFinite(limit) ? limit : undefined })
        sendJson(res, 200, { ok: true, ...result }, cors)
        return
      }

      if (url.pathname.startsWith("/v1/history/") && method === "GET") {
        const id = decodeURIComponent(url.pathname.slice("/v1/history/".length))
        const event = await service.historyGet(id)
        if (!event) {
          sendJson(res, 404, { error: { code: "NOT_FOUND", message: "History item not found." } }, cors)
          return
        }
        sendJson(res, 200, { ok: true, event }, cors)
        return
      }

      sendJson(res, 404, { error: { code: "NOT_FOUND", message: "Unknown bridge route." } }, cors)
    } catch (error) {
      if (error instanceof ServiceError) {
        sendJson(res, error.status, { error: { code: error.code, message: error.message } }, cors)
        return
      }
      log("error", "bridge request failed", {
        route: url.pathname,
        error: error instanceof Error ? error.message : String(error),
      })
      sendJson(res, 500, { error: { code: "INTERNAL", message: "Unexpected bridge error. Check the OpenCode log." } }, cors)
    }
  }

  const ports = candidatePorts(options.port ?? DEFAULT_BRIDGE_PORT)
  let lastError: unknown

  for (const port of ports) {
    let server: Server | undefined
    try {
      server = createServer((req, res) => {
        void handle(req, res).catch((error) => {
          log("error", "unhandled bridge error", { error: error instanceof Error ? error.message : String(error) })
          if (!res.headersSent) res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" })
          if (!res.writableEnded) res.end(JSON.stringify({ error: { code: "INTERNAL", message: "Unexpected bridge error." } }))
        })
      })
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error) => {
          server?.off("listening", onListening)
          reject(error)
        }
        const onListening = () => {
          server?.off("error", onError)
          resolve()
        }
        server?.once("error", onError)
        server?.once("listening", onListening)
        server?.listen(port, host)
      })
      const address = server.address()
      boundPort = typeof address === "object" && address ? address.port : port
      const active = server
      log("info", "bridge listening", { host, port: boundPort })
      return {
        server: active,
        port: boundPort,
        url: `http://${host}:${boundPort}`,
        close: () =>
          new Promise<void>((resolve) => {
            active.close(() => resolve())
            active.closeIdleConnections?.()
          }),
      }
    } catch (error) {
      lastError = error
      if (server) {
        try {
          server.close()
        } catch {
          // ignore
        }
      }
      const code = (error as NodeJS.ErrnoException | undefined)?.code
      if (code !== "EADDRINUSE" && code !== "EACCES") break
    }
  }

  throw new Error(
    `Could not start the vocabulary bridge on ${host}:${ports.join(",")}: ${
      lastError instanceof Error ? lastError.message : String(lastError)
    }`,
  )
}
