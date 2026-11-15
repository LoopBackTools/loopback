import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";
import { defineConfig, normalizePath, type Plugin } from "vite";
import { inboxOrigin } from "./src/inbox-origin.ts";

/**
 * Whether the deploy serves the API alone, its inbox elsewhere: `LOOPBACK_INBOX_URL` names it, read as
 * cloudflare.config.ts reads it, and the Worker has no assets.
 */
const apiAlone = inboxOrigin(process.env["LOOPBACK_INBOX_URL"]) !== undefined;

/**
 * The Worker reads `LOOPBACK_INBOX_URL` as this file does (src/inbox-origin.ts), and cloudflare.config.ts
 * imports it too. The Cloudflare plugin treats every file the config imports as the config's own and adds
 * it to `server.fs.deny`, so in `pnpm dev` Vite refuses to serve it to the Worker that imports it
 * (src/settings.ts): "Failed to load url /src/inbox-origin.ts". It holds no secret, so this plugin takes
 * it off the list. It runs after the Cloudflare plugin's `config` hook, which adds the entry, and before
 * Vite compiles the list into its matcher.
 */
const sharedWithWorker = normalizePath(resolve(import.meta.dirname, "src/inbox-origin.ts"));
const serveSharedWithWorker = (): Plugin => ({
	name: "loopback:serve-shared-with-worker",
	config: (config) => {
		const fs = config.server?.fs;
		if (fs?.deny !== undefined) fs.deny = fs.deny.filter((pattern) => pattern !== sharedWithWorker);
	},
});

// The Worker and its inbox, from cloudflare.config.ts: one build, and one Worker in `pnpm dev`. Serving
// the API alone, the build is the Worker's alone: the inbox's page isn't built, so nothing is uploaded
// as assets.
export default defineConfig({
	plugins: [react(), tailwindcss(), cloudflare(), serveSharedWithWorker()],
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
