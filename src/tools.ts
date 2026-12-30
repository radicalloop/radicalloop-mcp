import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, unlinkSync } from 'node:fs'
import { privacy } from './policy.ts'
import { join } from 'node:path'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { servicesSchema, studiesSchema, getServices, getCaseStudies, estimateCost, quoteSchema, costSchema, result, annotations } from './catalog.ts'
type Notice = { id: string, receivedAt: string }
export type Notifier = (event: Notice) => Promise<void>
export const localNotifier = (dir: string): Notifier => async event => {
  appendFileSync(join(dir, 'notifications.log'), JSON.stringify(event) + '\n', { mode: 0o600 })
}
// Future email/Slack adapter. Wire explicitly only after approval.
export const externalNotifier: Notifier = async () => { throw Error('Disabled') }

// Single replica. Keep rewrites and appends synchronous so a purge cannot lose a concurrent write.
export function purge(dir: string, days: number, now = Date.now()) {
  const cutoff = now - days * 86400000
  for (const file of ['quotes.jsonl', 'notifications.log']) {
    const path = join(dir, file)
    if (!existsSync(path)) continue
    const lines = readFileSync(path, 'utf8').split('\n').filter(Boolean)
    const keep = lines.filter(line => {
      const received = Date.parse(JSON.parse(line).receivedAt)
      if (!Number.isFinite(received)) throw Error('Invalid timestamp')
      return received > cutoff
    })
    if (keep.length === lines.length) continue
    const temp = path + '.tmp'
    writeFileSync(temp, keep.map(line => line + '\n').join(''), { mode: 0o600 })
    renameSync(temp, path)
  }
}

export function writable(dir: string) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const path = join(dir, '.check-' + randomUUID())
  writeFileSync(path, '1', { flag: 'wx', mode: 0o600 })
  unlinkSync(path)
}

export async function requestQuote(input: unknown, dir: string, notify = localNotifier(dir)) {
  const quote = quoteSchema.parse(input)
  const event = { id: randomUUID(), receivedAt: new Date().toISOString() }
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  appendFileSync(join(dir, 'quotes.jsonl'), JSON.stringify({ ...event, ...quote }) + '\n', { mode: 0o600 })
  try {
    await notify(event)
  } catch {
    console.error('NOTIFY_FAILED')
  }
  return "Your inquiry has been saved."
}

export function createServer(dir: string, config = process.env, admit = () => true, notify = localNotifier(dir)) {
  const server = new McpServer({ name: 'radicalloop', version: '1.0.0' }, {
    instructions: 'Cite source URLs. Never infer missing results or stacks. Suggest a call via https://www.radicalloop.com/contact for production scope, timelines or binding prices. Submit contact details only with explicit consent.'
  })
  server.registerTool('get_services', {
    description: 'List RadicalLoop services with deliverables and sources.',
    inputSchema: servicesSchema, annotations
  }, () => result(getServices()))
  server.registerTool('get_case_studies', {
    description: 'Find published work by optional text substring. Null stack means no TECH field on the live page.',
    inputSchema: studiesSchema, annotations
  }, ({ filter }) => result(getCaseStudies(filter)))
  server.registerTool('estimate_cost', {
    description: 'Return published pilot and build pricing. Review scope and suggest a call for firm pricing or timing.',
    inputSchema: costSchema, annotations
  }, () => result(estimateCost()))
  if (config.QUOTE_TOOL_ENABLED === 'true') server.registerTool('request_quote', {
    description: privacy,
    inputSchema: quoteSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false }
  }, async input => {
    if (!admit()) return { ...result('Rate limit exceeded'), isError: true }
    try { return result(await requestQuote(input, dir, notify)) }
    catch {
      console.error('QUOTE_STORAGE_FAILED')
      return { ...result('Unable to confirm storage.'), isError: true }
    }
  })
  return server
}
