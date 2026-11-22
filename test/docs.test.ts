import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { InputWorkerSchema, loadAndParseConfig } from "@cloudflare/config";
import type { Access } from "@loopbacktools/server/edge";
import { EVENTS } from "@loopbacktools/server/log";
import { describe, expect, it } from "vitest";

/**
 * docs/hosting.md, held to what the server release vendored here publishes and to the config this
 * repository ships: the recipe for a host's own edge and core (the core Worker's exports, and the
 * caller its gate hands the core), the events it names, and the observability settings `cf`
 * deploys. What a line of the server's log holds is the server's to say, so the doc links to it.
 * When a re-vendored server exports another store, changes the caller, or drops an event, or the
 * config changes what it observes, this goes red until the doc says so.
 */

const root = resolve(import.meta.dirname, "..");

/** The doc as written, its code blocks as they are. */
const written = readFileSync(join(root, "docs/hosting.md"), "utf8");

/** The doc's text, its line breaks and indents read as single spaces, as a reader reads them. */
const hosting = written.replaceAll(/\s+/g, " ");

/** The names an `export { … } from "@loopbacktools/server/core"` line gives, in the order written. */
const exportLine = (text: string, where: string) => {
	const names = /export \{ ([^}]+) \} from "@loopbacktools\/server\/core"/.exec(text)?.[1];

	if (names === undefined) {
		throw new Error(`${where} has no core Worker export line.`);
	}

	return names.split(",").map((name) => name.trim());
};

/**
 * Every field of the caller the server's gate hands its core (`Access`, from
 * `@loopbacktools/server/edge`), each once: a field the server adds, or drops, fails the typecheck
 * here, before the doc is read.
 */
const ACCESS = {
	workspace: "",
	space: "",
	actor: { id: "" },
	role: "member",
	as: "person",
} as const satisfies Required<Access>;

describe("docs/hosting.md, against the vendored server", () => {
	it("gives the core Worker's exports as this Worker's own: the server's Core and every store", () => {
		// src/worker.ts exports them from the server's /core, which the typecheck holds it to, and the
		// Worker's tests hold to every store /core exports.
		const worker = exportLine(readFileSync(join(root, "src/worker.ts"), "utf8"), "src/worker.ts");
		expect(worker).toContain("Core");
		expect([...exportLine(hosting, "docs/hosting.md")].toSorted()).toEqual(worker.toSorted());
	});

	it("declares each store the core Worker exports as a SQLite Durable Object", () => {
		const stores = exportLine(hosting, "docs/hosting.md").filter((name) => name !== "Core");
		expect(stores).toEqual(["Space", "Person"]);
		expect(hosting).toContain(
			`with ${stores.map((name) => `\`${name}\``).join(" and ")} declared as SQLite Durable Objects`,
		);
	});

	it("gives the caller the gate hands the core with every field of the server's Access", () => {
		const caller = /as the caller, `\{ ([^`]+) \}`/.exec(hosting)?.[1] ?? "";

		const named = caller
			.replaceAll(/\{[^}]*\}/g, "")
			.split(",")
			.map((part) => part.replace(/:.*$/, "").trim())
			.filter((part) => part !== "");

		expect(named).toEqual(Object.keys(ACCESS));
	});
});

/**
 * The doc's one `observability: { … }` block, read as the object it writes: its keys quoted and its
 * trailing commas dropped, so a block of plain values reads as JSON. Parsed as `cf` parses a
 * Worker's, which refuses a key it doesn't know.
 */
const observabilityBlock = () => {
	const block = /^```ts\n(observability: \{[\s\S]*?\n\}),?\n```$/m.exec(written)?.[1];

	if (block === undefined) {
		throw new Error("docs/hosting.md gives no observability block.");
	}

	return InputWorkerSchema.shape.observability.parse(
		JSON.parse(
			block
				.replace(/^observability:\s*/, "")
				.replaceAll(/([{,]\s*)(\w+):/g, '$1"$2":')
				.replaceAll(/,(\s*[}\]])/g, "$1"),
		),
	);
};

/**
 * The observability settings of the config this repository ships, as `cf` parses it for a deploy,
 * whatever `LOOPBACK_*` settings the shell running the tests has.
 */
const shipped = async () => {
	const saved = { ...process.env };

	for (const name of Object.keys(process.env)) {
		if (name.startsWith("LOOPBACK_")) {
			delete process.env[name];
		}
	}

	try {
		const { result } = await loadAndParseConfig(join(root, "cloudflare.config.ts"), {
			isPreview: false,
			mode: "development",
		});

		if (!result.success) {
			throw new Error(`cloudflare.config.ts doesn't parse: ${String(result.error)}`);
		}

		return result.data.worker?.observability;
	} finally {
		Object.assign(process.env, saved);
	}
};

describe("docs/hosting.md's logs, Issues and traces", () => {
	it("links to the server's Logging for what a line holds, in place of restating it", () => {
		expect(written).toContain(
			"(https://github.com/LoopBackTools/loopback-server/blob/main/docs/architecture.md#logging)",
		);
	});

	it("names only the events the server logs", () => {
		const named = [...hosting.matchAll(/`((?:core|edge)\.[a-z_]+)`/g)].map((match) => match[1]);
		expect(named.length).toBeGreaterThan(0);
		expect(
			// SAFETY: the server's event names are strings: this only widens them.
			named.filter((event) => !(Object.values(EVENTS) as Array<string>).includes(event ?? "")),
		).toEqual([]);
	});

	it("gives settings cf deploys: the shipped config's, with Issues on and a log destination added", async () => {
		const given = observabilityBlock();
		const { issues, logs, ...rest } = given ?? {};
		const { destinations, ...kept } = logs ?? {};
		expect(issues).toEqual({ enabled: true });
		expect(destinations).toHaveLength(1);
		// Traces are never given a destination.
		expect(rest.traces?.destinations).toBeUndefined();
		expect({ ...rest, logs: kept }).toEqual(await shipped());
	});
});
