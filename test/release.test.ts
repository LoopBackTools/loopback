import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { checkReleases, readRelease, readSource, releaseOf } from "@loopbacktools/server/release";
import type { Pin } from "@loopbacktools/server/release";
import { describe, expect, it } from "vitest";

/**
 * This Worker runs two release lines, each packed by its own repository and vendored into `vendor/`:
 * the server line (`@loopbacktools/contract`, `server` and `client`) and the UI line
 * (`@loopbacktools/inbox` and `app`). The install is held to both, file by file, and to the pins
 * their packs printed, which `vendor/SOURCE` records once, a line per repository, as the server's
 * `readSource` reads them: its name, the commit packed, and the pin as printed.
 */

const root = resolve(import.meta.dirname, "..");

/** What `vendor/SOURCE` records, a line for each repository vendored. */
const vendored = readSource(readFileSync(resolve(root, "vendor/SOURCE"), "utf8"));

/** The pin `vendor/SOURCE` records for `repo`. */
const pinOf = (repo: string): Pin => {
	const line = vendored.find((each) => each.repo === repo);

	if (line === undefined) {
		throw new Error(`vendor/SOURCE has no line for ${repo}`);
	}

	return line.pin;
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
