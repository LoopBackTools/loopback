/**
 * Removes a person from a deployment behind tokens, by the name `LOOPBACK_TOKENS` gave them:
 *
 *     pnpm remove-person <name> [--dev]
 *
 * Take their entry out of `LOOPBACK_TOKENS` and deploy first, so their tokens no longer let them in;
 * then run this with the deploy's own settings, `CLOUDFLARE_ACCOUNT_ID` and `LOOPBACK_NAME`, and the
 * Cloudflare credentials `cf` uses. It calls the core's `removePerson` once, for the token gate's one
 * space (scripts/removal.ts). With `--dev` it reaches the Worker `pnpm dev` runs on this machine
 * instead.
 *
 * It reaches the deployed Worker's `Core` entrypoint the way another Worker would, through a service
 * binding: a Worker of its own (scripts/remove-person/), run on this machine by Vite's Cloudflare
 * plugin, binds the deployment's `Core` remotely, or the dev Worker's through the local dev registry,
 * and makes the one call when the script asks it to on localhost. Nothing is deployed, and no route
 * is added to the edge: any Worker on the account can bind `Core` and act as any caller, the trust
 * boundary docs/architecture.md names, and this script is such a Worker.
 */
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { cloudflare } from "@cloudflare/vite-plugin";
import { Predicate } from "effect";
import { createServer } from "vite";
import { removePerson, RefusedError } from "./removal.ts";
import { SECRET_HEADER } from "./remove-person/header.ts";
import type { Reach } from "./removal.ts";

const remover = resolve(import.meta.dirname, "remove-person");

/** Where Vite keeps what it prepares for the remover: beside the repository's own, in node_modules. */
const cache = resolve(import.meta.dirname, "../node_modules/.vite/remove-person");

/**
 * Runs the remover Worker on localhost, its `CORE` bound to the Worker the removal names
 * (scripts/remove-person/cloudflare.config.ts reads which), and hands `call` a core whose one call
 * goes through it. The Worker stops once `call` settles.
 */
const reach: Reach = async (removal, call) => {
	process.env["LOOPBACK_REMOVE_FROM"] = removal.dev ? "dev" : "deployed";
	process.env["LOOPBACK_NAME"] = removal.worker;
	// A secret for this run alone, which the Worker requires of every request, so another process
	// on localhost can't make it remove anyone (scripts/remove-person/worker.ts).
	const secret = randomBytes(32).toString("hex");
	process.env["LOOPBACK_REMOVE_SECRET"] = secret;

	const server = await createServer({
		root: remover,
		configFile: false,
		logLevel: "warn",
		cacheDir: cache,
		server: { port: 0, host: "127.0.0.1" },
		plugins: [
			cloudflare({
				persistState: false,
				remoteBindings: !removal.dev,
				inspectorPort: false,
				types: { generate: false },
			}),
		],
	});

	await server.listen();

	try {
		const address = server.httpServer?.address();

		if (address === undefined || address === null || Predicate.isString(address)) {
			throw new Error("The remover isn't listening on a port.");
		}

		const { port } = address;

		return await call({
			removePerson: async (space, person) => {
				const answered = await fetch(
					`http://127.0.0.1:${port}/?${new URLSearchParams({ space, person }).toString()}`,
					{ method: "POST", headers: { [SECRET_HEADER]: secret } },
				);

				if (!answered.ok) {
					throw new RefusedError(
						`The core's removePerson failed (${answered.status}): ${await answered.text()} Run the script again: a removal that stopped partway is finished by the next.`,
					);
				}
			},
		});
	} finally {
		await server.close();
	}
};

try {
	const { person, worker, dev } = await removePerson(process.argv.slice(2), process.env, reach);
	// oxlint-disable-next-line no-console -- the script's output, which console drops quietly on a closed pipe, where process.stdout.write throws.
	console.log(`Removed ${person} from ${dev ? `the ${worker} Worker pnpm dev runs` : worker}.`);
} catch (error) {
	if (error instanceof RefusedError) {
		// oxlint-disable-next-line no-console -- the script's output, which console drops quietly on a closed pipe, where process.stderr.write throws.
		console.error(error.message);
		process.exitCode = 1;
	} else {
		throw error;
	}
}
