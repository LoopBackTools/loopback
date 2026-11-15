import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { inboxOrigin } from "@loopbacktools/server/edge";
import { defineConfig } from "vite";

/**
 * Whether the deploy serves the API alone, its inbox elsewhere: `LOOPBACK_INBOX_URL` names it, read as
 * cloudflare.config.ts reads it, and the Worker has no assets.
 */
const apiAlone = ((value: string | undefined): boolean => {
	const given = value?.trim() ?? "";
	if (given === "") return false;
	try {
		inboxOrigin(given);
		return true;
	} catch (error) {
		throw new Error(
			`LOOPBACK_INBOX_URL: ${error instanceof Error ? error.message : String(error)}`,
			{ cause: error },
		);
	}
})(process.env["LOOPBACK_INBOX_URL"]);

// The Worker and its inbox, from cloudflare.config.ts: one build, and one Worker in `pnpm dev`. Serving
// the API alone, the build is the Worker's alone: the inbox's page isn't built, so nothing is uploaded
// as assets.
export default defineConfig({
	plugins: [react(), tailwindcss(), cloudflare()],
	...(apiAlone
		? {
				builder: {
					buildApp: async (builder) => {
						const workers = Object.values(builder.environments).filter(
							(environment) => environment.name !== "client",
						);
						await Promise.all(workers.map((environment) => builder.build(environment)));
					},
				},
			}
		: {}),
});
