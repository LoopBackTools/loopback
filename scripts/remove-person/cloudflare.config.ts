import { bindings, defineConfig } from "cf/config";
// oxlint-disable-next-line import-x/no-namespace -- cf takes the Worker's entry module as this namespace import, the form it documents, and types the Worker's Env from it; a default import leaves Env untyped.
import * as entrypoint from "./worker.ts" with { type: "cf-worker" };

/**
 * The remover, run by scripts/remove-person.ts and never deployed: `CORE` binds the `Core`
 * entrypoint of the Worker `LOOPBACK_NAME` names, the deployed one remotely, or with
 * `LOOPBACK_REMOVE_FROM=dev` the one `pnpm dev` runs here, through the local dev registry.
 */
export default defineConfig({
	worker: {
		name: "loopback-remove-person",
		entrypoint,
		compatibilityDate: "2026-10-19",
		compatibilityFlags: ["nodejs_compat"],
		env: {
			// The run's secret (scripts/remove-person.ts), which the Worker requires of every request.
			SECRET: bindings.text(process.env["LOOPBACK_REMOVE_SECRET"] ?? ""),
			CORE: bindings.worker({
				worker: process.env["LOOPBACK_NAME"] || "loopback",
				exportName: "Core",
				dev: { remote: process.env["LOOPBACK_REMOVE_FROM"] !== "dev" },
			}),
		},
	},
});
