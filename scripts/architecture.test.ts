import { readdir, readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { init, parse } from "es-module-lexer";
import { describe, expect, it } from "vitest";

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
 * the edge's have. The release check is for tests only. These rules read the source; tests may
 * import what they test.
 */

const root = resolve(import.meta.dirname, "..");

/** Code a part can hold: TypeScript, JSX, and JavaScript a file may be written in instead. */
const SOURCE = /\.(ts|tsx|js|mjs)$/;

/** Every source file under a folder, relative to the repo, leaving out installed packages. */
const filesIn = async (folder: string): Promise<Array<string>> =>
	(await readdir(join(root, folder), { recursive: true }))
		.filter(
			(name) =>
				SOURCE.test(name) && !name.endsWith(".d.ts") && !name.split("/").includes("node_modules"),
		)
		.map((name) => join(folder, name));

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
		files: () => filesIn("src/web"),
		holds: (path) => path.startsWith("src/web/"),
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

/**
 * The modules a file names, read by a JavaScript lexer from the file with TypeScript's own syntax
 * erased, type-only imports kept as imports: a type is a dependency too. JSX is erased with it, so
 * the lexer reads only the imports at the top of a `.tsx` file, and every `import("…")` of a named
 * module, wherever it is.
 */
const importsOf = async (file: string): Promise<Array<string>> => {
	await init();
	const source = await readFile(join(root, file), "utf8");

	const typesAsValues = source
		.replaceAll(/\bimport\s+type\s+(?=[{*]|[\w$]+\s+from\b)/g, "import ")
		.replaceAll(/\bexport\s+type\s+(?=[{*])/g, "export ");

	const imports = file.endsWith(".tsx")
		? (
				typesAsValues.match(
					/^(?:import|export)\b[^;]*?\bfrom\s+["'][^"']+["'];?|^import\s+["'][^"']+["'];?/gm,
				) ?? []
			).join("\n")
		: typesAsValues;

	const read = parse(stripTypeScriptTypes(imports, { mode: "strip" }))[0].flatMap((entry) =>
		entry.specifier === undefined || entry.specifier === null ? [] : [entry.specifier],
	);

	const dynamic = file.endsWith(".tsx")
		? [...source.matchAll(/import\(\s*["']([^"']+)["']/g)].flatMap(([, specifier]) =>
				specifier === undefined ? [] : [specifier],
			)
		: [];

	return [...read, ...dynamic];
};

/** Where a relative import in `file` leads, relative to the repo. */
const target = (file: string, specifier: string) =>
	relative(root, resolve(root, dirname(file), specifier));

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

/** Every import in a part that its rule refuses, as `"<file> imports <module>"`. */
const offenders = async ({ files, holds, allowed }: Part) => {
	const found: Array<string> = [];

	const read = await Promise.allSettled(
		(await files()).map(async (file) => ({ file, specifiers: await importsOf(file) })),
	);

	for (const each of read) {
		const { file, specifiers } = settledValue(each);

		for (const specifier of specifiers) {
			if (specifier.startsWith(".")) {
				if (!holds(target(file, specifier))) {
					found.push(`${file} imports ${specifier}, outside its part`);
				}
			} else if (specifier.startsWith("@loopbacktools/") && !allows(allowed, specifier)) {
				found.push(`${file} imports ${specifier}`);
			}
		}
	}

	return found;
};

/** Where code that isn't a test lives: the Worker, its scripts, the integrations, and the root's configs. */
const untested = async () => [
	...(await filesIn("src")),
	...(await filesIn("scripts")).filter((file) => !/\.test\.(ts|tsx|js|mjs)$/.test(file)),
	...(await filesIn("integrations")).filter((file) => !file.split("/").includes("test")),
	...(await readdir(root)).filter((name) => SOURCE.test(name)),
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

		expect((await filesIn("src")).filter((file) => !parted.has(file))).toEqual([]);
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
			files.map(async (file) => ({ file, specifiers: await importsOf(file) })),
		);

		for (const each of read) {
			const { file, specifiers } = settledValue(each);

			for (const specifier of specifiers) {
				if (allows([RELEASE], specifier)) {
					found.push(`${file} imports ${specifier}`);
				}
			}
		}

		expect(found).toEqual([]);
	});

	it(`write nothing to the console in src, leaving every line to ${LOG}`, async () => {
		const files = await filesIn("src");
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
