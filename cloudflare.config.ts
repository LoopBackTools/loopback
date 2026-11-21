import { inboxOrigin, planOf } from "@loopbacktools/server/edge";
import { bindings, defineConfig, exports } from "cf/config";
import { planNotice } from "./scripts/plan.ts";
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
 * Worker reads it (`planOf`): `paid` lets a blocking call wait until the reply; anything else fits
 * Workers Free's 10 ms of CPU per request (see "Free or Paid" in the README). The CPU check is always
 * for Free. A deploy that falls back to Free says so (scripts/plan.ts).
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

	return planOf(process.env["LOOPBACK_PLAN"]);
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
 * the app's `/w/<space>` paths (read by the package's `inboxOrigin`). Set, the Worker serves the API alone, with no
 * assets; unset, it serves our inbox (`@loopbacktools/app`) as its assets, and links to it on its own
 * origin.
 */
const inbox = ((value: string | undefined): string | undefined => {
	const given = value?.trim() ?? "";

	if (given === "") {
		return undefined;
	}

	try {
		return inboxOrigin(given);
	} catch (error) {
		throw new Error(
			`LOOPBACK_INBOX_URL: ${error instanceof Error ? error.message : String(error)}`,
			{ cause: error },
		);
	}
})(process.env["LOOPBACK_INBOX_URL"]);

/**
 * Who may use this Loopback. Tokens, `LOOPBACK_TOKENS`, unless the deploy's environment sets
 * `LOOPBACK_JWKS_URL`: then the JWT gate's settings, read from that environment on every deploy, as
 * `LOOPBACK_PLAN` is. None of them is a secret.
 */
const JWT_SETTINGS = [
	"LOOPBACK_JWKS_URL",
	"LOOPBACK_JWT_ISSUER",
	"LOOPBACK_JWT_AUDIENCE",
	"LOOPBACK_SPACE_CLAIM",
	"LOOPBACK_NAME_CLAIM",
	"LOOPBACK_KIND_CLAIM",
] as const;

const gate = process.env["LOOPBACK_JWKS_URL"]
	? Object.fromEntries(
			JWT_SETTINGS.flatMap((setting) => {
				const value = process.env[setting];

				return value === undefined || value === "" ? [] : [[setting, bindings.text(value)]];
			}),
		)
	: { LOOPBACK_TOKENS: bindings.secret() };

export default defineConfig(({ mode }) => ({
	worker: {
		name: mode === CPU_CHECK ? `${name}-cpu-check` : name,
		// oxlint-disable-next-line anti-slop/no-conditional-empty-object-spread, quality/no-conditional-empty-object-spread -- cf types the Worker and its Env from this one literal, its keys in order; building it in statements would change one or the other.
		...(mode === CPU_CHECK ? { limits: { cpuMs: 10 } } : {}),
		entrypoint,
		compatibilityDate: "2026-10-19",
		// enable_request_signal: a request's signal aborts when its client goes away. The edge reads it
		// to hear that an agent left mid-wait, and leave the reply for its retry: without it, the signal
		// never fires on a disconnect. A compatibility date of 2026-11-17 or later turns it on too.
		compatibilityFlags: ["nodejs_compat", "enable_request_signal"],
		// Logs and traces stay in Cloudflare, and a request's query string reaches neither. Issues, a
		// log destination and whether to trace are the deployment's own choice (docs/hosting.md).
		observability: {
			enabled: true,
			redactQueryString: true,
			logs: { headSamplingRate: 1 },
			traces: { enabled: true, headSamplingRate: 1 },
		},
		// oxlint-disable-next-line anti-slop/no-conditional-empty-object-spread, quality/no-conditional-empty-object-spread -- cf types the Worker and its Env from this one literal, its keys in order; building it in statements would change one or the other.
		...(inbox === undefined
			? {
					assets: {
						notFoundHandling: "single-page-application",
						// /.well-known/* too, so a client probing for OAuth metadata gets the Worker's 404, not the
						// inbox; and /llms.txt, which the Worker writes for the way this deployment's agents sign in.
						runWorkerFirst: ["/api/*", "/mcp", "/.well-known/*", "/llms.txt"],
					},
				}
			: {}),
		env: {
			// The images agents upload, under the space that holds them.
			FILES: bucket === undefined || bucket === "" ? bindings.r2() : bindings.r2({ name: bucket }),
			// Who may use this Loopback: {"<person>": {"inbox": "<token>", "agents": "<token>"}}, each
			// token from `openssl rand -hex 32`, or the JWT gate's settings.
			...gate,
			LOOPBACK_PLAN: bindings.text(plan(mode)),
			// oxlint-disable-next-line anti-slop/no-conditional-empty-object-spread, quality/no-conditional-empty-object-spread -- cf types the Worker and its Env from this one literal, its keys in order; building it in statements would change one or the other.
			...(inbox === undefined ? {} : { LOOPBACK_INBOX_URL: bindings.text(inbox) }),
			// Which deploy the code is from, which the edge names on every answer, and a space on older
			// code restarts onto.
			CF_VERSION_METADATA: bindings.versionMetadata(),
		},
		// Every store, as a SQLite Durable Object: the workspace's, `Space`, and each person's, `Person`,
		// whose migration cf derives from this export. The core reaches them through the runtime's
		// binding for each export, and the edge reaches the core through its own (src/worker.ts), so no
		// binding names this Worker.
		exports: {
			Space: exports.durableObject({ storage: "sqlite" }),
			Person: exports.durableObject({ storage: "sqlite" }),
		},
	},
}));
