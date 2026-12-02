/**
 * Deploys Loopback: one Worker, `<name>`, holding every space and the inbox, as one `cf deploy` at the
 * repository's root. It installs fresh, or deploys an install again keeping its images' bucket.
 *
 *     pnpm run deploy [--dry-run] [--secrets-file <file>]
 *
 * It refuses any other argument. Settings come from the environment: `LOOPBACK_NAME` (`loopback`
 * unless set), `LOOPBACK_PLAN` (`paid` on Workers Paid), `LOOPBACK_INBOX_URL` and
 * `CLOUDFLARE_ACCOUNT_ID`, as `cf` and cloudflare.config.ts read them. The secrets file, JSON or
 * dotenv, holds `LOOPBACK_TOKENS`; it is needed until the Worker has tokens.
 *
 * Before anything else it checks the install is the release `test/release.test.ts` pins
 * (test/release.test.ts). Then it reads the account, read-only, through `cf`'s API commands:
 * - `cf durable-objects namespaces list`, a page at a time: which Workers hold the `Space` namespace;
 * - `cf workers deployments list --worker <name>`, then `cf workers versions get --worker-id <name>
 *   <version>`: the bucket the Worker's current version binds as `FILES`, and its settings;
 * - `cf workers secrets list --worker <name>`: which secrets the Worker has.
 *
 * It prints the plan (`scripts/deploy-plan.ts`) and what it changes from the current version. Under
 * `--dry-run` it builds with `cf deploy --dry-run` and stops there. Otherwise it runs `cf deploy` with
 * `LOOPBACK_FILES_BUCKET` set to the bucket it observed, if any, then reads the account again: the
 * Worker must hold the spaces, bind that bucket, and still have its tokens or its login's settings.
 * The steps are scripts/deploy-steps.ts; this runs them with each command spawned.
 */
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { UnreadableError } from "./deploy-plan.ts";
import { deploy, FailedError } from "./deploy-steps.ts";
import type { Run } from "./deploy-steps.ts";

const root = resolve(import.meta.dirname, "..");

/** Spawns a command at the repository's root, capturing what it prints unless it is shown. */
const spawned: Run = (command, args, { env = process.env, shown = false } = {}) => {
	const ran = spawnSync(command, args, {
		cwd: root,
		encoding: "utf8",
		env,
		stdio: shown ? "inherit" : "pipe",
	});

	return { status: ran.status, stdout: ran.stdout ?? "", stderr: ran.stderr ?? "" };
};

try {
	deploy(process.argv.slice(2), process.env, spawned);
} catch (error) {
	if (error instanceof FailedError || error instanceof UnreadableError) {
		// oxlint-disable-next-line no-console -- the script's output, which console drops quietly on a closed pipe, where process.stderr.write throws.
		console.error(error.message);
		process.exitCode = 1;
	} else {
		throw error;
	}
}
