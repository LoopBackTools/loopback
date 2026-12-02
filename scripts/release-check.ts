/**
 * The release check as the deploy runs it: test/release.test.ts, in the node project, spawned so only
 * the tests import `@loopbacktools/server/release`, with vitest's json reporter written to a file
 * the deploy reads, so it tells an install that differs from its pins apart from a check that ran out
 * of time or never ran.
 */
import { Predicate } from "effect";
import type { Json, JsonObject } from "./json.ts";

/**
 * How long the check may take. It reads every file of the five installed packages, which took 0.7 s
 * to 6.3 s on one machine whose load average ran from 50 to 110 (measured 2026-12-02): vitest's
 * default of 5 s refused a correct install. Twenty times the slowest run holds on a busy machine and
 * still ends a check that has hung. test/release.test.ts takes the same limit, so the full test suite
 * holds it too.
 */
export const RELEASE_CHECK_TIMEOUT_MS = 120_000;

/** vitest's arguments for the check, its json report written to `report`. */
export const releaseCheckArgs = (report: string): ReadonlyArray<string> => [
	"run",
	"--project",
	"node",
	`--testTimeout=${RELEASE_CHECK_TIMEOUT_MS}`,
	"--reporter=json",
	`--outputFile.json=${report}`,
	"test/release.test.ts",
];

/** What the check found: the release, an install that differs (in its words), out of time, or no run. */
export type ReleaseVerdict =
	| { readonly kind: "release" }
	| { readonly kind: "differs"; readonly said: string }
	| { readonly kind: "timedOut" }
	| { readonly kind: "didNotRun" };

/** vitest's words for a test that ran out of time, as the line its failure starts with. */
const TIMED_OUT = /^Error: Test timed out in \d+ms\./m;

/** Whether a JSON value is an object, its fields read by name. */
const isRecord = (value: Json | undefined): value is JsonObject =>
	Predicate.isObject(value) && !Array.isArray(value);

/** The objects in a JSON array, or none. */
const objectsIn = (value: Json | undefined): ReadonlyArray<JsonObject> =>
	Array.isArray(value) ? value.filter(isRecord) : [];

/** The strings in a JSON array, or none. */
const stringsIn = (value: Json | undefined): ReadonlyArray<string> =>
	Array.isArray(value) ? value.filter(Predicate.isString) : [];

/**
 * The check's verdict, from its exit status and the json report it wrote (`undefined` when it wrote
 * none). It is the release only when the run exits 0 and every test it ran passed: a test skipped or
 * left to do is no pass. A failed test is out of time when vitest's own timeout line says so, and
 * otherwise an install that differs, in the check's own words; so is a test file that failed to load,
 * as a stale install's does, in the error it gave. Anything else, no report or nothing failed but
 * nothing passed, is a check that didn't run.
 */
export const releaseVerdict = (status: number | null, report: Json | undefined): ReleaseVerdict => {
	const files = isRecord(report) ? objectsIn(report["testResults"]) : [];
	const results = files.flatMap((file) => objectsIn(file["assertionResults"]));
	const failed = results.filter((result) => result["status"] === "failed");
	const messages = failed.flatMap((result) => stringsIn(result["failureMessages"]));

	// A file that failed before any test ran says why in its own message, and in no test's.
	const unloaded = files.flatMap((file) =>
		file["status"] === "failed" && Predicate.isString(file["message"]) && file["message"] !== ""
			? [file["message"]]
			: [],
	);

	if (
		status === 0 &&
		results.length > 0 &&
		results.every((result) => result["status"] === "passed")
	) {
		return { kind: "release" };
	}

	if (failed.length === 0) {
		return unloaded.length === 0
			? { kind: "didNotRun" }
			: { kind: "differs", said: unloaded.join("\n") };
	}

	if (messages.some((message) => TIMED_OUT.test(message))) {
		return { kind: "timedOut" };
	}

	return { kind: "differs", said: messages.join("\n") };
};
