import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ImportReader, MODULE, within } from "../tools/architecture/imports.ts";
import type { Import } from "../tools/architecture/imports.ts";

/**
 * This repository is one Worker, made of two parts, each built on our packages and on nothing of the
 * other's:
 *
 *     src/worker.ts, settings.ts  →  @loopbacktools/server/edge, /core, /log
 *     src/web                         →  @loopbacktools/app, inbox, client, contract
 *
 * The composition is the Worker's own settings in front of the server's edge and core; the web inbox
 * is our app, signed in with this deployment's token. Nothing in src writes to the console: a line
 * the Worker writes goes through the server's log helper, so it has the one shape the core's and
 * the edge's have. The release check is for tests only. Imports are read through the reader every
 * repository shares (tools/architecture), so a path is judged by where it leads, and every module a
 * file names is seen, a type's included. These rules read the source; tests may import what they
 * test.
 */

const root = resolve(import.meta.dirname, "..");

const reader = new ImportReader(root);

afterAll(() => {
	reader.close();
});

/**
 * A part of the Worker: its files, whether a path is inside it, which is where its relative imports
 * may lead, and the modules of ours it may import.
 */
interface Part {
	readonly files: () => Promise<ReadonlyArray<string>>;
	readonly holds: (path: string) => boolean;
	readonly allowed: ReadonlyArray<string>;
}

const COMPOSITION = ["src/worker.ts", "src/settings.ts"] as const;

const PARTS = {
	"the composition (src/worker.ts, src/settings.ts)": {
		files: async () => COMPOSITION,
		// SAFETY: a list of literal paths is a list of strings: this only widens it.
		holds: (path) => (COMPOSITION as ReadonlyArray<string>).includes(path),
		allowed: [
			"@loopbacktools/server/edge",
			"@loopbacktools/server/core",
			"@loopbacktools/server/log",
		],
	},
	"the web inbox (src/web)": {
		files: () => reader.modulesIn("src/web"),
		holds: (path) => within(path, "src/web"),
		allowed: [
			"@loopbacktools/app",
			"@loopbacktools/inbox",
			"@loopbacktools/client",
			"@loopbacktools/contract",
		],
	},
} satisfies Readonly<Record<string, Part>>;

/**
 * Whether `specifier` is one of `allowed`: the module itself, or one of its subpaths, except that a
 * module ending in a subpath allows only that subpath. `@loopbacktools/client` allows
 * `@loopbacktools/client/<anything>`; `@loopbacktools/server/edge` does not allow
 * `@loopbacktools/server` or `@loopbacktools/server/release`.
 */
const allows = (allowed: ReadonlyArray<string>, specifier: string) =>
	allowed.some((module) => specifier === module || specifier.startsWith(`${module}/`));

/** How a file names a module, for a rule's finding: the module, or that only the running code names it. */
const named = ({ specifier }: Import) => specifier ?? "a module named at run time";

/**
 * What a read settled with, taken in file order from reads run at once: its value, or its failure,
 * thrown here, where reading the files one after another would have thrown it.
 */
const settledValue = <Value>(read: PromiseSettledResult<Value>): Value => {
	if (read.status === "rejected") {
		throw read.reason;
	}

	return read.value;
};

/**
 * Every import in a part that its rule refuses, as `"<file>:<line> imports <module>"`: a path that
 * leads outside the part, a module of ours it isn't built on, or one only the running code names.
 */
const offenders = async ({ files, holds, allowed }: Part) => {
	const found: Array<string> = [];

	const read = await Promise.allSettled(
		(await files()).map(async (file) => ({ file, imports: await reader.importsOf(file) })),
	);

	for (const each of read) {
		const { file, imports } = settledValue(each);

		for (const one of imports) {
			const { specifier, target } = one;

			if (target !== undefined) {
				if (!holds(target)) {
					found.push(`${file}:${one.line} imports ${named(one)}, outside its part`);
				}
			} else if (
				specifier === undefined ||
				(specifier.startsWith("@loopbacktools/") && !allows(allowed, specifier))
			) {
				found.push(`${file}:${one.line} imports ${named(one)}`);
			}
		}
	}

	return found;
};

/** A test, by its name: `*.test.<extension>`, for any extension a module can have. */
const TEST = /\.test\.[^./]+$/;

/** Where code that isn't a test lives: the Worker, its scripts, the integrations, and the root's configs. */
const untested = async () => [
	...(await reader.modulesIn("src")),
	...(await reader.modulesIn("scripts")).filter((file) => !TEST.test(file)),
	...(await reader.modulesIn("integrations")).filter((file) => !file.split("/").includes("test")),
	...(await readdir(root)).filter((name) => MODULE.test(name)),
];

const RELEASE = "@loopbacktools/server/release";

const LOG = "@loopbacktools/server/log";

/** A file's code without its comments: block comments, and line comments alone or after a space. */
const codeOf = (source: string) =>
	source.replaceAll(/\/\*[\s\S]*?\*\//g, "").replaceAll(/(^|\s)\/\/.*$/gm, "$1");

describe("the Worker's parts", () => {
	// A rule over files that do not exist passes by matching nothing: a renamed folder would disarm it
	// without a word. So each part must hold code.
	it.each(Object.entries(PARTS))("include %s, with code in it", async (_part, { files }) => {
		const found = await files();
		expect(found.length).toBeGreaterThan(0);

		const sources = await Promise.allSettled(
			found.map((file) => readFile(join(root, file), "utf8")),
		);

		for (const source of sources) {
			expect(settledValue(source).trim()).not.toBe("");
		}
	});

	it("leave no code in src outside a part", async () => {
		const parted = new Set(
			(await Promise.all(Object.values(PARTS).map(({ files }) => files()))).flat(),
		);

		expect((await reader.modulesIn("src")).filter((file) => !parted.has(file))).toEqual([]);
	});

	it.each(Object.entries(PARTS))(
		"let %s import only its own files and the modules of ours it is built on",
		async (_part, part) => {
			expect(await offenders(part)).toEqual([]);
		},
	);

	it(`leave ${RELEASE} to the tests`, async () => {
		const files = await untested();
		expect(files.length).toBeGreaterThan(0);
		const found: Array<string> = [];

		const read = await Promise.allSettled(
			files.map(async (file) => ({ file, imports: await reader.importsOf(file) })),
		);

		for (const each of read) {
			const { file, imports } = settledValue(each);

			for (const one of imports) {
				if (one.specifier === undefined || allows([RELEASE], one.specifier)) {
					found.push(`${file}:${one.line} imports ${named(one)}`);
				}
			}
		}

		expect(found).toEqual([]);
	});

	it(`write nothing to the console in src, leaving every line to ${LOG}`, async () => {
		const files = await reader.modulesIn("src");
		expect(files.length).toBeGreaterThan(0);
		const found: Array<string> = [];

		const read = await Promise.allSettled(
			files.map(async (file) => ({ file, source: await readFile(join(root, file), "utf8") })),
		);

		for (const each of read) {
			const { file, source } = settledValue(each);

			if (/\bconsole\b/.test(codeOf(source))) {
				found.push(file);
			}
		}

		expect(found).toEqual([]);
	});
});
