/**
 * Minimal client for Fellow's private API, ported from fellow_aiden/__init__.py.
 * The full flow to produce a brew.link URL is four sequential calls:
 *   1. POST /auth/login                                  → accessToken
 *   2. GET  /devices?dataType=real                       → [0].id  (brewerId)
 *   3. POST /devices/{brewerId}/profiles                 → id      (profileId)
 *   4. POST /devices/{brewerId}/profiles/{profileId}/share → link  (brew.link URL)
 * Any call returning HTTP 401 triggers a single re-login + retry.
 */

const BASE_URL = "https://l8qtmnc692.execute-api.us-west-2.amazonaws.com/v1";
const USER_AGENT = "Fellow/5 CFNetwork/1568.300.101 Darwin/24.2.0";

export class FellowError extends Error {
	readonly type: string;
	readonly status: number | null;
	constructor(type: string, message: string, status: number | null = null) {
		super(message);
		this.name = "FellowError";
		this.type = type;
		this.status = status;
	}
}

export interface FellowCredentials {
	email: string;
	password: string;
}

function truncate(s: string, max = 600): string {
	if (s.length <= max) return s;
	return `${s.slice(0, max)}… (${s.length} bytes total)`;
}

interface JsonResult {
	status: number;
	ok: boolean;
	data: any;
	raw: string;
}

class FellowClient {
	private accessToken: string | null = null;

	constructor(private readonly creds: FellowCredentials) {}

	private headers(hasBody: boolean): Record<string, string> {
		const h: Record<string, string> = { "User-Agent": USER_AGENT };
		if (hasBody) h["Content-Type"] = "application/json";
		if (this.accessToken) h["Authorization"] = `Bearer ${this.accessToken}`;
		return h;
	}

	private send(method: string, path: string, body?: unknown): Promise<Response> {
		const hasBody = body !== undefined;
		return fetch(`${BASE_URL}${path}`, {
			method,
			headers: this.headers(hasBody),
			body: hasBody ? JSON.stringify(body) : undefined,
		});
	}

	private static async parse(res: Response): Promise<JsonResult> {
		const raw = await res.text();
		let data: any = null;
		if (raw) {
			try {
				data = JSON.parse(raw);
			} catch {
				data = null;
			}
		}
		return { status: res.status, ok: res.ok, data, raw };
	}

	async login(): Promise<void> {
		const res = await this.send("POST", "/auth/login", {
			email: this.creds.email,
			password: this.creds.password,
		});
		const { ok, status, data, raw } = await FellowClient.parse(res);
		const token = data?.accessToken;
		if (!token) {
			throw new FellowError(
				"auth_failed",
				ok
					? `Login response had no accessToken — check FELLOW_EMAIL / FELLOW_PASSWORD. Body: ${truncate(raw)}`
					: `Login failed (HTTP ${status}) — check FELLOW_EMAIL / FELLOW_PASSWORD. Body: ${truncate(raw)}`,
				status,
			);
		}
		this.accessToken = token;
	}

	/** Authenticated request with a single 401 re-login + retry (per the Fellow API spec). */
	private async authedJson(method: string, path: string, body?: unknown): Promise<JsonResult> {
		if (!this.accessToken) await this.login();
		let res = await this.send(method, path, body);
		if (res.status === 401) {
			await this.login();
			res = await this.send(method, path, body);
		}
		return FellowClient.parse(res);
	}

	async getBrewerId(): Promise<string> {
		const { ok, status, data, raw } = await this.authedJson("GET", "/devices?dataType=real");
		if (!ok) {
			throw new FellowError(
				"devices_failed",
				`GET /devices failed (HTTP ${status}). Body: ${truncate(raw)}`,
				status,
			);
		}
		if (!Array.isArray(data) || data.length === 0) {
			throw new FellowError(
				"no_brewer",
				"No brewer found on this account (GET /devices returned an empty list).",
				status,
			);
		}
		const id = data[0]?.id;
		if (id === undefined || id === null || id === "") {
			throw new FellowError(
				"no_brewer_id",
				`First device has no 'id' field. Body: ${truncate(raw)}`,
				status,
			);
		}
		return String(id);
	}

	async createProfile(brewerId: string, profile: unknown): Promise<string> {
		const { status, data, raw } = await this.authedJson(
			"POST",
			`/devices/${brewerId}/profiles`,
			profile,
		);
		const id = data?.id;
		if (id === undefined || id === null || id === "") {
			throw new FellowError(
				"create_profile_failed",
				`Profile creation failed (HTTP ${status}) — no 'id' in response. Body: ${truncate(raw)}`,
				status,
			);
		}
		return String(id);
	}

	async shareProfile(brewerId: string, profileId: string): Promise<string> {
		const { status, data, raw } = await this.authedJson(
			"POST",
			`/devices/${brewerId}/profiles/${profileId}/share`,
		);
		const link = data?.link;
		if (!link) {
			throw new FellowError(
				"share_failed",
				`Share link generation failed (HTTP ${status}) — no 'link' in response. Body: ${truncate(raw)}`,
				status,
			);
		}
		return String(link);
	}
}

/** Run the full login → device → create → share flow and return the brew.link URL. */
export async function createBrewLink(
	creds: FellowCredentials,
	profile: unknown,
): Promise<string> {
	if (!creds.email || !creds.password) {
		throw new FellowError(
			"not_configured",
			"FELLOW_EMAIL / FELLOW_PASSWORD are not set on the Worker.",
		);
	}
	const client = new FellowClient(creds);
	await client.login();
	const brewerId = await client.getBrewerId();
	const profileId = await client.createProfile(brewerId, profile);
	return client.shareProfile(brewerId, profileId);
}
