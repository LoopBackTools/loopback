import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { preambleFromItsModule } from "@loopbacktools/app/vite";
import { defineConfig } from "vite";
import { inboxSetting } from "./src/settings.ts";

/**
 * Whether the deploy serves the API alone, its inbox elsewhere: `LOOPBACK_INBOX_URL` names it, read as
 * the Worker reads it, and the Worker has no assets. A value that isn't an origin stops the build.
 */
const apiAlone = (() => {
	const { origin, problem } = inboxSetting(process.env);

	if (problem !== undefined) {
		throw new Error(problem);
	}

	return origin !== undefined;
})();

// The Worker and its inbox, from cloudflare.config.ts: one build, and one Worker in `pnpm dev`, which
// serves the page under public/_headers as a deployment does, so React's refresh preamble is loaded
// from this origin, as that policy runs no inline script. Serving the API alone, the build is the
// Worker's alone: the inbox's page isn't built, so nothing is uploaded as assets.
const plugins = [
	react(),
	preambleFromItsModule(react.preambleCode),
	tailwindcss(),
	cloudflare({ experimental: { headersAndRedirectsDevModeSupport: true } }),
];

export default defineConfig(
	apiAlone
		? {
				plugins,
				builder: {
					buildApp: async (builder) => {
						const workers = Object.values(builder.environments).filter(
							(environment) => environment.name !== "client",
						);

						await Promise.all(workers.map((environment) => builder.build(environment)));
					},
				},
			}
		: { plugins },
);
