# CLAUDE.md

Guidance for Claude Code when working in this repo.

## Commands

```powershell
npm run dev          # wrangler dev — local server on http://127.0.0.1:8787 (reads .dev.vars)
npm run deploy       # wrangler deploy — push to prod
npm run type-check   # tsc --noEmit
npm run cf-typegen   # regenerate worker-configuration.d.ts after wrangler.jsonc binding changes
```

No unit-test suite. Verify with `test-tool.ps1` (full MCP handshake → tool call) against local or prod; `-ValidateOnly` skips the Fellow API call. Windows curl: append `--ssl-no-revoke` if SChannel revocation checks fail.

## Architecture

A remote MCP server (Cloudflare `agents` `McpAgent`, Streamable HTTP) exposing two tools that wrap Fellow's private brew API.

- **[src/index.ts](src/index.ts)** — `FellowAidenMCP extends McpAgent` registers both tools in `init()`. The default `fetch` handler wraps `FellowAidenMCP.serve("/mcp")` with CORS (locked to `claude.ai`), a bearer/URL-token auth gate, and a `/health` route. The DO class is bound as `MCP_OBJECT` in [wrangler.jsonc](wrangler.jsonc) (the binding name `agents` expects) with a `new_sqlite_classes` migration.
- **[src/fellow.ts](src/fellow.ts)** — `createBrewLink()` runs the 4-call flow: `POST /auth/login` (→ `accessToken`) → `GET /devices?dataType=real` (→ `[0].id`) → `POST /devices/{id}/profiles` (→ `id`) → `POST /devices/{id}/profiles/{pid}/share` (→ `link`). Base URL and the `User-Agent: Fellow/5 CFNetwork/1568.300.101 Darwin/24.2.0` header are mandatory. `authedJson` re-logs in once on `401` and retries. Errors throw `FellowError` carrying the upstream body (truncated).
- **[src/profile.ts](src/profile.ts)** — `profileShape` (the per-field zod, used as the tool `inputSchema` so the JSON Schema documents every range to the model) and `profileObjectSchema` (the shape wrapped with two `.refine()`s for the cross-field length rules). Number enums (ratio/temperatures) are `.refine(set.has)` — exact because all values are multiples of 0.5. Tool handlers re-run `profileObjectSchema.safeParse(input)` to enforce the refinements the per-field shape can't express.

## Auth (load-bearing)

`/mcp` requires `MCP_AUTH_TOKEN` via **either** `Authorization: Bearer <token>` **or** `?token=`/`?key=` query param — because Claude.ai's web connector UI cannot send custom headers (OAuth-only), while curl/Claude Code/API use the header. Fails closed if `MCP_AUTH_TOKEN` is unset. Compare is constant-time-ish (`safeEqual`). Don't remove the query-param path — it's the only thing that makes the Claude.ai web connector work.

## Validation rule the Python lib lacks

The upstream `fellow-aiden` package does **not** check that `*PulseTemperatures.length === *PulsesNumber`; this server does (the two `.refine()`s). Keep them.

## Secrets

`FELLOW_EMAIL`, `FELLOW_PASSWORD`, `MCP_AUTH_TOKEN` — Worker secrets (`wrangler secret put`), or `.dev.vars` locally (gitignored). Declared for TS in [src/env.d.ts](src/env.d.ts) (merged into the global `Env`). On Windows, set them via interactive paste, not a PowerShell pipe (pipes add a UTF-8 BOM that corrupts the secret).
