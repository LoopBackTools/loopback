/**
 * Takes the lockfile's checksums of our releases again from npm, once they are published there, and
 * refuses any other change to the lockfile (./checksums.ts):
 *
 *     node scripts/refresh-checksums.ts
 *
 * Run by node, not as a package script: pnpm checks the install before it runs one, and refuses the
 * very checksums this takes again.
 *
 * A lockfile made before a release was on npm, against the same release packed elsewhere, locks
 * checksums npm's tarballs don't have, and `pnpm install --frozen-lockfile` refuses them. This
 * refreshes those alone, then runs the release check, which holds the install to the release's pin,
 * file by file, and the typecheck. Our releases must come from npm itself: a registry of ours set for
 * the scope (a local one, for testing) is refused, unless `RELEASE_REGISTRY` names it for a rehearsal.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { beyondChecksums, lockedChecksums, ourReleases, staleChecksums } from "./checksums.ts";
import type { Manifest } from "./checksums.ts";
import { RELEASE_CHECK_TIMEOUT_MS } from "./release-check.ts";

const root = resolve(import.meta.dirname, "..");
const lockfile = resolve(root, "pnpm-lock.yaml");

/**
 * Where our releases must come from: npm, or, to rehearse a refresh against a local registry holding
 * the release, the one `RELEASE_REGISTRY` names.
 */
const NPM = process.env["RELEASE_REGISTRY"] ?? "https://registry.npmjs.org/";

/** What a registry answers for a package: each version, and its tarball's checksum. */
interface Published {
	readonly versions: Readonly<
		Record<string, { readonly dist: { readonly integrity?: string } } | undefined>
	>;
}

/** Says why the refresh stopped, and stops it. */
const refuse = (why: string): never => {
	process.stderr.write(`release:checksums: ${why}\n`);
	process.exit(1);
};

/** Runs pnpm in the repository, its output the person's, and stops on a failure. */
const pnpm = (args: ReadonlyArray<string>) => {
	const ran = spawnSync("pnpm", args, { cwd: root, stdio: "inherit" });

	if (ran.status !== 0) {
		refuse(`pnpm ${args.join(" ")} failed`);
	}
};

const scope = spawnSync("pnpm", ["config", "get", "@loopbacktools:registry"], {
	cwd: root,
	encoding: "utf8",
});

const registry = scope.stdout.trim();

if (registry !== "" && registry !== "undefined" && registry !== NPM) {
	refuse(`@loopbacktools comes from ${registry}, not npm (${NPM}): remove that setting first`);
}

const before = readFileSync(lockfile, "utf8");

// SAFETY: package.json is the repository's own manifest, its dependencies named by version.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the repository's package.json, read as this shape; checking it would add a refusal.
const manifest = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")) as Manifest;
const ours = ourReleases(manifest);

// With node_modules there, pnpm finds the install up to date and asks the registry nothing.
rmSync(resolve(root, "node_modules"), { recursive: true, force: true });

pnpm(["install", "--update-checksums"]);

const after = readFileSync(lockfile, "utf8");

const beyond = beyondChecksums(before, after, ours);

if (beyond.length > 0) {
	refuse(
		`the lockfile changed beyond our releases' checksums; undo it with \`git restore pnpm-lock.yaml\`:\n${beyond.join("\n")}`,
	);
}

/** The checksum the registry publishes for one of ours, if it publishes one. */
const publishedFor = async (key: string): Promise<ReadonlyArray<readonly [string, string]>> => {
	const at = key.lastIndexOf("@");
	const answer = await fetch(`${NPM}${encodeURIComponent(key.slice(0, at))}`);

	if (!answer.ok) {
		return [];
	}

	// SAFETY: the registry's own answer for a package, its versions by number.
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- read as this shape; a missing version is refused as stale.
	const { versions } = (await answer.json()) as Published;
	const integrity = versions[key.slice(at + 1)]?.dist.integrity;

	return integrity === undefined ? [] : [[key, integrity]];
};

const published = new Map((await Promise.all([...ours].map(publishedFor))).flat());
const stale = staleChecksums(lockedChecksums(after, ours), published, ours);

if (stale.length > 0) {
	refuse(`the lockfile doesn't have the registry's checksums:\n${stale.join("\n")}`);
}

process.stdout.write(
	before === after
		? "release:checksums: the lockfile already has npm's checksums.\n"
		: "release:checksums: our releases' checksums are npm's now, and nothing else changed.\n",
);

pnpm([
	"vitest",
	"run",
	"--project",
	"node",
	`--testTimeout=${RELEASE_CHECK_TIMEOUT_MS}`,
	"test/release.test.ts",
]);

pnpm(["typecheck"]);
