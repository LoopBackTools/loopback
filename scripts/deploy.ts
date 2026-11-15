/**
 * Deploys Loopback: one Worker, `<name>`, holding every space and the inbox, as one `cf deploy` at the
 * repository's root. It installs fresh, or deploys an install again keeping its images' bucket.
 *
 *     pnpm run deploy [--dry-run] [--secrets-file <file>]
 *
 * Settings come from the environment: `LOOPBACK_NAME` (`loopback` unless set), `LOOPBACK_PLAN`
 * (`paid` on Workers Paid), `LOOPBACK_INBOX_URL` and `CLOUDFLARE_ACCOUNT_ID`, as `cf` and
 * cloudflare.config.ts read them. The secrets file, JSON or dotenv, holds `LOOPBACK_TOKENS`; it is
 * needed until the Worker has tokens.
 *
 * What it reads, read-only, through `cf`'s API commands:
 * - `cf durable-objects namespaces list`, a page at a time: which Workers hold the `Space` namespace;
 * - `cf workers deployments list --worker <name>`, then `cf workers versions get --worker-id <name>
 *   <version>`: the bucket the Worker's current version binds as `FILES`;
 * - `cf workers secrets list --worker <name>`: which secrets the Worker has.
 *
 * It prints the plan (`scripts/deploy-plan.ts`) and, under `--dry-run`, stops there. Otherwise it
 * runs `cf deploy` with `LOOPBACK_FILES_BUCKET` set to the bucket it observed, if any.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { allPages, type Observed, observedFrom, planDeploy } from "./deploy-plan.ts";

const root = resolve(import.meta.dirname, "..");
const CF = join(root, "node_modules/.bin/cf");

class Failed extends Error {
	override readonly name = "Failed";
}

const argument = (flag: string): string | undefined => {
	const at = process.argv.indexOf(flag);
	if (at === -1) return undefined;
	const value = process.argv[at + 1];
	if (value === undefined || value.startsWith("--")) throw new Failed(`${flag} needs a value.`);
	return value;
};

/**
 * Runs `cf` with these arguments and reads what it prints as JSON. A read about the Worker answers
 * `undefined` when it doesn't exist; any other failure stops the deploy, since reading nothing where
 * something is would plan the spaces away.
 */
const cf = (args: readonly string[], about: "account" | "worker" = "account"): unknown => {
	const run = spawnSync(CF, args, { cwd: root, encoding: "utf8", env: process.env });
	const said = `${run.stdout}${run.stderr}`;
	if (run.status !== 0) {
		if (about === "worker" && /\b10007\b|does not exist|not found/i.test(said)) return undefined;
		throw new Failed(`\`cf ${args.join(" ")}\` failed:\n${said}`);
	}
	try {
		const parsed: unknown = JSON.parse(run.stdout);
		return typeof parsed === "object" && parsed !== null && "result" in parsed
			? (parsed as { readonly result: unknown }).result
			: parsed;
	} catch {
		throw new Failed(`\`cf ${args.join(" ")}\` printed something other than JSON:\n${said}`);
	}
};

const records = (value: unknown, key?: string): readonly Record<string, unknown>[] => {
	const list =
		key !== undefined && typeof value === "object" && value !== null && key in value
			? (value as Record<string, unknown>)[key]
			: value;
	return Array.isArray(list) ? (list as Record<string, unknown>[]) : [];
};

/** The Worker's current version: the one its latest deployment sends all its traffic to. */
const currentVersion = (worker: string): Record<string, unknown> | undefined => {
	const deployments = records(
		cf(["workers", "deployments", "list", "--worker", worker], "worker"),
		"deployments",
	);
	const latest = deployments.toSorted((a, b) =>
		String(b["created_on"]).localeCompare(String(a["created_on"])),
	)[0];
	const versionId = records(latest?.["versions"])[0]?.["version_id"];
	if (typeof versionId !== "string") return undefined;
	const version = cf(["workers", "versions", "get", "--worker-id", worker, versionId], "worker");
	return typeof version === "object" && version !== null
		? (version as Record<string, unknown>)
		: undefined;
};

/** What the account holds of the deployment named `name`. */
const observe = (name: string): Observed =>
	observedFrom(name, {
		namespaces: allPages((page) =>
			records(
				cf(["durable-objects", "namespaces", "list", "--page", String(page), "--per-page", "100"]),
			),
		),
		version: currentVersion(name),
		secrets: records(cf(["workers", "secrets", "list", "--worker", name], "worker")),
	});

/**
 * `LOOPBACK_TOKENS` as the secrets file gives it, as `cf deploy` reads the file: JSON, or dotenv,
 * where the process's own environment wins.
 */
const tokensIn = (file: string | undefined): string | undefined => {
	const fromEnvironment = process.env["LOOPBACK_TOKENS"];
	if (file === undefined) return undefined;
	if (fromEnvironment !== undefined) return fromEnvironment;
	const text = readFileSync(file, "utf8");
	if (text.trimStart().startsWith("{")) {
		const value = (JSON.parse(text) as Record<string, unknown>)["LOOPBACK_TOKENS"];
		return typeof value === "string" ? value : undefined;
	}
	for (const line of text.split(/\r?\n/)) {
		const match = /^\s*(?:export\s+)?LOOPBACK_TOKENS\s*=\s*(.*?)\s*$/.exec(line);
		if (match?.[1] === undefined) continue;
		const value = match[1];
		const quoted = /^(["'])(.*)\1$/.exec(value);
		return quoted?.[2] === undefined
			? value
			: quoted[1] === '"'
				? quoted[2].replaceAll('\\"', '"')
				: quoted[2];
	}
	return undefined;
};

const main = () => {
	const name = process.env["LOOPBACK_NAME"] || "loopback";
	const dryRun = process.argv.includes("--dry-run");
	const secretsFile = argument("--secrets-file");
	const tokens = tokensIn(secretsFile);

	const observed = observe(name);
	console.log(`What the account holds of ${name}:`, observed);
	const jwt = Object.fromEntries(
		[
			"LOOPBACK_JWKS_URL",
			"LOOPBACK_JWT_ISSUER",
			"LOOPBACK_JWT_AUDIENCE",
			"LOOPBACK_SPACE_CLAIM",
			"LOOPBACK_NAME_CLAIM",
		].map((setting) => [setting, process.env[setting]]),
	);
	const plan = planDeploy(observed, { name, jwt, ...(tokens === undefined ? {} : { tokens }) });
	if (plan.kind === "refuse") throw new Failed(plan.reason);
	console.log(
		`The plan: deploy ${name}${plan.filesBucket === undefined ? ", provisioning its bucket" : `, keeping the bucket ${plan.filesBucket}`}.`,
	);
	if (dryRun) return;

	const env: NodeJS.ProcessEnv = { ...process.env, LOOPBACK_NAME: name };
	if (plan.filesBucket !== undefined) env["LOOPBACK_FILES_BUCKET"] = plan.filesBucket;
	const args = ["deploy"];
	if (secretsFile !== undefined) args.push("--secrets-file", resolve(secretsFile));
	const done = spawnSync(CF, args, { cwd: root, env, stdio: "inherit" });
	if (done.status !== 0) throw new Failed("Stopped: `cf deploy` failed. Run the deploy again.");
	console.log(`Deployed ${name}.`);
};

try {
	main();
} catch (error) {
	if (error instanceof Failed) {
		console.error(error.message);
		process.exitCode = 1;
	} else {
		throw error;
	}
}
