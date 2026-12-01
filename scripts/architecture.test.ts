import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ImportReader, MODULE, within } from "../tools/architecture/imports.ts";
import type { Import } from "../tools/architecture/imports.ts";

/**
 * This repository is one Worker, made of two parts, each built on our packages and on nothing of the
 * other's, with the scripts that deploy and run it and the Claude Code plugin beside it:
 *
 *     src/worker.ts, settings.ts        →  @loopbacktools/server/edge, /core, /log
 *     src/web                           →  @loopbacktools/app, inbox, client, contract
 *     scripts, without their tests      →  @loopbacktools/server/edge, contract; /rpc's types
 *     scripts/remove-person, its Worker →  @loopbacktools/server/rpc's types alone
 *     the plugin's hooks                →  nothing of ours: Claude Code runs them without node_modules
 *     the plugin's scripts              →  @loopbacktools/server/edge, contract
 *
 * The composition is the Worker's own settings in front of the server's edge and core; the web inbox
 * is our app, signed in with this deployment's token. Nothing in src writes to the console: a line
 * the Worker writes goes through the server's log helper, so it has the one shape the core's and
 * the edge's have. The release check is for tests only. Imports are read through the reader every
 * repository shares (tools/architecture), so a path is judged by where it leads, and every module a
 * file names is seen, a type's included.
 *
 * Every file, tests and configs included, imports our packages only by what they publish: a
 * package's root, or the root with a key of its `exports` map. Never a path inside one, such as
 * `@loopbacktools/server/src/core/index.ts`, which only a type check refuses today, and only while no
 * package publishes `./*`. Tests may import any published module of what they test.
 */

const root = resolve(import.meta.dirname, "..");

const reader = new ImportReader(root);

afterAll(() => {
	reader.close();
});

/**
 * A part of the repository: its files, whether a path is inside it, which is where its relative
 * imports may lead, the modules of ours it may import, and those it may import for their types alone.
 */
interface Part {
	readonly files: () => Promise<ReadonlyArray<string>>;
	readonly holds: (path: string) => boolean;
	readonly allowed: ReadonlyArray<string>;
	readonly types?: ReadonlyArray<string>;
}

const COMPOSITION = ["src/worker.ts", "src/settings.ts"] as const;

/** A test, by its name: `*.test.<extension>`, for any extension a module can have. */
const TEST = /\.test\.[^./]+$/;

const REMOVE_PERSON = "scripts/remove-person";

const PLUGIN_HOOKS = "integrations/claude-code/hooks";

const PLUGIN_SCRIPTS = "integrations/claude-code/scripts";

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
	"the scripts, without their tests (scripts)": {
		files: async () =>
			(await reader.modulesIn("scripts")).filter(
				(file) => !TEST.test(file) && !within(file, REMOVE_PERSON),
			),
		// A script deploys the Worker with its settings, and runs remove-person's Worker by its header.
		holds: (path) => within(path, "scripts") || path === "src/settings.ts",
		allowed: ["@loopbacktools/server/edge", "@loopbacktools/contract"],
		types: ["@loopbacktools/server/rpc"],
	},
	"remove-person's Worker (scripts/remove-person)": {
		files: () => reader.modulesIn(REMOVE_PERSON),
		holds: (path) => within(path, REMOVE_PERSON),
		allowed: [],
		types: ["@loopbacktools/server/rpc"],
	},
	"the plugin's hooks (integrations/claude-code/hooks)": {
		files: () => reader.modulesIn(PLUGIN_HOOKS),
		holds: (path) => within(path, PLUGIN_HOOKS),
		allowed: [],
	},
	"the plugin's scripts (integrations/claude-code/scripts)": {
		files: () => reader.modulesIn(PLUGIN_SCRIPTS),
		holds: (path) => within(path, PLUGIN_SCRIPTS),
		allowed: ["@loopbacktools/server/edge", "@loopbacktools/contract"],
	},
} satisfies Readonly<Record<string, Part>>;

/** Our packages' names begin so. */
const OURS = "@loopbacktools/";

/** The package a specifier names: `@loopbacktools/server` of `@loopbacktools/server/edge`. */
const packageOf = (specifier: string) => specifier.split("/").slice(0, 2).join("/");

/** What a package's manifest says it publishes, as this rule reads it. */
interface Manifest {
	/** Each entry's file, or its files by condition (`types`, `default`). */
	readonly exports?: Readonly<Record<string, string | Readonly<Record<string, string>>>>;
}

const entries = new Map<string, Promise<ReadonlySet<string>>>();

/**
 * What one of our packages publishes, as specifiers: its root for `.`, and the root with each other
 * key of its `exports` map, read from the package installed at the root. A package that isn't
 * installed throws, and one that publishes nothing is refused: a rule over no entries would pass.
 */
const publishedBy = (name: string): Promise<ReadonlySet<string>> => {
	const known = entries.get(name);

	if (known !== undefined) {
		return known;
	}

	const read = readFile(join(root, "node_modules", name, "package.json"), "utf8").then((text) => {
		// SAFETY: an installed package's manifest is JSON, and this reads only its `exports` map.
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a package's manifest, read as the one field this rule needs; checking it would add a refusal.
		const keys = Object.keys((JSON.parse(text) as Manifest).exports ?? {});

		if (keys.length === 0) {
			throw new Error(`${name} publishes nothing in its exports map, so no rule can name it.`);
		}

		return new Set(keys.map((key) => (key === "." ? name : `${name}/${key.replace(/^\.\//, "")}`)));
	});

	entries.set(name, read);

	return read;
};

/**
 * What the packages of ours that `specifiers` name publish, all together: a specifier of ours is
 * published when it is in this set, and never when it is a path inside its package.
 */
const publishedFor = async (specifiers: ReadonlyArray<string>): Promise<ReadonlySet<string>> => {
	const names = new Set(
		specifiers.flatMap((specifier) => (specifier.startsWith(OURS) ? [packageOf(specifier)] : [])),
	);

	const sets = await Promise.all([...names].map(publishedBy));

	return new Set(sets.flatMap((set) => [...set]));
};

/** Every module a list of imports names by its specifier. */
const specifiersOf = (imports: ReadonlyArray<Import>) =>
	imports.flatMap(({ specifier }) => (specifier === undefined ? [] : [specifier]));

/**
 * Whether `specifier`, which its package publishes, is one of `allowed`: the module itself, or, where
 * `allowed` names a package's root, any module that package publishes. A subpath allows only itself:
 * `@loopbacktools/server/edge` allows neither `@loopbacktools/server` nor
 * `@loopbacktools/server/release`.
 */
const allows = (allowed: ReadonlyArray<string>, specifier: string) =>
	allowed.some(
		(module) =>
			specifier === module || (module === packageOf(module) && packageOf(specifier) === module),
	);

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
 * leads outside the part, a module of ours it isn't built on (or names for more than the types it
 * may take), a path inside one of our packages, or one only the running code names.
 */
const offenders = async ({ files, holds, allowed, types = [] }: Part) => {
	const found: Array<string> = [];

	const read = (
		await Promise.allSettled(
			(await files()).map(async (file) => ({ file, imports: await reader.importsOf(file) })),
		)
	).map(settledValue);

	const published = await publishedFor(read.flatMap(({ imports }) => specifiersOf(imports)));

	for (const { file, imports } of read) {
		for (const one of imports) {
			const { specifier, target, loading } = one;

			if (target !== undefined) {
				if (!holds(target)) {
					found.push(`${file}:${one.line} imports ${named(one)}, outside its part`);
				}
			} else if (specifier === undefined) {
				found.push(`${file}:${one.line} imports ${named(one)}`);
			} else if (
				specifier.startsWith(OURS) &&
				(!published.has(specifier) ||
					!(allows(allowed, specifier) || (loading === "type" && allows(types, specifier))))
			) {
				found.push(`${file}:${one.line} imports ${named(one)}`);
			}
		}
	}

	return found;
};

/** Where code that isn't a test lives: the Worker, its scripts, the integrations, and the root's configs. */
const untested = async () => [
	...(await reader.modulesIn("src")),
	...(await reader.modulesIn("scripts")).filter((file) => !TEST.test(file)),
	...(await reader.modulesIn("integrations")).filter((file) => !file.split("/").includes("test")),
	...(await readdir(root)).filter((name) => MODULE.test(name)),
];

/** Every module of the repository: its code, its tests, the plugin's, and the root's configs. */
const everywhere = async () => [
	...(await reader.modulesIn("src")),
	...(await reader.modulesIn("scripts")),
	...(await reader.modulesIn("integrations")),
	...(await reader.modulesIn("test")),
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

	// A part that names a module its package doesn't publish would allow nothing by that name, and pass.
	it.each(Object.entries(PARTS))(
		"name for %s only modules our packages publish",
		async (_part, part: Part) => {
			const modules = [...part.allowed, ...(part.types ?? [])];
			const published = await publishedFor(modules);

			expect(modules.filter((module) => !published.has(module))).toEqual([]);
		},
	);

	it("let every file, tests and configs included, import our packages only by what they publish", async () => {
		const files = await everywhere();
		expect(files.length).toBeGreaterThan(0);

		const read = (
			await Promise.allSettled(
				files.map(async (file) => ({ file, imports: await reader.importsOf(file) })),
			)
		).map(settledValue);

		const published = await publishedFor(read.flatMap(({ imports }) => specifiersOf(imports)));

		const found = read.flatMap(({ file, imports }) =>
			imports.flatMap(({ specifier, line }) =>
				specifier?.startsWith(OURS) === true && !published.has(specifier)
					? [`${file}:${line} imports ${specifier}`]
					: [],
			),
		);

		expect(found).toEqual([]);
	});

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
