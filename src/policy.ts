import ipaddr from 'ipaddr.js'

export function positive(value: string | undefined, fallback: number) {
  const n = Number(value ?? fallback)
  if (!Number.isSafeInteger(n) || n < 1) throw Error('Invalid positive integer setting')
  return n
}

export function inRanges(ip: string, ranges = '') {
  const address = ipaddr.process(ip)
  return ranges.split(',').filter(Boolean).some(range => {
    const cidr = ipaddr.parseCIDR(range.trim())
    return address.kind() === cidr[0].kind() && address.match(cidr)
  })
}

export function clientKey(ip: string) {
  const address = ipaddr.process(ip)
  return address.kind() === 'ipv6'
    ? 'v6:' + address.toByteArray().slice(0, 8).join('.')
    : address.toString()
}

export const validHost = (host: string) =>
  /^(localhost|127\.0\.0\.1|\[::1\]|mcp\.radicalloop\.com)(:\d{1,5})?$/i.test(host)

export const defaultOrigins = 'http://localhost:6274,http://127.0.0.1:6274,https://www.radicalloop.com'
export const privacy = 'Save one inquiry only after explicit user approval. Inquiries are purged daily after 90 days. No automatic reply, price or deadline. Do not retry automatically. Privacy policy at https://www.radicalloop.com/privacy'

export function rpcError(status: number, id: unknown = null) {
  const messages: Record<number, string> = {
    400: 'Invalid request', 403: 'Forbidden', 405: 'Method not allowed',
    413: 'Payload too large', 415: 'Unsupported media type', 429: 'Rate limit exceeded'
  }
  return { jsonrpc: '2.0', id, error: {
    code: status === 400 ? -32600 : status >= 500 ? -32603 : -32000,
    message: messages[status] ?? 'Internal error'
  } }
}
