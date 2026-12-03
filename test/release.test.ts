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
	version: "0.8.2",
	commit: "6e74239aee66569117c4ce22f1212d89b1cc21d8",
	manifest: "d8942e6763ba5d7afa72b3b16af6f9056ce40612a910933f7110762df9e5855f",
};

/** The UI line's release. */
export const UI_RELEASE: Pin = {
	version: "0.8.2",
	commit: "8e622c9e55040cb63f10f7c783614bd4a7efd6a9",
	manifest: "b257073175038d3d6fdf3c636093a859e75939f7f0d1ae9554cf1c0bd8213cb1",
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
