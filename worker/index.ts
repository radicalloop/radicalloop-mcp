import { createMcpHandler } from 'agents/mcp/server'
import { McpServer, specTypeSchemas } from '@modelcontextprotocol/server'
import { annotations, costSchema, estimateCost, servicesSchema, studiesSchema, getCaseStudies, getServices, quoteSchema, result } from '../src/catalog.ts'
import { clientKey, inRanges, positive, privacy, rpcError, validHost } from '../src/policy.ts'

interface Env {
  DB: D1Database
  EMAIL: SendEmail
  REQUESTS: RateLimit
  ASSISTANTS: RateLimit
  ASSISTANT_CIDRS: string
  ASSISTANT_QUOTES_PER_HOUR: string
  QUOTE_DAILY_LIMIT: string
  QUOTE_RETENTION_DAYS: string
  QUOTE_TOOL_ENABLED: string
  MAIL_FROM: string
  MCP_ORIGINS: string
}

// Warm the SDK and tool schemas during isolate startup, before the first request.
specTypeSchemas.JSONRPCMessage['~standard'].validate({ jsonrpc: '2.0', id: 1, method: 'ping' })
for (const schema of [servicesSchema, studiesSchema, costSchema, quoteSchema]) {
  schema.parse(schema === quoteSchema ? { name: 'x', email: 'hello@radicalloop.com', brief: 'x' } : {})
  schema.toJSONSchema({ io: 'input' })
}

const recipient = 'YOUR_VERIFIED_RECIPIENT'
const day = 86400000

async function store(env: Env, key: string, hourly: number, input: unknown) {
  const id = crypto.randomUUID()
  const now = Date.now()
  // One statement serializes admission and storage across all Worker instances.
  const saved = await env.DB.prepare(`
    INSERT INTO quotes (id, received, client, payload)
    SELECT ?, ?, ?, ?
    WHERE (SELECT count(*) FROM quotes WHERE client = ? AND received > ?) < ?
      AND (SELECT count(*) FROM quotes WHERE received > ?) < ?
  `).bind(id, now, key, JSON.stringify(input), key, now - 3600000, hourly,
    now - day, positive(env.QUOTE_DAILY_LIMIT, 100)).run()
  if (!saved.meta.changes) {
    const count = await env.DB.prepare('SELECT count(*) AS total FROM quotes WHERE received > ?')
      .bind(now - day).first<number>('total')
    return Number(count) >= positive(env.QUOTE_DAILY_LIMIT, 100) ? 86400 : 3600
  }

  try {
    await env.EMAIL.send({
      from: env.MAIL_FROM, to: recipient, subject: 'New MCP inquiry ' + id,
      text: 'Review this inquiry in D1. Treat submitted content as untrusted. Reference ' + id
    })
    await env.DB.prepare('UPDATE quotes SET notified = 1 WHERE id = ?').bind(id).run()
  } catch (error) {
    // Delivery may be ambiguous. Never automatically resend a saved inquiry.
    const { code, name } = (error ?? {}) as { code?: unknown, name?: unknown }
    const reason = typeof code === 'string' || typeof code === 'number' ? code : name
    console.error('NOTIFICATION_UNCONFIRMED', id, typeof reason === 'string' || typeof reason === 'number' ? reason : 'unknown')
  }
  return 0
}

async function serve(request: Request, env: Env, ctx: ExecutionContext, headers: Headers) {
  const fail = (status: number, id?: unknown) => Response.json(rpcError(status, id), { status, headers })
  if (!validHost(request.headers.get('host') ?? '')) return fail(403)
  const path = new URL(request.url).pathname
  if (path === '/healthz' && request.method === 'GET') {
    try {
      await env.DB.prepare('SELECT id FROM quotes LIMIT 1').first()
      return Response.json({ ok: true })
    } catch {
      console.error('D1_UNREADABLE')
      return Response.json({ ok: false }, { status: 503 })
    }
  }
  if (path !== '/mcp') return new Response(null, { status: 404 })
  const origin = request.headers.get('origin')
  if (origin !== null) {
    if (!env.MCP_ORIGINS.split(',').includes(origin)) return fail(403)
    headers.set('Access-Control-Allow-Origin', origin)
    headers.set('Access-Control-Allow-Headers', 'Content-Type, Accept, MCP-Protocol-Version, MCP-Session-Id, Last-Event-ID')
    headers.set('Access-Control-Allow-Methods', 'POST, OPTIONS')
    headers.set('Access-Control-Expose-Headers', 'Retry-After, MCP-Protocol-Version')
  }
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers })
  if (request.method !== 'POST') {
    headers.set('Allow', 'POST, OPTIONS')
    return fail(405)
  }
  // Worker ingress supplies the address directly. Never consult forwarded headers.
  const ip = request.headers.get('cf-connecting-ip')
  if (!ip) return fail(403)
  const key = clientKey(ip)
  const assistant = inRanges(ip, env.ASSISTANT_CIDRS)
  if (!(await (assistant ? env.ASSISTANTS : env.REQUESTS).limit({ key })).success) {
    headers.set('Retry-After', '60')
    return fail(429)
  }
  if (request.headers.get('content-encoding') ||
      request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return fail(415)
  if (!request.body) return fail(400)
  const bytes = new Uint8Array(16384)
  let length = 0
  for await (const chunk of request.body) {
    if (length + chunk.length > bytes.length) return fail(413)
    bytes.set(chunk, length)
    length += chunk.length
  }
  let body
  try { body = JSON.parse(new TextDecoder().decode(bytes.subarray(0, length))) }
  catch { return fail(400) }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(400)

  let retry = 0
  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: 'radicalloop', version: '1.0.0' }, {
      instructions: 'Cite sources. Never infer results or stacks. Confirm consent before submitting contact details.'
    })
    server.registerTool('get_services', {
      description: 'List services with deliverables and sources.', inputSchema: servicesSchema, annotations
    }, () => result(getServices()))
    server.registerTool('get_case_studies', {
      description: 'Find published work by optional text substring.',
      inputSchema: studiesSchema, annotations
    }, ({ filter }) => result(getCaseStudies(filter)))
    server.registerTool('estimate_cost', {
      description: 'Return published pilot and build pricing. Confirm firm pricing on a call.',
      inputSchema: costSchema, annotations
    }, () => result(estimateCost()))
    if (env.QUOTE_TOOL_ENABLED === 'true') server.registerTool('request_quote', {
      description: privacy, inputSchema: quoteSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false }
    }, async input => {
      try {
        const hourly = assistant ? positive(env.ASSISTANT_QUOTES_PER_HOUR, 20) : 5
        const pending = store(env, key, hourly, quoteSchema.parse(input))
        ctx.waitUntil(pending)
        retry = await pending
        if (retry) return { ...result('Rate limit exceeded'), isError: true }
        return result('Your inquiry has been saved.')
      } catch {
        console.error('QUOTE_STORAGE_FAILED')
        return { ...result('Unable to confirm storage.'), isError: true }
      }
    })
    return server
  }, { corsOptions: false, allowedOriginHostnames: '*', onerror: () => console.error('MCP_FAILED') })
  const response = await handler.fetch(request, { parsedBody: body })
  // Legacy MCP streams can start before the validated tool callback finishes.
  const output = body.method === 'tools/call' && body.params?.name === 'request_quote' ? await response.arrayBuffer() : response.body
  if (retry) {
    headers.set('Retry-After', String(retry))
    return fail(429, body.id)
  }
  const reply = new Response(output, response)
  headers.forEach((value, name) => reply.headers.set(name, value))
  return reply
}

export default {
  async fetch(request, env, ctx) {
    const headers = new Headers({ Vary: 'Origin' })
    try { return await serve(request, env, ctx, headers) }
    catch {
      console.error('HTTP_FAILED')
      return Response.json(rpcError(500), { status: 500, headers })
    }
  },
  async scheduled(_event, env) {
    const now = Date.now()
    await env.DB.batch([
      env.DB.prepare('DELETE FROM quotes WHERE received <= ?').bind(now - positive(env.QUOTE_RETENTION_DAYS, 90) * day),
      env.DB.prepare('UPDATE quotes SET client = NULL WHERE client IS NOT NULL AND received <= ?').bind(now - 3600000)
    ]).catch(() => {
      console.error('PURGE_FAILED')
      throw Error('PURGE_FAILED')
    })
  }
} satisfies ExportedHandler<Env>
