import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { checkHead } from "@loopbacktools/app/shell";
import { policyProblems } from "@loopbacktools/inbox/policy";
import { createServer } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * `pnpm dev`, started as it starts: Vite with the repo's vite.config.ts, which runs the Worker in
 * the Workers runtime and loads cloudflare.config.ts. The Worker's tests (test/worker) and the config
 * test never go through Vite's module serving, and `vite build` bundles; only the dev server can
 * refuse a file the Worker imports. The Cloudflare plugin adds every file the config imports to
 * `server.fs.deny`, so a file of ours shared by the config and the Worker stops the Worker loading. What they
 * share comes from the package instead (node_modules is not a config dependency). Starting the server fails then, or `/llms.txt`
 * answers 500.
 */

const root = resolve(import.meta.dirname, "..");

type Server = Awaited<ReturnType<typeof createServer>>;

let server: Server | undefined;
let origin = "";
const saved = { ...process.env };

beforeAll(async () => {
	for (const name of Object.keys(process.env)) {
		if (name.startsWith("LOOPBACK_")) {
			delete process.env[name];
		}
	}

	Object.assign(process.env, {
		LOOPBACK_PLAN: "free",
		LOOPBACK_TOKENS: JSON.stringify({
			owner: {
				inbox: "0123456789abcdef0123456789abcdef-dev-inbox",
				agents: "0123456789abcdef0123456789abcdef-dev-agents",
			},
		}),
	});
	server = await createServer({ root, logLevel: "silent", server: { port: 0, host: "127.0.0.1" } });
	await server.listen();
	// SAFETY: a server listening on a TCP port has an AddressInfo address.
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a listening HTTP server's address, an AddressInfo; checking it would add a refusal.
	const address = server.httpServer?.address() as AddressInfo | null;

	if (address === null || address === undefined) {
		throw new Error("the dev server isn't listening");
	}

	origin = `http://127.0.0.1:${address.port}`;
}, 60_000);

afterAll(async () => {
	await server?.close();

	for (const name of Object.keys(process.env)) {
		if (!(name in saved)) {
			delete process.env[name];
		}
	}

	Object.assign(process.env, saved);
});

describe("pnpm dev", () => {
	it("serves the Worker: /llms.txt answers, which loads every module the Worker imports", async () => {
		const response = await fetch(`${origin}/llms.txt`);
		expect(response.status).toBe(200);
		expect(await response.text()).toContain("Loopback");
	});

	it("serves the inbox's page under the policy it is deployed with, which runs no inline script", async () => {
		const response = await fetch(`${origin}/`, { headers: { accept: "text/html" } });
		expect(response.status).toBe(200);
		const page = await response.text();
		expect(page).toContain('<div id="root">');
		expect(checkHead(page)).toEqual([]);
		// public/_headers in dev too, so the page runs as it will once deployed (test/pages.test.ts).
		expect(policyProblems(response.headers.get("content-security-policy"))).toEqual([]);
		// script-src 'self' runs no inline script: every one the page has, Vite's and React's
		// refresh preamble among them, is loaded from this origin.
		const scripts = [...page.matchAll(/<script\b([^>]*)>/g)].map((match) => match[1] ?? "");
		expect(scripts.length).toBeGreaterThan(0);
		expect(scripts.filter((attributes) => !/\bsrc=/.test(attributes))).toEqual([]);
	});
});
