import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { api, connect, fetchWorker, ORIGIN } from "../helpers.ts";

/** Where the API-alone deployment's inbox is: another origin, which serves the app's paths. */
const INBOX = "https://inbox.example";

/**
 * The Worker deployed to serve the API alone, its inbox elsewhere: the test Worker with
 * `LOOPBACK_INBOX_URL` set, as `cloudflare.config.ts` sets it when the deploy's environment does.
 */
describe("a Worker serving the API alone", () => {
	it("is the test Worker with LOOPBACK_INBOX_URL set", () => {
		expect((env as { readonly LOOPBACK_INBOX_URL?: string }).LOOPBACK_INBOX_URL).toBe(INBOX);
	});

	it("links an agent to the inbox on that origin, at the app's paths", async () => {
		const client = await connect();
		const result = await client.callTool({ name: "open_inbox", arguments: {} });
		expect(result.structuredContent).toEqual({ url: `${INBOX}/w/default` });
		const ask = await client.callTool({ name: "open_inbox", arguments: { askId: "ask-1" } });
		expect(ask.structuredContent).toEqual({ url: `${INBOX}/w/default/asks/ask-1` });
		await client.close();
	});

	it("takes the setting written with a trailing slash as the same origin", async () => {
		const text = await (
			await fetchWorker(`${ORIGIN}/llms.txt`, {}, { LOOPBACK_INBOX_URL: `${INBOX}/` })
		).text();
		expect(text).toContain(`their inbox at ${INBOX},`);
	});

	it("reads the setting as the deploy does: the origin, whatever path it was written with", async () => {
		const text = await (
			await fetchWorker(`${ORIGIN}/llms.txt`, {}, { LOOPBACK_INBOX_URL: `${INBOX}/w/` })
		).text();
		expect(text).toContain(`their inbox at ${INBOX},`);
	});

	it("answers a setting that is not an origin as a misconfigured deployment, naming it", async () => {
		const response = await api("/whoami", { settings: { LOOPBACK_INBOX_URL: "inbox.example" } });
		expect(response.status).toBe(500);
		expect(await response.json()).toEqual({
			code: "server.not_configured",
			message:
				'LOOPBACK_INBOX_URL: An inbox\'s address must be an http(s) URL with its scheme, such as https://inbox.example, not "inbox.example".',
		});
	});

	it("answers the inbox's preflight, for the headers its client sends, from the inbox's origin", async () => {
		const response = await fetchWorker(`${ORIGIN}/api/v1/whoami`, {
			method: "OPTIONS",
			headers: {
				Origin: INBOX,
				"Access-Control-Request-Method": "GET",
				"Access-Control-Request-Headers": "authorization,content-type,loopback-revision",
			},
		});
		expect(response.status).toBe(204);
		expect(response.headers.get("Access-Control-Allow-Origin")).toBe(INBOX);
		const allowed = (response.headers.get("Access-Control-Allow-Headers") ?? "").toLowerCase();
		for (const header of ["authorization", "content-type", "loopback-revision"]) {
			expect(allowed).toContain(header);
		}
	});

	it("tells agents in its llms.txt that the inbox is there", async () => {
		const text = await (await fetchWorker(`${ORIGIN}/llms.txt`)).text();
		expect(text).toContain(`their inbox at ${INBOX},`);
		expect(text).toContain(`${ORIGIN}/mcp`);
	});
});
