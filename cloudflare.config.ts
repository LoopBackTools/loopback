import { inboxOriginOf, WORKER_FIRST } from "@loopbacktools/server/edge";
import { bindings, defineConfig, exports } from "cf/config";
import { deployedPlan, planNotice } from "./scripts/plan.ts";
// oxlint-disable-next-line import-x/no-namespace -- cf takes the Worker's entry module as this namespace import, the form it documents, and types the Worker's Env from it; a default import leaves Env untyped.
import * as entrypoint from "./src/worker.ts" with { type: "cf-worker" };

/**
 * `--mode cpu-check` deploys a separate copy, `<name>-cpu-check`, held to Workers Free's 10 ms of
 * CPU per request, to check a change fits the free plan before it ships (scripts/cpu-check.ts drives
 * it). Delete it afterwards, and empty and delete its bucket, `<name>-cpu-check-files` (README, "Free
 * or Paid").
 */
const CPU_CHECK = "cpu-check";

/**
 * The Workers plan the deployment runs on, from `LOOPBACK_PLAN` when it is deployed, read as the
 * Worker reads it (scripts/plan.ts): `paid` lets a blocking call wait until the reply; anything else
 * fits Workers Free's 10 ms of CPU per request (see "Free or Paid" in the README). The CPU check is
 * always for Free. A deploy that falls back to Free says so.
 */
const plan = (mode: string | undefined) => {
	if (mode === CPU_CHECK) {
		return "free";
	}

	const notice = mode === "development" ? undefined : planNotice(process.env["LOOPBACK_PLAN"]);

	if (notice !== undefined) {
		// oxlint-disable-next-line no-console -- the deployer's notice, on stderr as console writes it, which drops it quietly if stderr has closed.
		console.warn(notice);
	}

	return deployedPlan(process.env["LOOPBACK_PLAN"]);
};

/** The deployment's name: this Worker's. Deploy it with `pnpm run deploy`. */
const name = process.env["LOOPBACK_NAME"] || "loopback";

/**
 * The bucket the images are in, bound as `FILES`: the one the deploy names, which is the one the
 * deployment's current version already binds, so an upgrade keeps its images; else one provisioned
 * on its first deploy.
 */
const bucket = process.env["LOOPBACK_FILES_BUCKET"];

/**
 * Where the inbox is, when it isn't this Worker: the origin `LOOPBACK_INBOX_URL` names, which serves
 * the app's `/w/<space>` paths, read by the package's `inboxOriginOf` as the Worker reads it
 * (src/settings.ts, which the config can't import: test/dev.test.ts). Set, the Worker serves the API
 * alone, with no assets; unset or blank, it serves our inbox (`@loopbacktools/app`) as its assets,
 * and links to it on its own origin.
 */
const inbox = ((value: string | undefined): string | undefined => {
	try {
		return inboxOriginOf(value);
	} catch (error) {
		throw new Error(
			`LOOPBACK_INBOX_URL: ${error instanceof Error ? error.message : String(error)}`,
			{ cause: error },
		);
	}
})(process.env["LOOPBACK_INBOX_URL"]);

/** Whether `pattern` takes every path `other` does: `/x/*` takes everything under `/x/`. */
const covers = (pattern: string, other: string) =>
	pattern !== other && pattern.endsWith("/*") && other.startsWith(pattern.slice(0, -1));

/**
 * The paths the assets hand to the Worker before looking for a file: every path the edge serves, as
 * the server publishes them (`WORKER_FIRST`), so a path a later edge serves reaches it unedited; and
 * this deployment's own, everything under `/api/` and `/.well-known/`, so an API path the edge doesn't
 * serve, or a client probing for OAuth or any other metadata, gets the Worker's JSON 404, not the
 * inbox's page. A pattern one of those covers is left out, so the list names no path twice. Every
 * other path is the inbox.
 */
const workerFirst = [...WORKER_FIRST, "/api/*", "/.well-known/*"].filter(
	(pattern, _, all) => !all.some((other) => covers(other, pattern)),
);

/**
 * Who may use this Loopback. Tokens, `LOOPBACK_TOKENS`, unless the deploy's environment sets
 * `LOOPBACK_JWKS_URL`: then the JWT gate's settings, read from that environment on every deploy, as
 * `LOOPBACK_PLAN` is. None of them is a secret. The list is src/settings.ts's `JWT_SETTINGS`, which
 * test/config.test.ts holds it to, since the config can't import that file.
 */
const JWT_SETTINGS = [
	"LOOPBACK_JWKS_URL",
	"LOOPBACK_JWT_ISSUER",
	"LOOPBACK_JWT_AUDIENCE",
	"LOOPBACK_SPACE_CLAIM",
	"LOOPBACK_NAME_CLAIM",
	"LOOPBACK_KIND_CLAIM",
	"LOOPBACK_TOKEN_MAX_SECONDS",
	"LOOPBACK_AUTH_MAX_AGE_SECONDS",
] as const;

/**
 * Behind a login the Worker serves the API alone: the inbox it would serve signs in with a pasted
 * token, which a login's people don't have. These are src/settings.ts's `JWT_NEEDS_INBOX`, which the
 * deploy refuses with first and test/config.test.ts holds this to.
 */
if (process.env["LOOPBACK_JWKS_URL"] && inbox === undefined) {
	throw new Error(
		"LOOPBACK_INBOX_URL is not set; a JWT-gated deployment needs it. The inbox this Worker serves signs in with a pasted token, so behind a login the Worker serves the API alone, and links to your own inbox at the origin LOOPBACK_INBOX_URL names (docs/hosting.md).",
	);
}

const gate = process.env["LOOPBACK_JWKS_URL"]
	? Object.fromEntries(
			JWT_SETTINGS.flatMap((setting) => {
				const value = process.env[setting];

				return value === undefined || value === "" ? [] : [[setting, bindings.text(value)]];
			}),
		)
	: { LOOPBACK_TOKENS: bindings.secret() };

export default defineConfig(({ mode }) => {
	// Logs and traces stay in Cloudflare, and a request's query string reaches neither. Issues, a log
	// destination and whether to trace are the deployment's own choice (docs/hosting.md).
	const observability = {
		enabled: true,
		redactQueryString: true,
		logs: { headSamplingRate: 1 },
		traces: { enabled: true, headSamplingRate: 1 },
	};

	return {
		worker: {
			...(mode === CPU_CHECK ? { name: `${name}-cpu-check`, limits: { cpuMs: 10 } } : { name }),
			entrypoint,
			compatibilityDate: "2026-10-19",
			// enable_request_signal: a request's signal aborts when its client goes away. The edge reads it
			// to hear that an agent left mid-wait, and leave the reply for its retry: without it, the signal
			// never fires on a disconnect. A compatibility date of 2026-11-17 or later turns it on too.
			compatibilityFlags: ["nodejs_compat", "enable_request_signal"],
			...(inbox === undefined
				? {
						observability,
						assets: {
							notFoundHandling: "single-page-application",
							runWorkerFirst: workerFirst,
						},
					}
				: { observability }),
			env: {
				// The images agents upload, under the space that holds them.
				FILES:
					bucket === undefined || bucket === "" ? bindings.r2() : bindings.r2({ name: bucket }),
				// Who may use this Loopback: {"<person>": {"inbox": "<token>", "agents": "<token>"}}, each
				// token from `openssl rand -hex 32`, or the JWT gate's settings.
				...gate,
				LOOPBACK_PLAN: bindings.text(plan(mode)),
				// Where the inbox is, when it is elsewhere; and which deploy the code is from, which the edge
				// names on every answer, and a space on older code restarts onto.
				...(inbox === undefined
					? { CF_VERSION_METADATA: bindings.versionMetadata() }
					: {
							LOOPBACK_INBOX_URL: bindings.text(inbox),
							CF_VERSION_METADATA: bindings.versionMetadata(),
						}),
			},
			// Every store, as a SQLite Durable Object: the workspace's, `Space`, each person's, `Person`, and
			// a live thread's room, `Room`, which a person's store holds as a facet; cf derives each one's
			// migration from this export. The core reaches them through the runtime's binding for each
			// export, and the edge reaches the core through its own (src/worker.ts), so no binding names
			// this Worker.
			exports: {
				Space: exports.durableObject({ storage: "sqlite" }),
				Person: exports.durableObject({ storage: "sqlite" }),
				Room: exports.durableObject({ storage: "sqlite" }),
			},
		},
	};
});
