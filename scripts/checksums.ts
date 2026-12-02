/**
 * What may change when the lockfile's checksums are taken again from npm (`pnpm install
 * --update-checksums`): the checksum of a release of ours that package.json names exactly, and
 * nothing else. A release is packed again where it is published, so npm's tarball of a version can
 * differ in its bytes, and so its checksum, from the one the lockfile was made against, while its
 * files, which the release's pin holds, are the same. Any other line that moves is a change no one
 * asked for, and refused.
 */

/** A package's checksum line in the lockfile: `    resolution: {integrity: sha512-…}`. */
const CHECKSUM = /^ {4}resolution: \{integrity: sha512-[A-Za-z0-9+/]+={0,2}\}$/;

/** A package's key under `packages:`, two spaces in: `  '@loopbacktools/server@0.8.0':`. */
const KEY = /^ {2}'?([^\s']+?)'?:$/;

/** The scope our releases are published under. */
const OURS = "@loopbacktools/";

/** What package.json names its dependencies by. */
export interface Manifest {
	readonly dependencies?: Readonly<Record<string, string>>;
	readonly devDependencies?: Readonly<Record<string, string>>;
}

/**
 * Our releases package.json names, as the lockfile keys them (`@loopbacktools/server@0.8.0`), from
 * its dependencies and devDependencies: only those named by an exact version, as a range names no
 * one release.
 */
export const ourReleases = (manifest: Manifest): ReadonlySet<string> =>
	new Set(
		[
			...Object.entries(manifest.dependencies ?? {}),
			...Object.entries(manifest.devDependencies ?? {}),
		].flatMap(([name, version]) =>
			name.startsWith(OURS) && /^\d+\.\d+\.\d+$/.test(version) ? [`${name}@${version}`] : [],
		),
	);

/**
 * Each line that changed between two lockfiles other than the checksum of one of `ours`, said as
 * its number, what it was and what it is: none when only those checksums moved.
 */
export const beyondChecksums = (
	before: string,
	after: string,
	ours: ReadonlySet<string>,
): ReadonlyArray<string> => {
	const was = before.split("\n");
	const now = after.split("\n");

	if (was.length !== now.length) {
		return [`the lockfile went from ${was.length} lines to ${now.length}`];
	}

	const found: Array<string> = [];
	let section = "";
	let key: string | undefined;

	for (const [index, line] of now.entries()) {
		if (/^\S/.test(line)) {
			section = line;
			key = undefined;
		}

		key = KEY.exec(line)?.[1] ?? key;

		const old = was[index] ?? "";

		if (line === old) {
			continue;
		}

		const checksumOfOurs =
			section === "packages:" &&
			key !== undefined &&
			ours.has(key) &&
			CHECKSUM.test(old) &&
			CHECKSUM.test(line);

		if (!checksumOfOurs) {
			found.push(`line ${index + 1}: ${old} → ${line}`);
		}
	}

	return found;
};

/** The checksum the lockfile holds for each of `ours` it has, by its key there. */
export const lockedChecksums = (
	lockfile: string,
	ours: ReadonlySet<string>,
): ReadonlyMap<string, string> => {
	const found = new Map<string, string>();
	let section = "";
	let key: string | undefined;

	for (const line of lockfile.split("\n")) {
		if (/^\S/.test(line)) {
			section = line;
			key = undefined;
		}

		key = KEY.exec(line)?.[1] ?? key;

		if (section === "packages:" && key !== undefined && ours.has(key) && CHECKSUM.test(line)) {
			found.set(key, line.slice(line.indexOf("sha512-"), line.lastIndexOf("}")));
		}
	}

	return found;
};

/**
 * Each of `ours` whose checksum in the lockfile isn't the one the registry publishes, said in words:
 * none when every one is.
 */
export const staleChecksums = (
	locked: ReadonlyMap<string, string>,
	published: ReadonlyMap<string, string>,
	ours: ReadonlySet<string>,
): ReadonlyArray<string> =>
	[...ours].flatMap((key) => {
		const lock = locked.get(key);
		const registry = published.get(key);

		return lock !== undefined && lock === registry
			? []
			: [`${key}: the lockfile has ${lock ?? "none"}, the registry ${registry ?? "none"}`];
	});
