import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * docs/hosting.md's recipe for a host's own edge and core, held to the server release vendored here:
 * the core Worker's exports, and the caller its gate hands the core. When a re-vendored server adds a
 * store or a field of the caller, this goes red until the doc says so.
 */

const root = resolve(import.meta.dirname, "..");
/** The doc's text, its line breaks and indents read as single spaces, as a reader reads them. */
const hosting = readFileSync(join(root, "docs/hosting.md"), "utf8").replace(/\s+/g, " ");

/** A file of the vendored server's declarations, as installed: a dependency of the root's. */
const server = (file: string) =>
	readFileSync(join(root, "node_modules/@loopbacktools/server/dist/src", file), "utf8");

/** The names an `export { … } from "@loopbacktools/server/core"` line gives, in the order written. */
const exportLine = (text: string) => {
	const names = /export \{ ([^}]+) \} from "@loopbacktools\/server\/core"/.exec(text)?.[1];
	if (names === undefined) throw new Error("No core Worker export line.");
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
			.replace(/\{[^}]*\}/g, "")
			.split(",")
			.map((part) => part.replace(/:.*$/, "").trim())
			.filter((part) => part !== "");
		expect(named).toEqual(fields);
	});
});
