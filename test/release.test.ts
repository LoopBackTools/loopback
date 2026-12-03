import { resolve } from "node:path";
import { checkReleases, readRelease, releaseOf } from "@loopbacktools/server/release";
import type { Pin } from "@loopbacktools/server/release";
import { describe, expect, it } from "vitest";
import { RELEASE_CHECK_TIMEOUT_MS } from "../scripts/release-check.ts";

/**
 * This Worker runs two release lines, installed from npm at the exact versions package.json names:
 * the server line (`@loopbacktools/contract`, `server` and `client`) and the UI line
 * (`@loopbacktools/inbox` and `app`). The install is held to both, file by file, and to each
 * release's pin: the version, the commit published and the sha256 of the release's manifest, as the
 * release's notes print it. A version alone can't say which bytes it is; the pin can. Moving to
 * another release changes its versions in package.json and its pin here together.
 */

const root = resolve(import.meta.dirname, "..");

/** The server line's release. */
export const SERVER_RELEASE: Pin = {
	version: "0.8.4",
	commit: "52a8c0c48eeb50e57b90a4c6fb5947a8a52fea21",
	manifest: "ae4b172a56035cbeaecf860a870bfed2fe62152954b23e88d175029d1be27052",
};

/** The UI line's release. */
export const UI_RELEASE: Pin = {
	version: "0.8.4",
	commit: "59fa89900e0ec7ee9543700470d5da7f69e461ee",
	manifest: "6f2832a874cbcd2142bad50d543adbf2f6225cbda0bbaae20842a569590e2a3d",
};

describe("the release this Worker runs", () => {
	// It reads every file of the packages installed, which a busy machine slows (scripts/release-check.ts).
	it(
		"the install is the server's and the UI's release",
		async () => {
			// Both lines in one call: a line left out is named by the check, not left unchecked. The UI
			// line is read from the copy of the app this Worker imports, from the repo root.
			expect(
				await checkReleases(root, [
					{ release: readRelease(), pin: SERVER_RELEASE },
					{ release: releaseOf(root, "@loopbacktools/app"), pin: UI_RELEASE },
				]),
			).toEqual([]);
		},
		RELEASE_CHECK_TIMEOUT_MS,
	);
});
