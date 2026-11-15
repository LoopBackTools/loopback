import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, fetchWorker, ORIGIN, type Settings, TOKENS } from "./helpers.ts";

/**
 * Which gate a deployment's settings choose, each case a deployment of its own: the Worker's own
 * `fetch`, handed the test Worker's bindings with these settings in place. What a deployment that
 * can't be served is told is said word for word, as the deploy says it too.
 */

const ISSUER = "https://login.test";
const JWKS_URL = `${ISSUER}/.well-known/jwks.json`;
const AUDIENCE = `${ORIGIN}/mcp`;

const login = await generateKeyPair("EdDSA", { extractable: true });
const jwks = { keys: [{ ...(await exportJWK(login.publicKey)), kid: "login-1", alg: "EdDSA" }] };

/** The settings of a deployment gated by the login's JWTs, and no tokens. */
const JWT: Settings = {
	LOOPBACK_TOKENS: undefined,
	LOOPBACK_JWKS_URL: JWKS_URL,
	LOOPBACK_JWT_ISSUER: ISSUER,
	// Two audiences, the one the token is for second, written with a space after the comma.
	LOOPBACK_JWT_AUDIENCE: `https://app.login.test, ${AUDIENCE}`,
	LOOPBACK_SPACE_CLAIM: "workspace",
};

/** A token from the login for Ada, in the `acme` workspace. */
const token = () =>
	new SignJWT({ workspace: "acme", name: "Ada" })
		.setProtectedHeader({ alg: "EdDSA", kid: "login-1" })
		.setIssuer(ISSUER)
		.setAudience(AUDIENCE)
		.setSubject("person-1")
		.setIssuedAt()
		.setExpirationTime("5m")
		.sign(login.privateKey);

beforeEach(() => {
	const real = globalThis.fetch;
	vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
		const url = input instanceof Request ? input.url : String(input);
		return url === JWKS_URL ? Response.json(jwks) : real(input, init);
	});
});

afterEach(() => {
	vi.restoreAllMocks();
});

/** What a deployment with `settings` answers a call to whoami with `bearer`. */
const whoami = (bearer: string | null, settings: Settings) =>
	api("/whoami", { token: bearer, settings });

/** The 500 a deployment that can't say who anyone is answers every call with. */
const notConfigured = (message: string) => ({ code: "server.not_configured", message });

describe("the gate a deployment's settings choose", () => {
	it("is the token gate when LOOPBACK_TOKENS alone is set", async () => {
		const response = await whoami(TOKENS.ada, {});
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			space: "default",
			actor: { id: "ada", name: "ada" },
		});
		expect((await whoami("b".repeat(64), {})).status).toBe(401);
		// It takes credentials from no authorization server.
		expect((await fetchWorker(`${ORIGIN}/.well-known/oauth-protected-resource`)).status).toBe(404);
	});

	it("is the token gate's refusal of a map it can't trust", async () => {
		const response = await whoami(TOKENS.ada, { LOOPBACK_TOKENS: "{}" });
		expect(response.status).toBe(500);
		expect(await response.json()).toMatchObject({
			code: "server.not_configured",
			message: expect.stringContaining("LOOPBACK_TOKENS has no one in it"),
		});
	});

	it("is the JWT gate when LOOPBACK_JWKS_URL is set, taking any of the audiences listed", async () => {
		const response = await whoami(await token(), JWT);
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			space: "acme",
			actor: { id: "person-1", name: "Ada" },
		});
		const metadata = await fetchWorker(`${ORIGIN}/.well-known/oauth-protected-resource`, {}, JWT);
		expect(metadata.status).toBe(200);
		expect(await metadata.json()).toMatchObject({ authorization_servers: [ISSUER] });
		// The token gate's tokens open nothing here.
		expect((await whoami(TOKENS.owner, JWT)).status).toBe(401);
	});

	it("reads its name claim when LOOPBACK_NAME_CLAIM names one", async () => {
		const response = await whoami(await token(), { ...JWT, LOOPBACK_NAME_CLAIM: "workspace" });
		expect(await response.json()).toEqual({
			space: "acme",
			actor: { id: "person-1", name: "acme" },
		});
	});

	it("takes a setting set to nothing as not set", async () => {
		const response = await whoami(TOKENS.owner, { LOOPBACK_JWKS_URL: "" });
		expect(response.status).toBe(200);
	});

	it("refuses to choose when both tokens and the JWT settings are set", async () => {
		const response = await whoami(await token(), {
			...JWT,
			LOOPBACK_TOKENS: JSON.stringify(TOKENS),
		});
		expect(response.status).toBe(500);
		expect(await response.json()).toEqual(
			notConfigured(
				"Both LOOPBACK_TOKENS and LOOPBACK_JWKS_URL are set. Set one: tokens for a single space, or the JWT settings for a space per tenant.",
			),
		);
	});

	it("says how to set either when neither is set", async () => {
		const response = await whoami(TOKENS.owner, { LOOPBACK_TOKENS: undefined });
		expect(response.status).toBe(500);
		expect(await response.json()).toEqual(
			notConfigured(
				'LOOPBACK_TOKENS is not set. Deploy with it in a secrets file (`cf deploy --secrets-file <file>`), as {"owner": "<token>"} with a token from `openssl rand -hex 32`, or set LOOPBACK_JWKS_URL and the other JWT settings for a space per tenant.',
			),
		);
		// It is a token gate still, with no tokens: what it tells agents needs none.
		const llms = await fetchWorker(`${ORIGIN}/llms.txt`, {}, { LOOPBACK_TOKENS: undefined });
		expect(llms.status).toBe(200);
	});

	it("says how to move from LOOPBACK_TOKEN when only that is set", async () => {
		const response = await whoami(TOKENS.owner, {
			LOOPBACK_TOKENS: undefined,
			LOOPBACK_TOKEN: TOKENS.owner,
		});
		expect(response.status).toBe(500);
		expect(await response.json()).toEqual(
			notConfigured(
				'LOOPBACK_TOKEN is replaced by LOOPBACK_TOKENS: put your token in it as {"owner": "<token>"} and deploy again.',
			),
		);
	});

	it.each(["LOOPBACK_JWT_ISSUER", "LOOPBACK_JWT_AUDIENCE", "LOOPBACK_SPACE_CLAIM"])(
		"names %s when a JWT-gated deployment is missing it",
		async (setting) => {
			const response = await whoami(await token(), { ...JWT, [setting]: undefined });
			expect(response.status).toBe(500);
			expect(await response.json()).toEqual(
				notConfigured(`${setting} is not set; a JWT-gated deployment needs it.`),
			);
		},
	);

	// Settings that choose no gate can't say where an agent signs in either, so what the deployment
	// tells agents is the same 500.
	it.each([
		[
			"both gates' settings",
			{ ...JWT, LOOPBACK_TOKENS: JSON.stringify(TOKENS) },
			"Both LOOPBACK_TOKENS and LOOPBACK_JWKS_URL are set. Set one: tokens for a single space, or the JWT settings for a space per tenant.",
		],
		[
			"a missing JWT setting",
			{ ...JWT, LOOPBACK_JWT_ISSUER: undefined },
			"LOOPBACK_JWT_ISSUER is not set; a JWT-gated deployment needs it.",
		],
	])(
		"answers llms.txt and its resource metadata with the 500, given %s",
		async (_case, settings, message) => {
			for (const path of ["/llms.txt", "/.well-known/oauth-protected-resource"]) {
				const response = await fetchWorker(`${ORIGIN}${path}`, {}, settings);
				expect(response.status, path).toBe(500);
				expect(await response.json(), path).toEqual(notConfigured(message));
			}
		},
	);

	it("refuses an agent the same way, over MCP", async () => {
		const response = await fetchWorker(
			`${ORIGIN}/mcp`,
			{
				method: "POST",
				headers: {
					Authorization: `Bearer ${TOKENS.owner}`,
					"Content-Type": "application/json",
					Accept: "application/json, text/event-stream",
				},
				body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
			},
			{ LOOPBACK_TOKENS: undefined },
		);
		expect(response.status).toBe(500);
		expect(await response.json()).toMatchObject({
			code: "server.not_configured",
			message: expect.stringContaining("LOOPBACK_TOKENS is not set."),
		});
	});
});
