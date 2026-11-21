import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { InputWorkerSchema, loadAndParseConfig } from "@cloudflare/config";
import { EVENTS } from "@loopbacktools/server/log";
import { describe, expect, it } from "vitest";

/**
 * docs/hosting.md, held to the server release vendored here and to the config this repository
 * ships: the recipe for a host's own edge and core (the core Worker's exports, and the caller its
 * gate hands the core), and what it says of logs, Issues and traces (the server's log line and
 * events, and the observability settings `cf` deploys). When a re-vendored server adds a store, a
 * field of the caller or of the line, or the config changes what it observes, this goes red until
 * the doc says so.
 */

const root = resolve(import.meta.dirname, "..");

/** The doc as written, its code blocks as they are. */
const written = readFileSync(join(root, "docs/hosting.md"), "utf8");

/** The doc's text, its line breaks and indents read as single spaces, as a reader reads them. */
const hosting = written.replaceAll(/\s+/g, " ");

/** A file of the vendored server's declarations, as installed: a dependency of the root's. */
const server = (file: string) =>
	readFileSync(join(root, "node_modules/@loopbacktools/server/dist/src", file), "utf8");

/** The names an `export { … } from "@loopbacktools/server/core"` line gives, in the order written. */
const exportLine = (text: string) => {
	const names = /export \{ ([^}]+) \} from "@loopbacktools\/server\/core"/.exec(text)?.[1];

	if (names === undefined) {
		throw new Error("No core Worker export line.");
	}

	return names.split(",").map((name) => name.trim());
};

describe("docs/hosting.md, against the vendored server", () => {
	it("gives the core Worker's exports as the server's own declarations do, each one exported", () => {
		const declarations = server("core/index.d.ts");
		expect(exportLine(hosting)).toEqual(exportLine(declarations));

		const exported = [...declarations.matchAll(/^export \{ ([^}]+) \}/gm)].flatMap((match) =>
			(match[1] ?? "").split(",").map(
				(part) =>
					part
						.trim()
						.split(/\s+as\s+/)
						.pop() ?? "",
			),
		);

		expect(exported).toEqual(expect.arrayContaining(exportLine(hosting)));
	});

	it("declares each store the core Worker exports as a SQLite Durable Object", () => {
		const stores = exportLine(hosting).filter((name) => !["default", "Core"].includes(name));
		expect(stores).toEqual(["Space", "Person"]);
		expect(hosting).toContain(
			`with ${stores.map((name) => `\`${name}\``).join(" and ")} declared as SQLite Durable Objects`,
		);
	});

	it("gives the caller the gate hands the core with every field of the server's Access", () => {
		const access = /export interface Access \{([\s\S]*?)\n\}/.exec(server("edge/ports.d.ts"))?.[1];
		const fields = [...(access ?? "").matchAll(/readonly (\w+):/g)].map((match) => match[1]);
		expect(fields.length).toBeGreaterThan(0);
		const caller = /as the caller, `\{ ([^`]+) \}`/.exec(hosting)?.[1] ?? "";

		const named = caller
			.replaceAll(/\{[^}]*\}/g, "")
			.split(",")
			.map((part) => part.replace(/:.*$/, "").trim())
			.filter((part) => part !== "");

		expect(named).toEqual(fields);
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

const quoted = (text: string) =>
	[...text.matchAll(/readonly "?([\w.]+)"?\??:/g)].map((match) => match[1] ?? "");

describe("docs/hosting.md's logs, Issues and traces", () => {
	it("names every field of the server's log line", () => {
		const declarations = server("log/line.d.ts");

		const body = (name: string) =>
			new RegExp(
				`export (?:interface ${name} extends Fields \\{|type ${name} = \\{)([\\s\\S]*?)\\n\\}`,
			).exec(declarations)?.[1] ?? "";

		// Each field a line has, and those any line may carry: a kind of failure, and Loopback's ids.
		const prefixes = [...body("Fields").matchAll(/\[key: `([\w.]+)\.\$\{string\}`\]/g)].map(
			(match) => `${match[1] ?? ""}.*`,
		);

		const fields = [...quoted(body("Line")), ...quoted(body("Fields")), ...prefixes];
		expect(fields).toEqual(
			expect.arrayContaining(["message", "event", "error.type", "loopback.*"]),
		);
		expect(fields.filter((field) => !hosting.includes(`\`${field}\``))).toEqual([]);
	});

	it("names only the events the server logs, and the services its lines name", () => {
		const named = [...hosting.matchAll(/`((?:core|edge)\.[a-z_]+)`/g)].map((match) => match[1]);
		expect(named.length).toBeGreaterThan(0);
		expect(
			// SAFETY: the server's event names are strings: this only widens them.
			named.filter((event) => !(Object.values(EVENTS) as Array<string>).includes(event ?? "")),
		).toEqual([]);

		const services = [...server("log/server.js").matchAll(/name: "([^"]+)"/g)].map(
			(match) => match[1] ?? "",
		);

		expect(services.length).toBeGreaterThan(0);
		expect(services.filter((service) => !hosting.includes(`\`${service}\``))).toEqual([]);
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
