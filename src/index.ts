import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { McpAgent } from "agents/mcp";
import { createBrewLink, FellowError } from "./fellow.js";
import { formatIssues, issuesToArray, profileObjectSchema, profileShape } from "./profile.js";

const SERVER_NAME = "Fellow Aiden Brew Link";
const SERVER_VERSION = "0.1.0";

const CREATE_TOOL_DESCRIPTION = `Creates a Fellow Aiden brew profile and returns a shareable brew.link URL. Input is the full brew profile (ratio, bloom, single-serve and batch pulse settings).

The profile is validated locally against the Aiden constraints first; only if it passes is it created via Fellow's API in three steps (login → create profile → generate share link). On success the tool result is the brew.link share URL as plain text. On failure it returns a clear validation or API error so you can fix the input and retry.

Constraints enforced before any API call:
- ratio: one of 14, 14.5, 15, … 20 (0.5 steps)
- bloomRatio: one of 1, 1.5, 2, 2.5, 3
- bloomDuration: integer 1–120 (seconds)
- every temperature (bloomTemperature, ssPulseTemperatures[], batchPulseTemperatures[]): one of 50, 50.5, … 99 (0.5 steps, °C)
- ssPulsesNumber / batchPulsesNumber: integer 1–10
- ssPulsesInterval / batchPulsesInterval: integer 5–60 (seconds)
- ssPulseTemperatures length MUST equal ssPulsesNumber; batchPulseTemperatures length MUST equal batchPulsesNumber
- title: 1–50 chars from A-Z a-z 0-9 space and ! @ # $ % & * - + ? / . , : ) (`;

const VALIDATE_TOOL_DESCRIPTION = `Validate a Fellow Aiden brew profile WITHOUT creating it or calling Fellow's API (dry run). Returns {"valid": true, "profile": {...}} when the profile satisfies every Aiden constraint, or {"valid": false, "errors": [...]} listing each problem — including the array-length rules (ssPulseTemperatures length must equal ssPulsesNumber, batchPulseTemperatures length must equal batchPulsesNumber). Use this to check a profile before calling create_aiden_brew_link.`;

type ToolResult = {
	content: { type: "text"; text: string }[];
	isError?: boolean;
};

function textResult(text: string): ToolResult {
	return { content: [{ type: "text", text }] };
}

function errorResult(text: string): ToolResult {
	return { content: [{ type: "text", text }], isError: true };
}

function describeError(e: unknown): string {
	if (e instanceof FellowError) {
		const status = e.status !== null ? ` (HTTP ${e.status})` : "";
		return `Fellow API error [${e.type}]${status}: ${e.message}`;
	}
	return `Unexpected error: ${(e as Error)?.message ?? String(e)}`;
}

export class FellowAidenMCP extends McpAgent {
	server = new McpServer({
		name: SERVER_NAME,
		version: SERVER_VERSION,
	});

	async init() {
		this.server.registerTool(
			"create_aiden_brew_link",
			{
				title: "Create Fellow Aiden Brew Link",
				description: CREATE_TOOL_DESCRIPTION,
				inputSchema: profileShape,
				annotations: {
					readOnlyHint: false,
					destructiveHint: false,
					idempotentHint: false,
					openWorldHint: true,
				},
			},
			async (input) => {
				// Re-validate with the cross-field length refinements (the per-field shape
				// the SDK already checked can't express "array length === count").
				const parsed = profileObjectSchema.safeParse(input);
				if (!parsed.success) {
					return errorResult(`Profile validation failed:\n${formatIssues(parsed.error)}`);
				}
				const env = this.env as Env;
				try {
					const link = await createBrewLink(
						{ email: env.FELLOW_EMAIL, password: env.FELLOW_PASSWORD },
						parsed.data,
					);
					return textResult(link);
				} catch (e) {
					return errorResult(describeError(e));
				}
			},
		);

		this.server.registerTool(
			"validate_aiden_profile",
			{
				title: "Validate Fellow Aiden Profile",
				description: VALIDATE_TOOL_DESCRIPTION,
				inputSchema: profileShape,
				annotations: {
					readOnlyHint: true,
					destructiveHint: false,
					idempotentHint: true,
					openWorldHint: false,
				},
			},
			async (input) => {
				const parsed = profileObjectSchema.safeParse(input);
				if (!parsed.success) {
					return textResult(
						JSON.stringify({ valid: false, errors: issuesToArray(parsed.error) }, null, 2),
					);
				}
				return textResult(JSON.stringify({ valid: true, profile: parsed.data }, null, 2));
			},
		);
	}
}

// ---------------------------------------------------------------------------
// HTTP edge: CORS, bearer/URL-token auth gate, and routing around the MCP DO.
// ---------------------------------------------------------------------------

const ALLOWED_ORIGIN_RE = /^https:\/\/(?:[a-z0-9-]+\.)*claude\.ai$/i;

function hasAllowedOrigin(request: Request): boolean {
	const origin = request.headers.get("Origin");
	return origin === null || ALLOWED_ORIGIN_RE.test(origin);
}

function corsHeaders(request: Request): Record<string, string> {
	const origin = request.headers.get("Origin");
	const allowed = origin && ALLOWED_ORIGIN_RE.test(origin) ? origin : "https://claude.ai";
	return {
		"Access-Control-Allow-Origin": allowed,
		"Access-Control-Allow-Methods": "GET, POST, OPTIONS",
		"Access-Control-Allow-Headers":
			"Content-Type, Authorization, Mcp-Session-Id, Mcp-Protocol-Version",
		"Access-Control-Expose-Headers": "Mcp-Session-Id",
		"Access-Control-Max-Age": "86400",
		Vary: "Origin",
	};
}

function withCors(response: Response, request: Request): Response {
	const headers = new Headers(response.headers);
	for (const [k, v] of Object.entries(corsHeaders(request))) {
		headers.set(k, v);
	}
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers,
	});
}

function jsonResponse(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
	return new Response(JSON.stringify(body, null, 2), {
		status,
		headers: { "Content-Type": "application/json; charset=utf-8", ...extra },
	});
}

/** Hash to fixed-size values before the runtime's timing-safe comparison. */
async function safeEqual(a: string, b: string): Promise<boolean> {
	const encoder = new TextEncoder();
	const [aHash, bHash] = await Promise.all([
		crypto.subtle.digest("SHA-256", encoder.encode(a)),
		crypto.subtle.digest("SHA-256", encoder.encode(b)),
	]);
	return crypto.subtle.timingSafeEqual(aHash, bHash);
}

/**
 * Accept the shared secret either as `Authorization: Bearer <token>` (curl,
 * Claude Code, the API MCP connector) or as a `?token=`/`?key=` URL query param
 * (Claude.ai's web "Add custom connector" UI cannot send custom headers).
 */
function extractToken(request: Request, url: URL): string | null {
	const auth = request.headers.get("Authorization");
	if (auth && /^Bearer\s+/i.test(auth)) {
		return auth.replace(/^Bearer\s+/i, "").trim();
	}
	return url.searchParams.get("token") ?? url.searchParams.get("key");
}

async function isAuthorized(request: Request, url: URL, env: Env): Promise<boolean> {
	const expected = env.MCP_AUTH_TOKEN;
	if (!expected) return false; // fail closed if the secret is not configured
	const provided = extractToken(request, url);
	if (!provided) return false;
	return await safeEqual(provided, expected);
}

export default {
	async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
		if (!hasAllowedOrigin(request)) {
			return jsonResponse(
				{
					error: "forbidden_origin",
					message: "The supplied Origin is not allowed.",
				},
				403,
			);
		}

		if (request.method === "OPTIONS") {
			return new Response(null, { status: 204, headers: corsHeaders(request) });
		}

		const url = new URL(request.url);

		if (url.pathname === "/" || url.pathname === "/health") {
			return withCors(
				jsonResponse({
					name: "fellow-aiden-mcp",
					mcp_endpoint: "/mcp",
					auth: "Authorization: Bearer <MCP_AUTH_TOKEN> or ?token=<MCP_AUTH_TOKEN>",
					status: "ok",
				}),
				request,
			);
		}

		if (url.pathname === "/mcp") {
			if (!(await isAuthorized(request, url, env))) {
				return withCors(
					jsonResponse(
						{
							error: "unauthorized",
							message:
								"Missing or invalid MCP auth token. Send 'Authorization: Bearer <MCP_AUTH_TOKEN>' or append '?token=<MCP_AUTH_TOKEN>' to the URL.",
						},
						401,
						{ "WWW-Authenticate": 'Bearer realm="fellow-aiden-mcp"' },
					),
					request,
				);
			}
			const mcpResponse = await FellowAidenMCP.serve("/mcp").fetch(request, env, ctx);
			return withCors(mcpResponse, request);
		}

		return withCors(new Response("Not found", { status: 404 }), request);
	},
};
