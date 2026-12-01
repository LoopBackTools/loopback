// The Worker the tests run against: src/worker.ts, as a deployment runs it, the core in-process and
// no binding to it. Its settings are the token gate's, with the inbox on the Worker's own origin; a
// project that tests another setting adds it (see vitest.config.ts). There are no assets: the tests
// call the Worker's routes, which run before any asset.
import { bindings, defineConfig, exports } from "cf/config";
// oxlint-disable-next-line import-x/no-namespace -- cf takes the Worker's entry module as this namespace import, the form it documents, and types the Worker's Env from it; a default import leaves Env untyped.
import * as entrypoint from "../../src/worker.ts" with { type: "cf-worker" };
import { TOKENS } from "./tokens.ts";

const name = "loopback-test";

export default defineConfig({
	worker: {
		name,
		entrypoint,
		compatibilityDate: "2026-10-19",
		compatibilityFlags: ["nodejs_compat", "enable_request_signal"],
		env: {
			FILES: bindings.r2({ name }),
			CF_VERSION_METADATA: bindings.versionMetadata(),
			LOOPBACK_TOKENS: bindings.text(JSON.stringify(TOKENS)),
			LOOPBACK_PLAN: bindings.text("free"),
		},
		exports: {
			Space: exports.durableObject({ storage: "sqlite" }),
			Person: exports.durableObject({ storage: "sqlite" }),
			Room: exports.durableObject({ storage: "sqlite" }),
		},
	},
});
