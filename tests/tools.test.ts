import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { appFor, limiter } from '../src/server.ts'
import { costSchema, estimateCost, getCaseStudies, getServices, quoteSchema } from '../src/catalog.ts'
import { request as httpRequest } from 'node:http'
import { purge, requestQuote } from '../src/tools.ts'
import withheld from '../data/withheld.json' with { type: 'json' }

const sample = { name: 'Fixture', email: 'hello@radicalloop.com', brief: 'x'.repeat(5) }

test('services carry deliverables and live sources', () => {
  const services = getServices()
  assert.equal(services.length, 6)
  for (const service of services) {
    assert.ok(service.included.length && service.summary)
    assert.match(service.sourceUrl, /^https:\/\/www\.radicalloop\.com\/services\//)
  }
})

test('published case studies filter by text without inventing stack fields', () => {
  assert.ok(getCaseStudies().length)
  assert.deepEqual(getCaseStudies('eventsured', [getCaseStudies('eventsured')[0].sourceUrl.split('/').at(-1)!]), [])
  assert.ok(getCaseStudies().every(c => !(withheld as string[]).includes(c.sourceUrl.split('/').at(-1)!)))
  assert.equal(getCaseStudies('qONTICA')[0].stack, null)
  assert.match(getCaseStudies('eventsured')[0].stack!, /Laravel/)
  assert.deepEqual(getCaseStudies('no such study'), [])
  assert.ok(getCaseStudies().every(c => c.outcomes.length && c.sourceUrl.includes('/case-studies/')))
})

test('only sourced published prices are returned', () => {
  const published = estimateCost()
  assert.match(published.pilot.terms, /two-week AI Pilot Sprint costs \$4,900.*credit/)
  assert.match(published.builds.terms, /from \$15k\+/)
  assert.equal(published.builds.sourceUrl, 'https://www.radicalloop.com/')
  assert.equal(published.pilot.sourceUrl, published.builds.sourceUrl)
  assert.doesNotMatch(JSON.stringify(published), /ranges|status|Discuss your project/)
})

test('validation rejects whitespace, oversized fields, invalid email and extras', () => {
  for (const invalid of [{ name: ' ' }, { email: 'bad' }, { brief: 'x'.repeat(4001) }, { extra: true }]) {
    assert.equal(quoteSchema.safeParse({ ...sample, ...invalid }).success, false)
  }
  assert.equal(costSchema.safeParse({ projectType: 'unsure', timeline: 'soon', scopeNotes: 'x'.repeat(2001) }).success, false)
})

test('quote is stored once and notification contains only reference and time', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'rl-'))
  t.after(() => rm(dir, { recursive: true }))
  await assert.rejects(requestQuote({}, dir))
  assert.equal(await requestQuote(sample, dir), "Your inquiry has been saved.")
  const quote = JSON.parse(await readFile(join(dir, 'quotes.jsonl'), 'utf8'))
  const notice = JSON.parse(await readFile(join(dir, 'notifications.log'), 'utf8'))
  assert.deepEqual(quote, { ...sample, ...notice })
  assert.deepEqual(Object.keys(notice).sort(), ['id', 'receivedAt'])
  let notified = false
  await requestQuote(sample, dir, async () => { notified = true })
  assert.ok(notified)
})

test('rolling windows expire independently per IP', () => {
  const allow = limiter(2, 100)
  assert.ok(allow('a', 0) && allow('a', 99))
  assert.ok(!allow('a', 99) && allow('b', 99))
  assert.ok(allow('a', 100) && !allow('a', 101))
})

test('HTTP checks origin, body size and quote rate even with spoofed forwarding headers', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'rl-'))
  const server = appFor(dir, { QUOTE_TOOL_ENABLED: 'true' }).listen(0, '127.0.0.1')
  t.after(async () => { server.close(); await rm(dir, { recursive: true }) })
  await once(server, 'listening')
  const addr = server.address()
  assert.ok(addr && typeof addr !== 'string')
  const base = 'http://127.0.0.1:' + addr.port
  const url = base + '/mcp'
  assert.equal((await fetch(base + '/healthz')).status, 200)
  assert.equal((await fetch(url, { headers: { origin: 'https://invalid.example' } })).status, 403)
  const origin = 'http://localhost:6274'
  const preflight = await fetch(url, { method: 'OPTIONS', headers: { origin } })
  assert.equal(preflight.headers.get('access-control-allow-origin'), origin)
  const post = (body: unknown, ip = '127.0.0.1') => fetch(url, {
    method: 'POST', body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'CF-Connecting-IP': ip, 'X-Forwarded-For': ip }
  })
  assert.equal((await post({ value: 'x'.repeat(17000) })).status, 413)
  assert.equal((await post([])).status, 400)
  for (let id = 1; id <= 6; id++) {
    const response = await post({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'request_quote', arguments: sample } }, '192.0.2.' + id)
    assert.equal(response.status, id === 6 ? 429 : 200)
  }
  assert.equal((await readFile(join(dir, 'quotes.jsonl'), 'utf8')).trim().split('\n').length, 5)
})

test('retention removes expired quotes and notification references', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'rl-'))
  t.after(() => rm(dir, { recursive: true }))
  await requestQuote(sample, dir)
  purge(dir, 90)
  assert.ok((await readFile(join(dir, 'quotes.jsonl'))).length)
  purge(dir, 90, Date.now() + 91 * 86400000)
  for (const file of ['quotes.jsonl', 'notifications.log']) assert.equal(await readFile(join(dir, file), 'utf8'), '')
})

test('verified ingress separates clients, ignores forwarded host and counts only validated quotes', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'rl-'))
  const server = appFor(dir, {
    CLOUDFLARE_MODE: 'true', TRUSTED_INGRESS_CIDRS: '127.0.0.1/32',
    QUOTE_TOOL_ENABLED: 'true', QUOTE_DAILY_LIMIT: '11', ASSISTANT_CIDRS: '192.0.2.0/24'
  }).listen(0, '127.0.0.1')
  t.after(async () => { server.close(); await rm(dir, { recursive: true }) })
  await once(server, 'listening')
  const addr = server.address()
  assert.ok(addr && typeof addr !== 'string')
  const url = 'http://127.0.0.1:' + addr.port + '/mcp'
  const spoof = httpRequest(url, { headers: { Host: 'evil.example', 'X-Forwarded-Host': 'localhost', 'CF-Connecting-IP': '192.0.2.1' } })
  spoof.end()
  assert.equal((await once(spoof, 'response'))[0].statusCode, 403)
  const post = (ip: string, args = sample, type = 'application/json') => fetch(url, {
    method: 'POST', headers: { 'CF-Connecting-IP': ip, 'Content-Type': type, Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'request_quote', arguments: args } })
  })
  assert.equal((await post('invalid')).status, 403)
  assert.equal((await post('192.0.2.1', sample, 'text/plain')).status, 415)
  for (let i = 0; i < 5; i++) assert.ok((await (await post('2001:db8::1', { ...sample, email: 'bad' })).json()).result.isError)
  for (let i = 0; i < 5; i++) assert.equal((await post('2001:db8::1')).status, 200)
  const capped = await post('2001:db8::2')
  assert.equal(capped.status, 429)
  assert.equal(capped.headers.get('retry-after'), '3600')
  assert.equal((await capped.json()).error.code, -32000)
  for (let i = 0; i < 6; i++) assert.equal((await post('192.0.2.1')).status, 200)
  assert.equal((await post('198.51.100.1')).status, 429)
})
