import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * This Worker takes what the server and the UI line publish and keeps no copy of it: the pin line
 * `vendor/SOURCE` records, read by `readSource` from `@loopbacktools/server/release`; the paths the
 * edge serves, as `/edge`'s `WORKER_FIRST`; the event socket's protocols and the refusals more than
 * one part answers, from the contract; and nothing read from where a package keeps its build. A copy
 * drifts from the package it was taken from, and breaks here with no change of ours, so none is
 * written in the Worker, its configs, its scripts, the integrations or the tests.
 */

const root = resolve(import.meta.dirname, "..");

/** Built, installed, generated or vendored trees, which hold no code of ours. */
const SKIPPED = new Set(["node_modules", "vendor", "tools", ".cloudflare", ".wrangler", ".git"]);

/** Every TypeScript module under `dir`, tests among them, by its path from the repository's root. */
const modulesUnder = (dir: string): ReadonlyArray<string> =>
	readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
		const path = join(dir, entry.name);

		if (entry.isDirectory()) {
			return SKIPPED.has(entry.name) ? [] : modulesUnder(path);
		}

		// The types cf writes for the Worker are the runtime's, no copy of ours.
		return /\.[cm]?tsx?$/.test(entry.name) && !entry.name.endsWith("worker-configuration.d.ts")
			? [path]
			: [];
	});

/** What a copy of a package's work looks like. */
const COPIES: ReadonlyArray<{ readonly what: string; readonly pattern: RegExp }> = [
	{ what: "a package's build, read by its path", pattern: /\bdist\/src\b/ },
	{ what: "the pin line's pattern", pattern: /\(\?<(?:manifest|packed)>/ },
	// `/api/*` is this deployment's own, beside the edge's (cloudflare.config.ts); `/api/v1/*` is the
	// edge's, which only `WORKER_FIRST` spells.
	{ what: "the edge's paths, listed by hand", pattern: /["'`]\/api\/v1\/\*["'`]/ },
	{ what: "the event socket's protocol", pattern: /loopback\.v1\b/ },
	{ what: "the event ticket's protocol prefix", pattern: /loopback\.ticket\./ },
	{ what: "the ticket refusal's text", pattern: /The event ticket is not valid/ },
	{ what: "the upload refusal's text", pattern: /No such upload\./ },
];

/** This file, which names each copy's pattern to find it. */
const SELF = "scripts/published.test.ts";

describe("what the server and the UI line publish", () => {
	it("is taken from them, and no module here keeps a copy", () => {
		const modules = [
			...readdirSync(root).filter((name) => /\.[cm]?ts$/.test(name)),
			...["src", "scripts", "test", "integrations"].flatMap(modulesUnder),
		].filter((path) => path !== SELF);

		expect(modules.length).toBeGreaterThan(40);

		const found = modules.flatMap((path) => {
			const lines = readFileSync(join(root, path), "utf8").split("\n");

			return COPIES.flatMap(({ what, pattern }) =>
				lines.flatMap((line, index) =>
					pattern.test(line) ? [`${path}:${String(index + 1)} writes ${what}`] : [],
				),
			);
		});

		expect(found).toEqual([]);
	});
});
