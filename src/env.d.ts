// Secret bindings (set via `wrangler secret put` in prod, or .dev.vars locally).
// `wrangler types` does not know about secrets, so we declaration-merge them into
// the generated global `Env` interface here (this file is a global script — no
// imports/exports — so the interface merges rather than shadows).
interface Env {
	// Fellow account credentials used to call the private Fellow API.
	FELLOW_EMAIL: string;
	FELLOW_PASSWORD: string;
	// Shared secret that gates the public /mcp endpoint.
	MCP_AUTH_TOKEN: string;
}
