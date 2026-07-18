# Fellow Aiden MCP repository guidance

This repository hosts a remote Model Context Protocol server on Cloudflare Workers. It validates Fellow Aiden brew profiles and can create a profile through Fellow's private API, returning a shareable `brew.link` URL.

## Commands

```powershell
npm run dev          # local Worker at http://127.0.0.1:8787; reads .dev.vars
npm run type-check   # TypeScript validation with no output
npm run cf-typegen   # regenerate worker-configuration.d.ts after binding changes
npx wrangler deploy --dry-run  # bundle/config validation without deployment
npm run deploy       # production deployment; run only when explicitly requested
```

There is no unit-test suite. Use `test-tool.ps1` for a complete Streamable HTTP handshake, tool discovery, and one tool call. Prefer `-ValidateOnly`; it calls only `validate_aiden_profile` and never contacts Fellow. The script reads `MCP_AUTH_TOKEN` in-process from the process environment or a gitignored `.dev.vars` file. It must never accept or expand a real token as a command-line argument.

## Architecture

- `src/index.ts` defines `FellowAidenMCP extends McpAgent`, registers both tools, and provides the HTTP edge for `/mcp` and `/health`. `MCP_OBJECT` in `wrangler.jsonc` is the Durable Object binding expected by the `agents` package; its SQLite migration is load-bearing.
- `src/fellow.ts` implements the four-call flow: login, get the first real device, create a profile, then share it. The Fellow base URL and mobile-app `User-Agent` are required. Authenticated requests retry once after a `401` by logging in again.
- `src/profile.ts` contains the per-field Zod shape used by MCP tool schemas and the object schema with cross-field pulse-count refinements.
- `test-tool.ps1` exercises initialize, initialized notification, tool listing, and a selected tool call against local or deployed endpoints.

## MCP and tool authority

- `validate_aiden_profile` is local, read-only, idempotent, and makes no Fellow API request. It is safe for automatic client approval.
- `create_aiden_brew_link` creates a remote Fellow profile and share link. Treat it as an external write: clients must prompt before calling it. It must never be used for unattended validation.
- Keep tool annotations aligned with those behaviors. Annotations aid client policy but do not replace server authentication or user approval.

## Authentication and browser-origin contract

`/mcp` fails closed unless `MCP_AUTH_TOKEN` is configured. It accepts either `Authorization: Bearer <token>` for native clients such as Codex and curl, or `?token=`/`?key=` for the existing Claude.ai browser connector, which cannot supply a custom bearer header. Do not remove the query-token path or put a token in tracked files, Codex TOML, logs, or evidence.

Browser CORS remains restricted to `claude.ai` origins; native MCP clients do not depend on a browser origin. Do not mechanically replace that allowlist with `Codex.ai`. Reject other supplied origins, while allowing requests with no `Origin` header.

For a local Codex connector, use a dedicated client environment variable such as `FELLOW_AIDEN_MCP_AUTH_TOKEN` as the source for the bearer value. The Worker binding remains named `MCP_AUTH_TOKEN`.

## Validation invariants

The upstream `fellow-aiden` Python package does not enforce these rules, but this server must:

- `ssPulseTemperatures.length === ssPulsesNumber`
- `batchPulseTemperatures.length === batchPulsesNumber`

Keep both `.refine()` checks and re-run `profileObjectSchema.safeParse(input)` in both tool handlers because the per-field MCP input shape cannot express the cross-field rules. Ratio and temperature sets use exact membership; their values are multiples of `0.5` and exactly representable in IEEE-754.

## Secrets and deployment discipline

`FELLOW_EMAIL`, `FELLOW_PASSWORD`, and `MCP_AUTH_TOKEN` are Worker secrets in production and values in gitignored `.dev.vars` locally. `src/env.d.ts` declaration-merges them into the generated global `Env` type. On Windows, enter Wrangler secrets interactively; a PowerShell pipe can prepend a UTF-8 BOM. Do not use Wrangler `--var`, curl headers, URL query strings, or PowerShell command arguments to inject real local secrets: process arguments and terminal transcripts may retain them.

Never print credentials or tokens. Do not deploy, change Cloudflare resources, rotate secrets, call the profile-creation tool, or control a real brewer unless the user explicitly requests that action. After code/config changes, run the type check, Wrangler type check, dry-run bundle, and the local validation-only MCP test. Regenerate and commit `worker-configuration.d.ts` only when the Wrangler binding model changes.
