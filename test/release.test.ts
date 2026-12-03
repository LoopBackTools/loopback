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
	version: "0.8.1",
	commit: "6b939b5fae6a0e8879fc428a461437a5fc6d65fa",
	manifest: "8dcbd7836cd518bbbc2699bf9507a064af397997d7791a43203a8ade08b286c3",
};

/** The UI line's release. */
export const UI_RELEASE: Pin = {
	version: "0.8.1",
	commit: "c4c093f20d1dbed8aed462f923201db5bc169742",
	manifest: "7f17dfb028f962167fef3b5e6cb3e027bc6b57bf1ee9ebc87fddc1b1630659cc",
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
