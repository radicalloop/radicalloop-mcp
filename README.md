# RadicalLoop MCP server

[![mcptry](https://mcptry.com/badge/com.radicalloop/radicalloop)](https://mcptry.com/servers/com.radicalloop/radicalloop)

Explore RadicalLoop’s software and AI engineering services, browse case studies, check published pricing, and request a quote.

[Source code](https://github.com/radicalloop/radicalloop-mcp) · [Registry manifest](server.json)

Connect an MCP client over Streamable HTTP at **https://mcp.radicalloop.com/mcp**. No API key is required. For Cline CLI, run

```sh
cline mcp add radicalloop https://mcp.radicalloop.com/mcp --transport streamable-http --yes
```

Start with `get_services` for deliverables and source links. Use `get_case_studies` with an optional text filter to find related work. `estimate_cost` returns published pilot and build terms. For a binding estimate, discuss the scope with the team.

Only call `request_quote` after the user explicitly approves sharing their name, email and project brief. Company, budget and timeline are optional. The hosted service saves the inquiry for up to 90 days and runs a daily purge. Avoid automatic retries. See the [privacy policy](https://www.radicalloop.com/privacy).

## Run locally

Use Node.js 24 and npm. The checked-in catalog is a snapshot of public site content.

```sh
npm ci
npm run build
npm test
npm start
```

Connect to `http://127.0.0.1:3179/mcp`. The three read-only tools work by default. To test local storage, run `QUOTE_TOOL_ENABLED=true npm start`. Use synthetic inputs only. This writes to `var/` and uses a local notifier. Keep the directory private and outside version control.

## Self-host on Cloudflare Workers

1. Install the root dependencies above, then run `cd worker && npm ci`. Use your own Cloudflare account and sign in with `npx wrangler login`.
2. Run `npx wrangler d1 create radicalloop-quotes`. Put the returned ID in place of `YOUR_D1_DATABASE_ID` in `wrangler.toml`. Run `npx wrangler d1 migrations apply radicalloop-quotes --remote` against your new database.
3. Choose your own Worker name, custom domain route, allowed browser origins and rate limit namespaces. Update the host allowlist in `src/policy.ts` at the repository root. Production account, zone and database identifiers are omitted. Wrangler selects your account at login. Use a domain in your own zone.
4. Configure Cloudflare Email Routing with a verified sender and destination. Replace `YOUR_VERIFIED_SENDER` and `YOUR_VERIFIED_RECIPIENT` throughout the Worker configuration and source. Leave trusted assistant ranges empty unless you have verified them. Review retention, privacy text, notifications and access to D1 before enabling quotes.
5. From `worker/`, run `../node_modules/.bin/tsc --noEmit` and `npx wrangler deploy` for your own Worker. Verify tool discovery at your domain’s `/mcp` path. Set `QUOTE_TOOL_ENABLED` to `"true"` only when ready to accept inquiries and redeploy your copy.

## Support and security

Contact [hello@radicalloop.com](mailto:hello@radicalloop.com) for help or private security reports. See [RadicalLoop](https://www.radicalloop.com/) for current services and prices.

[MIT License](LICENSE)
