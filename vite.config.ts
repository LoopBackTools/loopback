import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { inboxOrigin } from "@loopbacktools/server/edge";
import { defineConfig } from "vite";
import type { Plugin } from "vite";

/**
 * Whether the deploy serves the API alone, its inbox elsewhere: `LOOPBACK_INBOX_URL` names it, read as
 * cloudflare.config.ts reads it, and the Worker has no assets.
 */
const apiAlone = ((value: string | undefined): boolean => {
	const given = value?.trim() ?? "";

	if (given === "") {
		return false;
	}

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

/** React's refresh preamble, as the React plugin writes it into index.html in dev. */
const INLINE_PREAMBLE = `<script type="module">${react.preambleCode.replace("__BASE__", "/")}</script>`;

/**
 * In dev, React's refresh preamble from a script of this origin's, not inline: the page is served
 * under its content security policy (public/_headers), which runs no inline script. The React plugin
 * writes it into index.html as it is, and serves the same code as a module of its own. A React plugin
 * that writes it otherwise stops `pnpm dev` here, rather than leave a blank page.
 */
const preambleFromItsModule: Plugin = {
	name: "loopback:preamble-from-its-module",
	apply: "serve",
	transformIndexHtml: {
		order: "post",
		handler: (html) => {
			if (!html.includes(INLINE_PREAMBLE)) {
				throw new Error(
					"vite.config.ts: index.html has no inline React refresh preamble to load from its module, and the page's policy runs no inline script; see what @vitejs/plugin-react writes now.",
				);
			}

			return html.replace(
				INLINE_PREAMBLE,
				`<script type="module" src="/@id/@vitejs/plugin-react/preamble"></script>`,
			);
		},
	},
};

// The Worker and its inbox, from cloudflare.config.ts: one build, and one Worker in `pnpm dev`, which
// serves the page under public/_headers as a deployment does. Serving the API alone, the build is the
// Worker's alone: the inbox's page isn't built, so nothing is uploaded as assets.
const plugins = [
	react(),
	preambleFromItsModule,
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
