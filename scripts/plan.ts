import { planOf } from "@loopbacktools/server/edge";

/**
 * What a deploy that falls back to Free prints. The plan is read at every deploy, as the server's
 * `planOf` reads `LOOPBACK_PLAN` (Paid when it says `paid`, written any way; Free otherwise, unset
 * included), so a Paid deployment deployed again without `LOOPBACK_PLAN=paid` would otherwise switch
 * to Free unseen.
 */
export const planNotice = (value: string | undefined): string | undefined => {
	if (planOf(value) === "paid") {
		return undefined;
	}

	const why =
		value === undefined || value.trim() === ""
			? "LOOPBACK_PLAN is not set"
			: `LOOPBACK_PLAN is "${value}"`;

	return `Deploying Loopback for Workers Free (${why}): a blocking question waits 10 minutes, then asks the agent to call again. On Workers Paid, deploy with LOOPBACK_PLAN=paid every time.`;
};
