import type { Snapshot } from "@loopbacktools/contract";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import type { JWTPayload } from "jose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, asking, fetchWorker, json, ORIGIN, textOf, TOKENS } from "./helpers.ts";
import type { Settings } from "./helpers.ts";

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

/** A token from the login for Ada, in the `acme` workspace, with any other claims given. */
const token = (claims: Readonly<JWTPayload> = {}) =>
	new SignJWT({ workspace: "acme", name: "Ada", ...claims })
		.setProtectedHeader({ alg: "EdDSA", kid: "login-1" })
		.setIssuer(ISSUER)
		.setAudience(AUDIENCE)
		.setSubject("person-1")
		.setIssuedAt()
		.setExpirationTime("5m")
		.sign(login.privateKey);

/**
 * A token from the login for Ada with its time claims as given: `undefined` leaves one off, and a
 * number is that many seconds from now.
 */
const timed = (times: { readonly exp?: number; readonly iat?: number }) => {
	const now = Math.floor(Date.now() / 1000);

	const jwt = new SignJWT({ workspace: "acme", name: "Ada" })
		.setProtectedHeader({ alg: "EdDSA", kid: "login-1" })
		.setIssuer(ISSUER)
		.setAudience(AUDIENCE)
		.setSubject("person-1");

	if (times.exp !== undefined) {
		jwt.setExpirationTime(now + times.exp);
	}

	if (times.iat !== undefined) {
		jwt.setIssuedAt(now + times.iat);
	}

	return jwt.sign(login.privateKey);
};

/**
 * An owner's own token, signed in `hoursAgo` hours ago: `undefined` leaves the `auth_time` claim off.
 */
const signedIn = (hoursAgo: number | undefined) => {
	const claims: JWTPayload = { kind: "person", role: "owner" };

	if (hoursAgo !== undefined) {
		claims["auth_time"] = Math.floor(Date.now() / 1000) - hoursAgo * 3600;
	}

	return token(claims);
};

/** A group's deletion, as the owner's token given asks it, under `settings`. */
const remove = (id: string, bearer: string, settings: Settings) =>
	api(`/groups/${id}`, { method: "DELETE", token: bearer, settings });

beforeEach(() => {
	const real = globalThis.fetch;
	vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
		// oxlint-disable-next-line @nkzw/no-instanceof -- fetch is given a string, a URL or a Request: only a class or typeof check tells a Request apart, and new Request(input) would take its body from the real fetch.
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
		// Each of a person's two tokens is that person, an owner of the deployment's one space, and
		// whoami says which of the two it is: the inbox's is the person's own credential, which
		// answers, and the agents' is an agent's, which the inbox's sign-in refuses.
		for (const [bearer, credential] of [
			[TOKENS.ada.inbox, "person"],
			[TOKENS.ada.agents, "agent"],
		] as const) {
			// oxlint-disable-next-line no-await-in-loop -- each token's whoami is sent once the last is answered: sent at once, they would reach the Worker together, and a failing first would no longer stop the second.
			const response = await whoami(bearer, {});
			expect(response.status).toBe(200);
			// oxlint-disable-next-line no-await-in-loop -- the answer's body, read before the next token's whoami is sent.
			expect(await response.json()).toEqual({
				space: "default",
				actor: { id: "ada", name: "ada" },
				role: "owner",
				credential,
			});
		}

		expect((await whoami("b".repeat(64), {})).status).toBe(401);
		// It takes credentials from no authorization server.
		expect((await fetchWorker(`${ORIGIN}/.well-known/oauth-protected-resource`)).status).toBe(404);
	});

	it.each([
		["an empty map", "{}", "LOOPBACK_TOKENS has no one in it"],
		[
			"a single token for a person",
			JSON.stringify({ owner: TOKENS.owner.inbox }),
			'LOOPBACK_TOKENS gives "owner" something other than their two tokens',
		],
	])("is the token gate's refusal of a map it can't trust: %s", async (_case, tokens, refusal) => {
		const response = await whoami(TOKENS.ada.inbox, { LOOPBACK_TOKENS: tokens });
		expect(response.status).toBe(500);
		expect(await response.json()).toMatchObject({
			code: "server.not_configured",
			message: expect.stringContaining(refusal),
		});
	});

	it("is the JWT gate when LOOPBACK_JWKS_URL is set, taking any of the audiences listed", async () => {
		const response = await whoami(await token(), JWT);
		expect(response.status).toBe(200);
		// A token with no role claim is a member's, and one with no kind claim an agent's.
		expect(await response.json()).toEqual({
			space: "acme",
			actor: { id: "person-1", name: "Ada" },
			role: "member",
			credential: "agent",
		});
		const metadata = await fetchWorker(`${ORIGIN}/.well-known/oauth-protected-resource`, {}, JWT);
		expect(metadata.status).toBe(200);
		expect(await metadata.json()).toMatchObject({ authorization_servers: [ISSUER] });
		// The token gate's tokens open nothing here.
		expect((await whoami(TOKENS.owner.inbox, JWT)).status).toBe(401);
	});

	it("refuses a token without an exp, which would let its holder in for as long as the login's key stands", async () => {
		expect((await whoami(await timed({ iat: 0 }), JWT)).status).toBe(401);
		// The same token with an exp is let in: the exp is what is missing.
		expect((await whoami(await timed({ iat: 0, exp: 300 }), JWT)).status).toBe(200);
	});

	describe("with LOOPBACK_TOKEN_MAX_SECONDS set", () => {
		const bounded: Settings = { ...JWT, LOOPBACK_TOKEN_MAX_SECONDS: "300" };

		it.each([
			["a token that lives as long as the bound", { iat: 0, exp: 300 }, 200],
			["a token that lives longer than the bound", { iat: 0, exp: 301 }, 401],
			[
				"a token issued longer ago than the bound, however little is left",
				{ iat: -600, exp: 10 },
				401,
			],
			["a token with no iat", { exp: 300 }, 401],
			["a token issued further ahead of the clock than the bound", { iat: 400, exp: 500 }, 401],
		] as const)("answers %s as the bound says", async (_case, times, status) => {
			expect((await whoami(await timed(times), bounded)).status).toBe(status);
		});

		it("bounds nothing beyond exp when it is not set", async () => {
			expect((await whoami(await timed({ iat: 0, exp: 86_400 }), JWT)).status).toBe(200);
			expect((await whoami(await timed({ exp: 300 }), JWT)).status).toBe(200);
		});

		it.each(["0", "-5", "abc", "NaN", "Infinity", "-Infinity", "5m", "  "])(
			"refuses %j at start, naming the setting, and lets no one in",
			async (value) => {
				const response = await whoami(await token(), { ...JWT, LOOPBACK_TOKEN_MAX_SECONDS: value });
				expect(response.status).toBe(500);
				expect(await response.json()).toEqual(
					notConfigured(
						"LOOPBACK_TOKEN_MAX_SECONDS must be a positive number of seconds, or unset.",
					),
				);
			},
		);

		it("takes a setting set to nothing as not set", async () => {
			const response = await whoami(await timed({ exp: 300 }), {
				...JWT,
				LOOPBACK_TOKEN_MAX_SECONDS: "",
			});

			expect(response.status).toBe(200);
		});
	});

	describe("with LOOPBACK_AUTH_MAX_AGE_SECONDS set", () => {
		const fresh: Settings = { ...JWT, LOOPBACK_AUTH_MAX_AGE_SECONDS: "86400" };

		const made = async (bearer: string) => {
			const response = await api("/groups", {
				...json({ name: "Backend" }),
				token: bearer,
				settings: fresh,
			});

			expect(response.status).toBe(201);
			const group = await response.json<{ id: string }>();

			return group.id;
		};

		it("refuses a group's deletion to a sign-in 25 hours old, 403 auth.reauthenticate, and the group stays", async () => {
			const id = await made(await signedIn(0));
			const refused = await remove(id, await signedIn(25), fresh);
			expect(refused.status).toBe(403);
			expect(await refused.json()).toMatchObject({ code: "auth.reauthenticate" });
			// It reads as before, and a fresh sign-in deletes it.
			expect((await api("/groups", { token: await signedIn(25), settings: fresh })).status).toBe(
				200,
			);
			expect((await remove(id, await signedIn(1), fresh)).status).toBe(204);
		});

		it("refuses a token with no auth_time the same way, though it still reads", async () => {
			const id = await made(await signedIn(0));
			const refused = await remove(id, await signedIn(undefined), fresh);
			expect(refused.status).toBe(403);
			expect(await refused.json()).toMatchObject({ code: "auth.reauthenticate" });
			expect((await whoami(await signedIn(undefined), fresh)).status).toBe(200);
		});

		it("refuses a group's members to a stale sign-in, even when it changes nothing", async () => {
			const id = await made(await signedIn(0));

			const refused = await api(`/groups/${id}/members`, {
				...json({ members: [] }, "PUT"),
				token: await signedIn(25),
				settings: fresh,
			});

			expect(refused.status).toBe(403);
			expect(await refused.json()).toMatchObject({ code: "auth.reauthenticate" });
		});

		it("holds no sign-in to account when it is not set", async () => {
			const id = await made(await signedIn(0));
			expect((await remove(id, await signedIn(25), JWT)).status).toBe(204);
		});

		it.each(["0", "-1", "abc", "NaN", "Infinity", "  "])(
			"refuses %j at start, naming the setting, and lets no one in",
			async (value) => {
				const response = await whoami(await token(), {
					...JWT,
					LOOPBACK_AUTH_MAX_AGE_SECONDS: value,
				});

				expect(response.status).toBe(500);
				expect(await response.json()).toEqual(
					notConfigured(
						"LOOPBACK_AUTH_MAX_AGE_SECONDS must be a positive number of seconds, or unset.",
					),
				);
			},
		);

		it("takes a setting set to nothing as not set", async () => {
			const response = await whoami(await token(), { ...JWT, LOOPBACK_AUTH_MAX_AGE_SECONDS: "" });
			expect(response.status).toBe(200);
		});
	});

	it("lists no one for a group to hold behind a login, which names its people only as they sign in", async () => {
		const response = await api("/people", { token: await token(), settings: JWT });
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ people: [] });
	});

	it("reads its name claim when LOOPBACK_NAME_CLAIM names one", async () => {
		const response = await whoami(await token(), { ...JWT, LOOPBACK_NAME_CLAIM: "workspace" });
		expect(await response.json()).toEqual({
			space: "acme",
			actor: { id: "person-1", name: "acme" },
			role: "member",
			credential: "agent",
		});
	});

	it("takes a token as the person's own only when its kind claim says person, and any other as an agent's", async () => {
		// A reply to an ask that isn't there: the person's credential reaches the core and finds none,
		// and an agent's is refused before it does.
		const answer = async (claims: Readonly<JWTPayload>, settings: Settings = JWT) =>
			api("/asks/nothing0/reply?owner=person-1", {
				...json({ outcome: "dismissed" }),
				token: await token(claims),
				settings,
			});

		expect((await answer({ kind: "person" })).status).toBe(404);

		for (const claims of [{}, { kind: "agent" }, { kind: "Person" }, { kind: true }]) {
			// oxlint-disable-next-line no-await-in-loop -- each claim's reply is sent once the last is refused: sent at once, they would reach the Worker together, and a failing one would no longer stop the rest.
			const refused = await answer(claims);
			expect(refused.status, JSON.stringify(claims)).toBe(403);
			// oxlint-disable-next-line no-await-in-loop -- the refusal's body, read before the next claim's reply is sent.
			expect(await refused.json()).toMatchObject({ code: "reply.not_a_person" });
		}

		// LOOPBACK_KIND_CLAIM names the claim, when the login puts it under another name.
		const elsewhere = { ...JWT, LOOPBACK_KIND_CLAIM: "loopback_kind" };
		expect((await answer({ loopback_kind: "person" }, elsewhere)).status).toBe(404);
		expect((await answer({ kind: "person" }, elsewhere)).status).toBe(403);
	});

	it("refuses a reply from a login's token without the kind claim, as its agent's, on the ask that agent opened", async () => {
		// An agent signs in by OAuth with the same login as the person, so its token is the person's in
		// every claim but the kind claim, which the login puts only on the token its inbox signs in with.
		const agents = await token();
		const inbox = await token({ kind: "person" });
		expect(await (await whoami(agents, JWT)).json()).toMatchObject({ credential: "agent" });
		expect(await (await whoami(inbox, JWT)).json()).toMatchObject({ credential: "person" });

		const agent = new Client({ name: "loopback-test", version: "1.0.0" });
		await agent.connect(
			new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
				fetch: (url, init) => fetchWorker(String(url), init, JWT),
				requestInit: { headers: { Authorization: `Bearer ${agents}` } },
			}),
		);
		const question = "Approve the plan you wrote yourself?";

		const call = agent.callTool({
			name: "ask_question",
			arguments: {
				questions: [{ question, options: [{ label: "Yes" }, { label: "No" }] }],
				project: "self-host",
			},
		});

		const snapshotOf = async (bearer: string): Promise<Snapshot> =>
			(await api("/snapshot", { token: bearer, settings: JWT })).json();

		let ask = (await snapshotOf(inbox)).open.find(asking(question));

		for (let attempt = 0; ask === undefined && attempt < 100; attempt += 1) {
			// oxlint-disable-next-line no-await-in-loop -- a poll: the pause before the next read of the person's snapshot, until the ask appears.
			await new Promise((resolve) => {
				setTimeout(resolve, 50);
			});
			// oxlint-disable-next-line no-await-in-loop -- a poll: each read of the person's snapshot follows the pause after the last, until the ask appears.
			ask = (await snapshotOf(inbox)).open.find(asking(question));
		}

		if (ask === undefined) {
			throw new Error("The ask never opened.");
		}

		expect(ask.owner).toBe("person-1");

		const answer = {
			outcome: "answered",
			version: 1,
			answers: [{ question: "1", selected: ["Yes"] }],
		} as const;

		const refused = await api(`/asks/${ask.id}/reply?owner=person-1`, {
			...json(answer),
			token: agents,
			settings: JWT,
		});

		expect(refused.status).toBe(403);
		expect(await refused.json()).toMatchObject({ code: "reply.not_a_person" });
		// The ask is still open, waiting on the person, whose own token answers it.
		expect((await snapshotOf(inbox)).open.find(asking(question))?.id).toBe(ask.id);

		const answered = await api(`/asks/${ask.id}/reply?owner=person-1`, {
			...json(answer),
			token: inbox,
			settings: JWT,
		});

		expect(answered.status).toBe(200);
		expect(textOf(await call)).toContain('Question 1: "Yes"');
		await agent.close();
	}, 30_000);

	it("takes a setting set to nothing as not set", async () => {
		const response = await whoami(TOKENS.owner.inbox, { LOOPBACK_JWKS_URL: "" });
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
		const response = await whoami(TOKENS.owner.inbox, { LOOPBACK_TOKENS: undefined });
		expect(response.status).toBe(500);
		expect(await response.json()).toEqual(
			notConfigured(
				'LOOPBACK_TOKENS is not set. Deploy with it in a secrets file (`pnpm run deploy --secrets-file <file>`), as {"owner": {"inbox": "<token>", "agents": "<token>"}} with each token from `openssl rand -hex 32`, or set LOOPBACK_JWKS_URL and the other JWT settings for a space per tenant.',
			),
		);
		// It is a token gate still, with no tokens: what it tells agents needs none.
		const llms = await fetchWorker(`${ORIGIN}/llms.txt`, {}, { LOOPBACK_TOKENS: undefined });
		expect(llms.status).toBe(200);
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
				// oxlint-disable-next-line no-await-in-loop -- each path is fetched once the last is answered: fetched at once, they would reach the Worker together, and a failing first would no longer stop the second.
				const response = await fetchWorker(`${ORIGIN}${path}`, {}, settings);
				expect(response.status, path).toBe(500);
				// oxlint-disable-next-line no-await-in-loop -- the answer's body, read before the next path is fetched.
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
					Authorization: `Bearer ${TOKENS.owner.agents}`,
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
