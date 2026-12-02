import { describe, expect, it } from "vitest";
import type { JsonObject } from "./json.ts";
import { releaseVerdict } from "./release-check.ts";

/** A vitest json report of one test file: the file's own status and message, and its tests. */
const report = (
	tests: ReadonlyArray<{ readonly status: string; readonly failureMessages?: Array<string> }>,
	file: { readonly status?: string; readonly message?: string } = {},
): JsonObject => ({
	testResults: [
		{
			name: "test/release.test.ts",
			status: file.status ?? "passed",
			message: file.message ?? "",
			assertionResults: tests.map((test) => ({
				status: test.status,
				failureMessages: test.failureMessages ?? [],
			})),
		},
	],
});

describe("the release check's verdict", () => {
	it("is the release only when it exits 0 and every test it ran passed", () => {
		expect(releaseVerdict(0, report([{ status: "passed" }]))).toEqual({ kind: "release" });
	});

	it.each([
		["no report", 0, undefined],
		["an empty report", 0, {}],
		["a report with no tests", 0, { testResults: [] }],
		["a file that ran no test", 0, report([])],
		["a passing report but a failed exit", 1, report([{ status: "passed" }])],
		["a passing report but a signal", null, report([{ status: "passed" }])],
	] as const)("is no run for %s", (_, status, written) => {
		expect(releaseVerdict(status, written)).toEqual({ kind: "didNotRun" });
	});

	it.each(["skipped", "todo", "pending"])("is no release for a test that was %s", (status) => {
		expect(releaseVerdict(0, report([{ status }])).kind).not.toBe("release");
	});

	it("is out of time only on vitest's own timeout line", () => {
		expect(
			releaseVerdict(
				1,
				report([
					{ status: "failed", failureMessages: ["Error: Test timed out in 120000ms.\nIf this…"] },
				]),
			),
		).toEqual({ kind: "timedOut" });
		expect(
			releaseVerdict(
				1,
				report([
					{
						status: "failed",
						failureMessages: [
							"AssertionError: expected [ 'Test timed out in 5ms.js differs' ] to deeply equal []",
						],
					},
				]),
			).kind,
		).toBe("differs");
	});

	it("is an install that differs, in the file's own words, when the check can't load", () => {
		expect(
			releaseVerdict(
				1,
				report([], {
					status: "failed",
					message: "Cannot find package '@loopbacktools/server' imported from test/release.test.ts",
				}),
			),
		).toEqual({
			kind: "differs",
			said: "Cannot find package '@loopbacktools/server' imported from test/release.test.ts",
		});
	});
});
