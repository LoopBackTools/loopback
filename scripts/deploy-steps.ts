/**
 * The deploy's steps (scripts/deploy.ts), in order, each command run through `run`: the tests hand
 * it a stand-in, so they see what the deploy runs, and what it never gets to, without an account.
 *
 * 1. Read the arguments, and the secrets file, refusing anything it doesn't know.
 * 2. Check the install is the release `vendor/SOURCE` pins (test/release.test.ts, spawned, so only
 *    the tests import `@loopbacktools/server/release`), before anything is read from the account.
 * 3. Read the account through `cf`, plan (scripts/deploy-plan.ts), and print the plan and what it
 *    changes from the Worker's current version.
 * 4. Under `--dry-run`, build with `cf deploy --dry-run`, which lists the bindings, and stop.
 *    Otherwise `cf deploy`, then read the account again and check what it holds.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { planOf } from "@loopbacktools/server/edge";
import { inboxOrigin } from "@loopbacktools/server/edge";
import {
	allPages,
	changes,
	checkDeployed,
	latestVersionId,
	namespacesPage,
	observedFrom,
	parseArguments,
	planDeploy,
	planLine,
	secretsOf,
	versionOf,
} from "./deploy-plan.ts";
import type { Observed, TokenSource } from "./deploy-plan.ts";

const root = resolve(import.meta.dirname, "..");
const CF = join(root, "node_modules/.bin/cf");
const VITEST = join(root, "node_modules/.bin/vitest");

/** The release check: the node project's test/release.test.ts, which holds the install to vendor/SOURCE. */
const RELEASE_CHECK = ["run", "--project", "node", "test/release.test.ts"] as const;

/** Why the deploy stopped, in the words its person is told. */
export class FailedError extends Error {
	override readonly name = "Failed";
}

/** What a command gave: its exit status, and what it printed when its output was captured. */
export interface Ran {
	readonly status: number | null;
	readonly stdout: string;
	readonly stderr: string;
}

export interface RunOptions {
	/** The command's environment; the deploy's own unless given. */
	readonly env?: Readonly<Record<string, string | undefined>>;
	/** Shows what the command prints as it runs, rather than capturing it. */
	readonly shown?: boolean;
}

/** Runs a command at the repository's root. */
export type Run = (command: string, args: ReadonlyArray<string>, options?: RunOptions) => Ran;

/** Prints a line of what the deploy found or does. */
export type Say = (...parts: Array<unknown>) => void;

/** A secrets file: where it is, and what it holds. */
interface SecretsFile {
	readonly file: string;
	readonly text: string;
}

/** The secrets file's text, from its path with a leading `~/` read as the home folder. */
const readSecrets = (given: string): SecretsFile => {
	const file = resolve(given.startsWith("~/") ? join(homedir(), given.slice(2)) : given);

	try {
		return { file, text: readFileSync(file, "utf8") };
	} catch (error) {
		throw new FailedError(
			// SAFETY: readFileSync throws Node's errors, which carry their code.
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- readFileSync's error, read for its code; a check would change what a thrown non-object gives.
			(error as { code?: unknown }).code === "ENOENT"
				? `There is no secrets file at ${file}.`
				: `The secrets file ${file} can't be read: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
};

export const deploy = (
	argv: ReadonlyArray<string>,
	environment: Readonly<Record<string, string | undefined>>,
	run: Run,
	// oxlint-disable-next-line no-console -- the deploy prints what it finds as console.log formats it, the account's objects included.
	say: Say = console.log,
): void => {
	/**
	 * Runs `cf` with these arguments and reads what it prints as JSON. A read about the Worker answers
	 * `undefined` when it doesn't exist; any other failure stops the deploy, since reading nothing where
	 * something is would plan the spaces away.
	 */
	// oxlint-disable-next-line anti-slop/no-unknown-returns, quality/no-unknown-returns -- what cf prints, unknown until deploy-plan.ts's readers check it; a schema here would refuse it in other words.
	const cf = (args: ReadonlyArray<string>, about: "account" | "worker" = "account"): unknown => {
		const ran = run(CF, args, { env: environment });
		const said = `${ran.stdout}${ran.stderr}`;

		if (ran.status !== 0) {
			if (about === "worker" && /\b10007\b|does not exist|not found/i.test(said)) {
				return undefined;
			}

			throw new FailedError(`\`cf ${args.join(" ")}\` failed:\n${said}`);
		}

		try {
			const parsed: unknown = JSON.parse(ran.stdout);

			// oxlint-disable-next-line anti-slop/no-runtime-typeof -- this check is the read of what cf prints; a schema in its place would refuse in other words.
			return typeof parsed === "object" && parsed !== null && "result" in parsed
				? // SAFETY: the check before it has just held `result` to be in `parsed`.
					(parsed as { readonly result: unknown }).result
				: parsed;
		} catch {
			throw new FailedError(`\`cf ${args.join(" ")}\` printed something other than JSON:\n${said}`);
		}
	};

	/**
	 * The Worker's current version, or `undefined` when the Worker doesn't exist. A Worker that does
	 * exist must give a deployment, a version and its bindings (scripts/deploy-plan.ts), or the read
	 * stops.
	 */
	// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type, quality/no-unsafe-dictionary-type -- what cf prints, or the secrets file holds, unread: its fields checked where they are used; a named type for it is a schema, which refuses in other words, or a cast nothing checks.
	const currentVersion = (worker: string): Record<string, unknown> | undefined => {
		const deployments = cf(["workers", "deployments", "list", "--worker", worker], "worker");

		if (deployments === undefined) {
			return undefined;
		}

		const versionId = latestVersionId(deployments);

		return versionOf(cf(["workers", "versions", "get", "--worker-id", worker, versionId]));
	};

	/** What the account holds of the deployment named `name`. */
	const observe = (name: string): Observed => {
		const secrets = cf(["workers", "secrets", "list", "--worker", name], "worker");

		return observedFrom(name, {
			namespaces: allPages((page) =>
				namespacesPage(
					cf([
						"durable-objects",
						"namespaces",
						"list",
						"--page",
						String(page),
						"--per-page",
						"100",
					]),
				),
			),
			version: currentVersion(name),
			secrets: secrets === undefined ? [] : secretsOf(secrets),
		});
	};

	/**
	 * `LOOPBACK_TOKENS` as the secrets file gives it, as `cf deploy` reads the file: JSON, or dotenv,
	 * where the process's own environment wins.
	 */
	const tokensIn = (
		secrets: SecretsFile | undefined,
	): { readonly tokens: string; readonly from: "file" | "environment" } | undefined => {
		const fromEnvironment = environment["LOOPBACK_TOKENS"];

		if (secrets === undefined) {
			return undefined;
		}

		if (fromEnvironment !== undefined) {
			return { tokens: fromEnvironment, from: "environment" };
		}

		const { text } = secrets;

		if (text.trimStart().startsWith("{")) {
			// SAFETY: a secrets file that starts with { is a JSON object for cf deploy.
			// oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-unsafe-dictionary-type, quality/no-unsafe-dictionary-type -- the secrets file's JSON, read as an object; checking it would add a refusal. And it is what cf prints, or the secrets file holds, unread: its fields checked where they are used; a named type for it is a schema, which refuses in other words, or a cast nothing checks.
			const value = (JSON.parse(text) as Record<string, unknown>)["LOOPBACK_TOKENS"];

			// oxlint-disable-next-line anti-slop/no-runtime-typeof -- this check is the read of the secrets file's LOOPBACK_TOKENS; a schema in its place would refuse in other words.
			return typeof value === "string" ? { tokens: value, from: "file" } : undefined;
		}

		for (const line of text.split(/\r?\n/)) {
			const match = /^\s*(?:export\s+)?LOOPBACK_TOKENS\s*=\s*(.*?)\s*$/.exec(line);

			if (match?.[1] === undefined) {
				continue;
			}

			const value = match[1];
			const quoted = /^(["'])(.*)\1$/.exec(value);

			const tokens =
				quoted?.[2] === undefined
					? value
					: quoted[1] === '"'
						? quoted[2].replaceAll(String.raw`\"`, '"')
						: quoted[2];

			return { tokens, from: "file" };
		}

		return undefined;
	};

	const parsed = parseArguments(argv);

	if ("refused" in parsed) {
		throw new FailedError(parsed.refused);
	}

	const { dryRun } = parsed;
	const name = environment["LOOPBACK_NAME"] || "loopback";
	const account = environment["CLOUDFLARE_ACCOUNT_ID"];

	if (account === undefined || account === "") {
		throw new FailedError(
			"CLOUDFLARE_ACCOUNT_ID is not set. Set it to the account to deploy to, so the deploy reads and changes that account and no other.",
		);
	}

	const secrets = parsed.secretsFile === undefined ? undefined : readSecrets(parsed.secretsFile);
	const given = tokensIn(secrets);
	const tokens = given?.tokens;
	let inbox: string | undefined;

	try {
		const named = environment["LOOPBACK_INBOX_URL"]?.trim() ?? "";
		inbox = named === "" ? undefined : inboxOrigin(named);
	} catch (error) {
		throw new FailedError(
			`LOOPBACK_INBOX_URL: ${error instanceof Error ? error.message : String(error)}`,
		);
	}

	const release = run(VITEST, RELEASE_CHECK, { env: environment });

	if (release.status !== 0) {
		throw new FailedError(
			`The install isn't the release vendor/SOURCE pins, so the deploy stops before it reads the account. Run \`pnpm install --frozen-lockfile\`, then deploy again. The release check said:\n${release.stdout}${release.stderr}`,
		);
	}

	say("The install is the release vendor/SOURCE pins.");

	const observed = observe(name);
	say(`What the account holds of ${name}:`, observed);

	const jwt = Object.fromEntries(
		[
			"LOOPBACK_JWKS_URL",
			"LOOPBACK_JWT_ISSUER",
			"LOOPBACK_JWT_AUDIENCE",
			"LOOPBACK_SPACE_CLAIM",
			"LOOPBACK_NAME_CLAIM",
			"LOOPBACK_KIND_CLAIM",
		].map((setting) => [setting, environment[setting]]),
	);

	const behindLogin = (environment["LOOPBACK_JWKS_URL"] ?? "") !== "";
	const plan = planDeploy(observed, tokens === undefined ? { name, jwt } : { name, jwt, tokens });

	if (plan.kind === "refuse") {
		throw new FailedError(plan.reason);
	}

	const source: TokenSource = behindLogin
		? { from: "login" }
		: secrets === undefined
			? { from: "worker" }
			: given === undefined
				? { from: "worker", file: secrets.file }
				: { from: given.from, file: secrets.file };

	say(planLine(name, account, plan.filesBucket, source));

	// What `cf deploy` runs with: the plan's bucket, or none, so it provisions one.
	const { LOOPBACK_FILES_BUCKET: _, ...rest } = environment;
	const named = { ...rest, LOOPBACK_NAME: name };

	const env =
		plan.filesBucket === undefined ? named : { ...named, LOOPBACK_FILES_BUCKET: plan.filesBucket };

	// Upgrading, `cf` refuses rather than provisions a new bucket if the name never reaches the config.
	const args = plan.filesBucket === undefined ? ["deploy"] : ["deploy", "--no-provision"];

	if (secrets !== undefined) {
		args.push("--secrets-file", secrets.file);
	}

	if (dryRun) {
		const built = run(CF, [...args, "--dry-run"], { env, shown: true });

		if (built.status !== 0) {
			throw new FailedError(
				"Stopped: `cf deploy --dry-run` failed, so the build or its config is wrong.",
			);
		}
	}

	const deploying = { plan: planOf(environment["LOOPBACK_PLAN"]) };
	const linked = inbox === undefined ? deploying : { ...deploying, inbox };

	const changed = changes(
		observed,
		plan.filesBucket === undefined ? linked : { ...linked, filesBucket: plan.filesBucket },
	);

	if (!observed.exists) {
		say(`${name} doesn't exist yet: there is no current version to compare.`);
	} else if (changed.length === 0) {
		say(`Nothing the deploy sets changes from ${name}'s current version.`);
	} else {
		say(
			`What changes from ${name}'s current version:\n${changed.map((line) => `- ${line}`).join("\n")}`,
		);
	}

	if (dryRun) {
		say("Dry run: nothing was deployed.");

		return;
	}

	const done = run(CF, args, { env, shown: true });

	if (done.status !== 0) {
		throw new FailedError("Stopped: `cf deploy` failed. Run the deploy again.");
	}

	const after = observe(name);
	const wrong = checkDeployed(after, plan.filesBucket, behindLogin ? "jwt" : "tokens");
	say(
		`After the deploy, ${name} ${after.holdsSpace ? "holds" : "does not hold"} Space, ${after.holdsPerson ? "holds" : "does not hold"} Person, and binds ${after.filesBucket ?? "no FILES bucket"}.`,
	);

	if (wrong !== undefined) {
		throw new FailedError(
			`The deploy ran, but ${wrong}: ${JSON.stringify(after)}. Stop, and report it.`,
		);
	}

	say(`Deployed ${name}.`);
};
