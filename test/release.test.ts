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
	version: "0.8.6",
	commit: "0f976718b84553eba3a198f703f9fd29cb419aa4",
	manifest: "4d3d62c4bb40fa08a3678452f8f80a4f5c3726845740b76a4a6965b63e8f8e78",
};

/** The UI line's release. */
export const UI_RELEASE: Pin = {
	version: "0.8.6",
	commit: "723675bf6967c8b7df8455ce1b7e67ef4bbd4319",
	manifest: "f189e5b7f0a947bbe496d4c18bf9330bac0a25f86710924ad229ef4f83e40caf",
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
