import type { WorkersPlan } from "@loopbacktools/server/edge";

/**
 * The Workers plan a deploy binds as `LOOPBACK_PLAN`, read as the Worker reads it (`planOf`, in
 * src/settings.ts): Paid when the deploy's `LOOPBACK_PLAN` says `paid`, written any way; Free
 * otherwise, unset included. cloudflare.config.ts binds what this reads, and can't import
 * src/settings.ts: the Cloudflare plugin keeps the Worker from loading any file the config imports
 * (test/dev.test.ts). So this is the config's copy of that rule, and scripts/plan.test.ts holds it to
 * the Worker's.
 */
export const deployedPlan = (value: string | undefined): WorkersPlan =>
	value?.trim().toLowerCase() === "paid" ? "paid" : "free";

/**
 * What a deploy that falls back to Free prints. The plan is read at every deploy, so a Paid
 * deployment deployed again without `LOOPBACK_PLAN=paid` would otherwise switch to Free unseen.
 */
export const planNotice = (value: string | undefined): string | undefined => {
	if (deployedPlan(value) === "paid") {
		return undefined;
	}

	const why =
		value === undefined || value.trim() === ""
			? "LOOPBACK_PLAN is not set"
			: `LOOPBACK_PLAN is "${value}"`;

	return `Deploying Loopback for Workers Free (${why}): a blocking question waits 10 minutes, then asks the agent to call again. On Workers Paid, deploy with LOOPBACK_PLAN=paid every time.`;
};
