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
	version: "0.8.0",
	commit: "b9cff2d1053f1705514305442bca191123e39cb7",
	manifest: "e696675f2dc42c22fbf97b6df38c458a6e445fa8a8db7165d5a643ce27c7256b",
};

/** The UI line's release. */
export const UI_RELEASE: Pin = {
	version: "0.8.0",
	commit: "75f99320741a59010853917e52c87e16e7d2730b",
	manifest: "78b427412f662b962e9f0e8ac18e7cb451b3c165007a4230e99b8973e60a5b86",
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
