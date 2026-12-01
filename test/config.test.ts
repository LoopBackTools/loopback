import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadAndParseConfig } from "@cloudflare/config";
import { WORKER_FIRST } from "@loopbacktools/server/edge";
import { describe, expect, it } from "vitest";
import { JWT_NEEDS_INBOX, JWT_SETTINGS, planOf } from "../src/settings.ts";

/**
 * The real cloudflare.config.ts, loaded as `cf` loads it for a deploy, from the deploy's environment:
 * what a deployment is, in each way it can be deployed. The Worker's tests run on a config of their
 * own; this holds the one that ships.
 */

const root = resolve(import.meta.dirname, "..");

/**
 * A config as `cf` parses it, with the deploy's environment holding `settings` and no other
 * `LOOPBACK_*` setting, whatever the shell running the tests has.
 */
const load = async (
	path: string,
	settings: Readonly<Record<string, string>> = {},
	mode = "production",
) => {
	const saved = { ...process.env };

	for (const name of Object.keys(process.env)) {
		if (name.startsWith("LOOPBACK_")) {
			delete process.env[name];
		}
	}

	// The plan is set, so a load doesn't print the notice a deploy for Free prints.
	Object.assign(process.env, { LOOPBACK_PLAN: "free", ...settings });

	try {
		const { result } = await loadAndParseConfig(resolve(root, path), { isPreview: false, mode });

		if (!result.success) {
			throw new Error(`${path} doesn't parse: ${String(result.error)}`);
		}

		const { worker } = result.data;

		if (worker === undefined) {
			throw new Error(`${path} declares no Worker`);
		}

		return worker;
	} finally {
		for (const name of Object.keys(process.env)) {
			if (!(name in saved)) {
				delete process.env[name];
			}
		}

		Object.assign(process.env, saved);
	}
};

type Worker = Awaited<ReturnType<typeof load>>;

/**
 * Every deployment's date and flags. Without `enable_request_signal`, at this date, a request's
 * signal never aborts on a disconnect, and the edge reads it to hear that an agent left mid-wait.
 */
const COMPATIBILITY = {
	compatibilityDate: "2026-10-19",
	compatibilityFlags: ["nodejs_compat", "enable_request_signal"],
};

/** What every deployment of the Worker is, however it is deployed. */
const expectKept = (worker: Worker) => {
	expect(worker).toMatchObject(COMPATIBILITY);
	// No request's query string reaches its logs or traces: cf sends it as `redact_query_string`.
	expect(worker.observability).toEqual({
		enabled: true,
		redactQueryString: true,
		logs: { headSamplingRate: 1 },
		traces: { enabled: true, headSamplingRate: 1 },
	});
	// Every store, in this Worker: the workspace's, `Space`, each person's, `Person`, and a live
	// thread's room, `Room`, beside them. No other export.
	expect(worker.exports).toEqual({
		Space: { type: "durable-object", storage: "sqlite" },
		Person: { type: "durable-object", storage: "sqlite" },
		Room: { type: "durable-object", storage: "sqlite" },
	});
	const env = worker.env ?? {};
	expect(env["CF_VERSION_METADATA"]).toEqual({ type: "version-metadata" });
	// The core is in this Worker: nothing binds another, or this one.
	expect(
		Object.entries(env)
			.filter(([, binding]) => /worker|service|dispatch/.test(binding.type))
			.map(([name]) => name),
	).toEqual([]);
	expect(env).not.toHaveProperty("CORE");
};

describe("cloudflare.config.ts", () => {
	it("deploys the Worker with our inbox as its assets, and a bucket provisioned", async () => {
		const worker = await load("cloudflare.config.ts");
		expectKept(worker);
		expect(worker.name).toBe("loopback");
		// The paths the edge serves, as the server publishes them, and everything under /api/ and
		// /.well-known/, this deployment's own: the patterns those cover go.
		expect(worker.assets).toEqual({
			notFoundHandling: "single-page-application",
			runWorkerFirst: [
				...WORKER_FIRST.filter(
					(pattern) => !pattern.startsWith("/api/") && !pattern.startsWith("/.well-known/"),
				),
				"/api/*",
				"/.well-known/*",
			],
		});
		expect(worker.env?.["FILES"]).toEqual({ type: "r2" });
		expect(worker.env?.["LOOPBACK_TOKENS"]).toEqual({ type: "secret" });
		expect(worker.env?.["LOOPBACK_PLAN"]).toEqual({ type: "text", value: "free" });
		expect(worker.env).not.toHaveProperty("LOOPBACK_INBOX_URL");
		expect(worker.limits).toBeUndefined();
	});

	it("serves the API alone, with no assets, when LOOPBACK_INBOX_URL names the inbox's origin", async () => {
		const worker = await load("cloudflare.config.ts", {
			LOOPBACK_INBOX_URL: "https://inbox.example/w/",
		});

		expectKept(worker);
		expect(worker.assets).toBeUndefined();
		// Its origin, as the app's paths go after it.
		expect(worker.env?.["LOOPBACK_INBOX_URL"]).toEqual({
			type: "text",
			value: "https://inbox.example",
		});
	});

	it("refuses a LOOPBACK_INBOX_URL that isn't an origin, saying what it must be", async () => {
		await expect(
			load("cloudflare.config.ts", { LOOPBACK_INBOX_URL: "inbox.example" }),
		).rejects.toThrow(
			'LOOPBACK_INBOX_URL: An inbox\'s address must be an http(s) URL with its scheme, such as https://inbox.example, not "inbox.example".',
		);
	});

	it("deploys under the install's own name, binding the bucket its current version binds", async () => {
		const worker = await load("cloudflare.config.ts", {
			LOOPBACK_NAME: "rehearsal",
			LOOPBACK_FILES_BUCKET: "loopback-files",
		});

		expectKept(worker);
		expect(worker.name).toBe("rehearsal");
		expect(worker.env?.["FILES"]).toEqual({ type: "r2", name: "loopback-files" });
	});

	it("deploys the CPU check as its own copy, held to Workers Free's 10 ms", async () => {
		const worker = await load("cloudflare.config.ts", { LOOPBACK_PLAN: "paid" }, "cpu-check");
		expectKept(worker);
		expect(worker.name).toBe("loopback-cpu-check");
		expect(worker.limits).toEqual({ cpuMs: 10 });
		expect(worker.env?.["LOOPBACK_PLAN"]).toEqual({ type: "text", value: "free" });
	});

	it("takes the JWT gate's settings, and no tokens, when LOOPBACK_JWKS_URL is set", async () => {
		const worker = await load("cloudflare.config.ts", {
			LOOPBACK_JWKS_URL: "https://login.example/.well-known/jwks.json",
			LOOPBACK_JWT_ISSUER: "https://login.example",
			LOOPBACK_JWT_AUDIENCE: "https://loopback.example/mcp",
			LOOPBACK_SPACE_CLAIM: "workspace",
			LOOPBACK_INBOX_URL: "https://inbox.example",
		});

		expectKept(worker);
		// Behind a login it serves the API alone, linking to the deployment's own inbox.
		expect(worker.assets).toBeUndefined();
		expect(worker.env).not.toHaveProperty("LOOPBACK_TOKENS");
		expect(worker.env?.["LOOPBACK_JWT_ISSUER"]).toEqual({
			type: "text",
			value: "https://login.example",
		});
		// The optional claims are bound only when the deploy's environment names them.
		expect(worker.env).not.toHaveProperty("LOOPBACK_KIND_CLAIM");
	});

	it("refuses the JWT gate's settings without LOOPBACK_INBOX_URL, as the deploy does", async () => {
		await expect(
			load("cloudflare.config.ts", {
				LOOPBACK_JWKS_URL: "https://login.example/.well-known/jwks.json",
				LOOPBACK_JWT_ISSUER: "https://login.example",
				LOOPBACK_JWT_AUDIENCE: "https://loopback.example/mcp",
				LOOPBACK_SPACE_CLAIM: "workspace",
			}),
		).rejects.toThrow(JWT_NEEDS_INBOX);
	});

	it("binds every JWT setting the Worker reads, when the deploy names it", async () => {
		const worker = await load("cloudflare.config.ts", {
			...Object.fromEntries(JWT_SETTINGS.map((setting) => [setting, `https://${setting}.example`])),
			LOOPBACK_INBOX_URL: "https://inbox.example",
		});

		expect(
			JWT_SETTINGS.filter(
				(setting) =>
					JSON.stringify(worker.env?.[setting]) !==
					JSON.stringify({ type: "text", value: `https://${setting}.example` }),
			),
		).toEqual([]);
	});

	it.each([" Paid ", "pro"])(
		"binds the plan the Worker reads from LOOPBACK_PLAN %j, however it is written",
		async (given) => {
			const worker = await load("cloudflare.config.ts", { LOOPBACK_PLAN: given });
			expect(worker.env?.["LOOPBACK_PLAN"]).toEqual({ type: "text", value: planOf(given) });
		},
	);

	it("binds the claim that says a token is the person's own, when the deploy names one", async () => {
		const worker = await load("cloudflare.config.ts", {
			LOOPBACK_JWKS_URL: "https://login.example/.well-known/jwks.json",
			LOOPBACK_JWT_ISSUER: "https://login.example",
			LOOPBACK_JWT_AUDIENCE: "https://loopback.example/mcp",
			LOOPBACK_SPACE_CLAIM: "workspace",
			LOOPBACK_KIND_CLAIM: "loopback_kind",
			LOOPBACK_INBOX_URL: "https://inbox.example",
		});

		expect(worker.env?.["LOOPBACK_KIND_CLAIM"]).toEqual({ type: "text", value: "loopback_kind" });
	});

	it("is what the Worker's tests run on, in its date and flags", async () => {
		expect(await load("test/worker/cloudflare.config.ts")).toMatchObject(COMPATIBILITY);
	});
});

describe("pnpm-workspace.yaml", () => {
	// `cf deploy` refuses a workspace root that isn't one of the workspace's projects ("The Cloudflare
	// application detection logic has been run in the root of a workspace"), before it uploads
	// anything. The root is the Worker, so it is listed.
	it("lists the root, the Worker, as one of the workspace's projects", () => {
		const yaml = readFileSync(resolve(root, "pnpm-workspace.yaml"), "utf8");
		const block = /^packages:\n((?:[ \t]+.*\n|[ \t]*#.*\n)*)/m.exec(yaml)?.[1] ?? "";

		const packages = [...block.matchAll(/^[ \t]+-[ \t]+["']?([^"'\s#]+)["']?/gm)].map(
			([, entry]) => entry,
		);

		expect(packages).toContain(".");
	});
});
