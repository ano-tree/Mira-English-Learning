import net from "node:net"

export interface PortProbe {
  port: number
  occupied: boolean
  legacyBridge: boolean
  serviceName?: string
  version?: string
}

async function canBind(port: number, host: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "EADDRINUSE" || error.code === "EACCES") resolve(false)
      else reject(error)
    })
    server.listen(port, host, () => {
      server.close(() => resolve(true))
    })
  })
}

export async function probePort(port: number, host = "127.0.0.1"): Promise<PortProbe> {
  try {
    const free = await canBind(port, host)
    if (free) return { port, occupied: false, legacyBridge: false }
  } catch {
    // Fall through to health probing; port is treated as occupied when binding failed unexpectedly.
  }
  const probe: PortProbe = { port, occupied: true, legacyBridge: false }
  try {
    const response = await fetch(`http://${host}:${port}/v1/health`, { signal: AbortSignal.timeout(700) })
    if (response.ok) {
      const body = (await response.json()) as { name?: unknown; version?: unknown }
      if (typeof body.name === "string") probe.serviceName = body.name
      if (typeof body.version === "string") probe.version = body.version
      if (body.name === "english-vocab-bridge") probe.legacyBridge = true
    }
  } catch {
    // Occupied by a non-HTTP process or another app.
  }
  return probe
}
