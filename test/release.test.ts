import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { checkReleases, readRelease, releaseOf } from "@loopbacktools/server/release";
import type { Pin } from "@loopbacktools/server/release";
import { describe, expect, it } from "vitest";

/**
 * This Worker runs two release lines, each packed by its own repository and vendored into `vendor/`:
 * the server line (`@loopbacktools/contract`, `server` and `client`) and the UI line
 * (`@loopbacktools/inbox` and `app`). The install is held to both, file by file, and to the pins
 * `pnpm pack:release` printed for them, which `vendor/SOURCE` records once, a line per repository:
 * its name, the commit packed, and the pin as printed.
 */

const root = resolve(import.meta.dirname, "..");

const LINE =
	/^(?<repo>\S+) (?<packed>[0-9a-f]{40}) \{ version: "(?<version>[^"]+)", commit: "(?<commit>[0-9a-f]{40})", manifest: "(?<manifest>[0-9a-f]{64})" \}$/;

/** The pin `vendor/SOURCE` records for `repo`, which must be the commit it says was packed. */
const pinOf = (repo: string): Pin => {
	const lines = readFileSync(resolve(root, "vendor/SOURCE"), "utf8")
		.split("\n")
		.filter((line) => line.startsWith(`${repo} `));

	const [line, ...others] = lines;

	if (line === undefined || others.length > 0) {
		throw new Error(`vendor/SOURCE must have one line for ${repo}, not ${lines.length}`);
	}

	const fields = LINE.exec(line)?.groups;

	if (fields?.["version"] === undefined || fields["commit"] === undefined) {
		throw new Error(`vendor/SOURCE's line for ${repo} is not "<repo> <commit> <pin>": ${line}`);
	}

	if (fields["packed"] !== fields["commit"]) {
		throw new Error(`vendor/SOURCE's line for ${repo} names two commits: ${line}`);
	}

	return {
		version: fields["version"],
		commit: fields["commit"],
		manifest: fields["manifest"] ?? "",
	};
};

/** The server line's pin: vendor/SOURCE's `loopback-server` line. */
const SERVER_PIN = pinOf("loopback-server");

/** The UI line's pin: vendor/SOURCE's `loopback-ui` line. */
const UI_PIN = pinOf("loopback-ui");

describe("the release this Worker runs", () => {
	it("the install is the server's and the UI's release", async () => {
		// Both lines in one call: a line left out is named by the check, not left unchecked. The UI
		// line is read from the copy of the app this Worker imports, from the repo root.
		expect(
			await checkReleases(root, [
				{ release: readRelease(), pin: SERVER_PIN },
				{ release: releaseOf(root, "@loopbacktools/app"), pin: UI_PIN },
			]),
		).toEqual([]);
	});
});
