import { describe, expect, it } from "vitest";
import { beyondChecksums, lockedChecksums, ourReleases, staleChecksums } from "./checksums.ts";

const ours = new Set(["@loopbacktools/server@0.8.0"]);

/** A lockfile with our server and one other package, each with the checksum given. */
const lockfile = (server: string, other: string, version = "1.0.0") =>
	[
		"lockfileVersion: '9.0'",
		"",
		"importers:",
		"",
		"  .:",
		"    devDependencies:",
		"      '@loopbacktools/server':",
		"        specifier: 0.8.0",
		"        version: 0.8.0",
		"",
		"packages:",
		"",
		"  '@loopbacktools/server@0.8.0':",
		`    resolution: {integrity: sha512-${server}==}`,
		"",
		`  other@${version}:`,
		`    resolution: {integrity: sha512-${other}==}`,
		"",
	].join("\n");

describe("a lockfile whose checksums were taken again", () => {
	it("passes when only our release's checksum moved", () => {
		expect(beyondChecksums(lockfile("AAAA", "BBBB"), lockfile("CCCC", "BBBB"), ours)).toEqual([]);
	});

	it("passes when nothing moved", () => {
		expect(beyondChecksums(lockfile("AAAA", "BBBB"), lockfile("AAAA", "BBBB"), ours)).toEqual([]);
	});

	it("is refused when another package's checksum moved", () => {
		expect(beyondChecksums(lockfile("AAAA", "BBBB"), lockfile("AAAA", "DDDD"), ours)).toEqual([
			"line 17: " +
				"    resolution: {integrity: sha512-BBBB==} → " +
				"    resolution: {integrity: sha512-DDDD==}",
		]);
	});

	it("is refused when any other line moved", () => {
		expect(
			beyondChecksums(lockfile("AAAA", "BBBB"), lockfile("CCCC", "BBBB", "1.0.1"), ours),
		).toHaveLength(1);
	});

	it("is refused when a line came or went", () => {
		expect(
			beyondChecksums(lockfile("AAAA", "BBBB"), `${lockfile("AAAA", "BBBB")}\nmore:`, ours),
		).toEqual(["the lockfile went from 18 lines to 19"]);
	});

	it("is refused for a release of ours package.json doesn't name", () => {
		expect(
			beyondChecksums(lockfile("AAAA", "BBBB"), lockfile("CCCC", "BBBB"), new Set()),
		).toHaveLength(1);
	});
});

describe("our releases, as package.json names them", () => {
	it("are those of our scope named by an exact version", () => {
		expect(
			ourReleases({
				dependencies: { "@loopbacktools/client": "0.8.0", effect: "4.1.4" },
				devDependencies: { "@loopbacktools/server": "0.8.0", "@loopbacktools/contract": "^0.8.0" },
			}),
		).toEqual(new Set(["@loopbacktools/client@0.8.0", "@loopbacktools/server@0.8.0"]));
	});
});

describe("the checksums the lockfile holds, against the registry's", () => {
	const locked = lockedChecksums(lockfile("AAAA", "BBBB"), ours);

	it("are read for our releases alone", () => {
		expect(locked).toEqual(new Map([["@loopbacktools/server@0.8.0", "sha512-AAAA=="]]));
	});

	it("are none stale when the registry publishes the same", () => {
		expect(staleChecksums(locked, locked, ours)).toEqual([]);
	});

	it("are stale when the registry publishes another, or the registry or the lockfile has none", () => {
		const other = new Map([["@loopbacktools/server@0.8.0", "sha512-CCCC=="]]);

		expect(staleChecksums(locked, other, ours)).toEqual([
			"@loopbacktools/server@0.8.0: the lockfile has sha512-AAAA==, the registry sha512-CCCC==",
		]);
		expect(staleChecksums(locked, new Map(), ours)).toHaveLength(1);
		expect(staleChecksums(new Map(), other, ours)).toHaveLength(1);
		expect(staleChecksums(new Map(), new Map(), ours)).toHaveLength(1);
	});
});
