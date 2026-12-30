import express from 'express'
import type { ErrorRequestHandler } from 'express'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { isIP } from 'node:net'
import { clientKey, defaultOrigins, inRanges, positive, rpcError, validHost } from './policy.ts'
import { purge, writable, createServer } from './tools.ts'

export function limiter(limit: number, windowMs: number) {
  const ips = new Map<string, number[]>()
  let cleanup = 0
  return (ip: string, now = Date.now()) => {
    const cutoff = now - windowMs
    if (now >= cleanup) {
      for (const [key, hits] of ips) if (hits.at(-1)! <= cutoff) ips.delete(key)
      cleanup = now + windowMs
    }
    const hits = (ips.get(ip) ?? []).filter(t => t > cutoff)
    if (hits.length >= limit) return false
    ips.set(ip, [...hits, now])
    return true
  }
}

export function appFor(dir: string, config = process.env) {
  const app = express()
  app.disable('x-powered-by')
  const read = limiter(30, 60000)
  const quote = limiter(5, 3600000)
  const assistantRead = limiter(positive(config.ASSISTANT_REQUESTS_PER_MINUTE, 120), 60000)
  const assistantQuote = limiter(positive(config.ASSISTANT_QUOTES_PER_HOUR, 20), 3600000)
  const daily = limiter(positive(config.QUOTE_DAILY_LIMIT, 100), 86400000)
  const origins = (config.MCP_ORIGINS ?? defaultOrigins).split(',')
  app.get('/healthz', (_, res) => {
    try {
      writable(dir)
      res.json({ ok: true })
    } catch {
      console.error('STORAGE_UNWRITABLE')
      res.status(503).json({ ok: false })
    }
  })
  app.use('/mcp', (req, res, next) => {
    const fail = (status: number) => res.status(status).json(rpcError(status))
    if (!validHost(req.headers.host ?? '')) return fail(403)
    let ip = req.socket.remoteAddress ?? ''
    if (config.CLOUDFLARE_MODE === 'true') {
      if (!ip || !inRanges(ip, config.TRUSTED_INGRESS_CIDRS)) return fail(403)
      ip = req.get('cf-connecting-ip') ?? ''
    }
    if (!isIP(ip)) return fail(403)
    const origin = req.get('origin')
    res.vary('Origin')
    if (origin) {
      if (!origins.includes(origin)) return fail(403)
      res.set('Access-Control-Allow-Origin', origin)
      res.set('Access-Control-Allow-Headers', 'Content-Type, Accept, MCP-Protocol-Version, MCP-Session-Id, Last-Event-ID')
      res.set('Access-Control-Expose-Headers', 'MCP-Session-Id, MCP-Protocol-Version, Retry-After')
      res.set('Access-Control-Allow-Methods', 'POST, OPTIONS')
    }
    if (req.method === 'OPTIONS') return res.sendStatus(204)
    if (req.method !== 'POST') return res.set('Allow', 'POST, OPTIONS').status(405).json(rpcError(405))
    const key = clientKey(ip)
    const assistant = inRanges(ip, config.ASSISTANT_CIDRS)
    if (!(assistant ? assistantRead : read)(key)) {
      res.set('Retry-After', '60')
      return fail(429)
    }
    if (!req.is('application/json')) return fail(415)
    res.locals.admit = () => {
      if (!(assistant ? assistantQuote : quote)(key)) return 3600
      return daily('all') ? 0 : 86400
    }
    next()
  })
  app.post('/mcp', express.json({ limit: '16kb', inflate: false }), async (req, res) => {
    const body = req.body
    if (!body || Array.isArray(body)) return res.status(400).json(rpcError(400))
    let retry = 0
    const server = createServer(dir, config, () => {
      retry = res.locals.admit()
      return !retry
    })
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    // The SDK invokes the tool only after protocol and argument validation.
    const send = transport.send.bind(transport)
    transport.send = async (message, options) => {
      if (!retry) return send(message, options)
      res.set('Retry-After', String(retry)).status(429).json(rpcError(429, body.id))
    }
    res.on('close', () => void server.close())
    await server.connect(transport)
    await transport.handleRequest(req, res, body)
  })
  const errors: ErrorRequestHandler = (err, _, res, next) => {
    const status = [400,413,415].includes(err.status) ? err.status : 500
    if (status === 500) console.error('HTTP_FAILED')
    if (res.headersSent) return res.end()
    res.status(status).json(rpcError(status))
  }
  app.use(errors)
  return app
}

if (import.meta.main) {
  const dir = process.env.DATA_DIR ?? 'var'
  const days = positive(process.env.QUOTE_RETENTION_DAYS, 90)
  const clean = () => {
    try { purge(dir, days) } catch { console.error('PURGE_FAILED') }
  }
  clean()
  setInterval(clean, 3600000).unref()
  const server = appFor(dir).listen(Number(process.env.PORT ?? 3179), process.env.HOST ?? '127.0.0.1')
  process.once('SIGTERM', () => server.close())
}
