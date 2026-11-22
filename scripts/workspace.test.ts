import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/** The workspace's supply-chain settings, read from the files themselves. */

const root = resolve(import.meta.dirname, "..");
const read = (path: string) => readFileSync(resolve(root, path), "utf8");

describe("the workspace", () => {
	it("holds every release back two weeks before it installs", () => {
		expect(read("pnpm-workspace.yaml")).toMatch(/^minimumReleaseAge: 20160$/m);
	});

	it("excludes a release from that only by its exact version, with the date it was published", () => {
		const section = /^minimumReleaseAgeExclude:\n((?: {2}- .*\n)*)/m.exec(
			read("pnpm-workspace.yaml"),
		);

		const excluded = section?.[1]?.trimEnd().split("\n") ?? [];
		expect(excluded.length).toBeGreaterThan(0);

		for (const line of excluded) {
			expect(line).toMatch(/^ {2}- "[^"]+@[^"]+" # published \d{4}-\d{2}-\d{2}$/);
		}
	});

	it("pins the package manager by its published hash", () => {
		expect(read("package.json")).toMatch(
			/^\t"packageManager": "pnpm@\d+\.\d+\.\d+\+sha512\.[0-9a-f]{128}"$/m,
		);
	});

	it("runs CI's actions at full commit shas, each with its tag in a comment", () => {
		const uses = read(".github/workflows/ci.yml")
			.split("\n")
			.filter((line) => line.includes("uses:"));

		expect(uses.length).toBeGreaterThan(0);

		for (const line of uses) {
			expect(line).toMatch(/uses: [\w./-]+@[0-9a-f]{40} # v\d+/);
		}
	});
});
